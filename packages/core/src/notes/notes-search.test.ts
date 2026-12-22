import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import type { VaultStore } from '../storage/vault-store';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { NoteIndex, watchedVault } from './note-index';
import { Notes } from './notes';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let raw: MemoryVaultStore;
let vault: VaultStore;
let index: NoteIndex;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  raw = new MemoryVaultStore();
  index = new NoteIndex({ vault: raw, store });
  vault = watchedVault(raw, (paths) => {
    index.changed(paths);
  });
  items = new RecordStoreSyncItems(store, { vault });
  const key = await randomKey();
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, key]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    index: () => Promise.resolve(index),
  });
});

afterEach(() => {
  close();
});

async function note(path: string, text: string): Promise<void> {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

describe('Notes search (UC-22)', () => {
  it('given notes, when the vault is searched, then the matching notes are answered with their context (step 2)', async () => {
    // Arrange
    await note('Projects/Plan.md', 'The launch plan.\n');
    await note('Other.md', 'Nothing.\n');

    // Act
    const found = await notes.search('launch');

    // Assert
    expect(found).toEqual({
      total: 1,
      results: [
        {
          path: 'Projects/Plan.md',
          title: { text: 'Plan', matches: [] },
          context: { text: 'The launch plan.', matches: [{ start: 4, end: 10 }] },
          line: 1,
        },
      ],
    });
  });

  it('given a note written and then saved with other text, when searched, then the saved text is found (FR-NO-14)', async () => {
    // Arrange
    await note('Idea.md', 'First draft.\n');
    await notes.search('draft');
    const opened = await notes.open('Idea.md');

    // Act
    await notes.save({ path: 'Idea.md', base: opened.document, next: opened.document.withText('Final text.\n') });

    // Assert
    expect((await notes.search('draft')).total).toBe(0);
    expect((await notes.search('final')).total).toBe(1);
  });

  it('given a note that arrives from another device, when searched, then it is found', async () => {
    // Arrange
    await notes.search('anything');

    // Act: sync applies another device's note to this one.
    await items.put({
      itemId: crypto.randomUUID(),
      kind: 'note',
      contentKeyId: PERSONAL,
      name: 'From B.md',
      body: encoder.encode('Written on the other device.\n'),
      trashedAt: null,
      revision: '1',
      base: null,
      pending: false,
      changedAt: new Date(),
      rejection: null,
      failure: null,
    });

    // Assert
    expect((await notes.search('other device')).results.map((result) => result.path)).toEqual(['From B.md']);
  });

  it('given a note renamed in the vault, when searched, then it is found under its new name', async () => {
    // Arrange
    await note('Idea.md', 'A thought.\n');
    await notes.search('thought');

    // Act
    await notes.rename('Idea.md', 'Plan');

    // Assert
    expect((await notes.search('thought')).results.map((result) => result.path)).toEqual(['Plan.md']);
  });

  it('given notes with tags, when the tags are listed and one is picked, then the notes with it are answered (FR-NO-13)', async () => {
    // Arrange
    await note('a.md', 'Some #Work.\n');
    await note('b.md', '#work/plan\n');

    // Act
    const tags = await notes.tags();
    const tagged = await notes.search('', { tag: 'work' });

    // Assert
    expect(tags).toEqual([
      { tag: 'work', notes: 1 },
      { tag: 'work/plan', notes: 1 },
    ]);
    expect(tagged.results.map((result) => result.path)).toEqual(['a.md', 'b.md']);
  });

  it('given a note another app wrote, when the index is refreshed, then searches find it (UC-17)', async () => {
    // Arrange
    await notes.search('anything');
    await raw.write('Outside.md', encoder.encode('Written by another app.\n'));

    // Act
    await notes.refreshIndex();

    // Assert
    expect((await notes.search('another app')).results.map((result) => result.path)).toEqual(['Outside.md']);
  });

  it('given no note index, when searched, then it says so', async () => {
    // Arrange
    const unindexed = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: engine,
      settings: () => Promise.resolve(store),
    });

    // Act
    const found = unindexed.search('plan');

    // Assert
    await expect(found).rejects.toMatchObject({ code: 'note-index-unavailable' });
    await expect(unindexed.tags()).rejects.toMatchObject({ code: 'note-index-unavailable' });
    await expect(unindexed.refreshIndex()).rejects.toMatchObject({ code: 'note-index-unavailable' });
  });
});
