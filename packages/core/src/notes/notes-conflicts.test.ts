import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { Notes } from './notes';

// UC-16 steps 2 and 4: a file with a conflict copy beside it is marked, in the tree and for the CLI, from the copies'
// names; the mark follows the file through a rename or a move, which takes its copies along (UC-20), and goes once no
// copy is left, the last one deleted to the Trash (UC-50).

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const COPY = 'Work/Plan (conflict copy from Phone, 2026-12-05).md';

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let trash: MemoryVaultStore;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  const clock = new FakeClock(new Date('2026-12-05T10:00:00.000Z'));
  vault = new MemoryVaultStore(clock);
  trash = new MemoryVaultStore(clock);
  items = new RecordStoreSyncItems(store, { vault, trash, clock });
  const key = await randomKey();
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, key]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
    clock,
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    clock,
  });
});

afterEach(() => {
  close();
});

async function item(kind: string, path: string, text = ''): Promise<string> {
  return (await engine.save({ kind, name: path, body: encoder.encode(text) })).itemId;
}

describe('Notes.tree with conflict copies (UC-16 step 2)', () => {
  it('given a note with a conflict copy beside it, when the tree is read, then the note is marked with its copy, and the copy stays an ordinary file of the tree (AF-02)', async () => {
    // Arrange
    await item('note', 'Work/Plan.md', 'mine');
    await item('note', COPY, 'theirs');

    // Act
    const tree = await notes.tree();

    // Assert
    expect(tree.folders[0]?.files).toEqual([
      {
        name: 'Plan',
        path: 'Work/Plan.md',
        note: true,
        conflictCopies: [{ path: COPY, device: 'Phone', date: '2026-12-05' }],
      },
      { name: 'Plan (conflict copy from Phone, 2026-12-05)', path: COPY, note: true },
    ]);
  });
});

describe('Notes.conflicts (UC-16, the CLI)', () => {
  it('given notes, drawings and attachments with copies, when listed, then each file with copies is there by path with its kind and copies, and the others are not', async () => {
    // Arrange
    await item('note', 'Work/Plan.md');
    await item('note', COPY);
    await item('drawing', 'Sketch.excalidraw');
    await item('drawing', 'Sketch (conflict copy from Laptop, 2026-12-06).excalidraw');
    await item('attachment', 'attachments/scan.png');
    await item('attachment', 'attachments/scan (conflict copy from Laptop, 2026-12-06).png');
    await item('note', 'Alone.md');
    await item('note', 'Orphan (conflict copy from Phone, 2026-12-05).md');

    // Act
    const conflicts = await notes.conflicts();

    // Assert
    expect(conflicts).toEqual([
      {
        path: 'attachments/scan.png',
        kind: 'attachment',
        copies: [
          {
            path: 'attachments/scan (conflict copy from Laptop, 2026-12-06).png',
            device: 'Laptop',
            date: '2026-12-06',
          },
        ],
      },
      {
        path: 'Sketch.excalidraw',
        kind: 'drawing',
        copies: [
          { path: 'Sketch (conflict copy from Laptop, 2026-12-06).excalidraw', device: 'Laptop', date: '2026-12-06' },
        ],
      },
      { path: 'Work/Plan.md', kind: 'note', copies: [{ path: COPY, device: 'Phone', date: '2026-12-05' }] },
    ]);
    expect(await notes.conflictCopies('work/plan.md')).toEqual([{ path: COPY, device: 'Phone', date: '2026-12-05' }]);
    expect(await notes.conflictCopies('Alone.md')).toEqual([]);
  });

  it('given a note with a copy, when the note is renamed or moved, then its copies follow beside it, so it is still marked (UC-20)', async () => {
    // Arrange
    await item('note', 'Work/Plan.md', 'mine');
    const copyId = await item('note', COPY, 'theirs');

    // Act
    const renamed = await notes.rename('Work/Plan.md', 'Roadmap');
    const moved = await notes.move('Work/Roadmap.md', 'Archive');

    // Assert
    expect(renamed.moved).toEqual([
      { from: 'Work/Plan.md', to: 'Work/Roadmap.md' },
      { from: COPY, to: 'Work/Roadmap (conflict copy from Phone, 2026-12-05).md' },
    ]);
    expect(moved.to).toBe('Archive/Roadmap.md');
    const copy = 'Archive/Roadmap (conflict copy from Phone, 2026-12-05).md';
    expect(await notes.conflictCopies('Archive/Roadmap.md')).toEqual([
      { path: copy, device: 'Phone', date: '2026-12-05' },
    ]);
    expect(await items.itemAt(copy)).toBe(copyId);
    expect((await vault.list()).map((entry) => entry.path)).toEqual([copy, 'Archive/Roadmap.md']);
  });

  it('given a copy whose new name is taken where its note goes, when the note is moved, then the copy takes the next free number', async () => {
    // Arrange
    await item('note', 'Work/Plan.md');
    await item('note', COPY);
    await item('note', 'Archive/Plan (conflict copy from Phone, 2026-12-05).md', 'someone else kept this');

    // Act
    await notes.move('Work/Plan.md', 'Archive');

    // Assert
    expect(await notes.conflictCopies('Archive/Plan.md')).toEqual([
      { path: 'Archive/Plan (conflict copy from Phone, 2026-12-05).md', device: 'Phone', date: '2026-12-05' },
      { path: 'Archive/Plan (conflict copy from Phone, 2026-12-05) 2.md', device: 'Phone', date: '2026-12-05' },
    ]);
  });

  it('given a note with one copy, when the copy is deleted to the Trash, then the note is no longer marked (step 4)', async () => {
    // Arrange
    await item('note', 'Work/Plan.md');
    await item('note', COPY);

    // Act
    await notes.trash(COPY);

    // Assert
    expect(await notes.conflicts()).toEqual([]);
    expect((await notes.tree()).folders[0]?.files).toEqual([{ name: 'Plan', path: 'Work/Plan.md', note: true }]);
  });
});
