import {
  LinkIndex,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  watchedVault,
  type RecordStore,
  type VaultStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore } from './notes-store';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let vault: VaultStore;
let links: LinkIndex;
let items: RecordStoreSyncItems;
let notes: Notes;
let engine: SyncEngine;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  const raw = new MemoryVaultStore();
  links = new LinkIndex({
    vault: raw,
    store,
    schedule: (run) => {
      setTimeout(run, 0);
    },
  });
  vault = watchedVault(raw, (paths) => {
    links.changed(paths);
  });
  items = new RecordStoreSyncItems(store, { vault });
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32).fill(7)]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    links: () => Promise.resolve(links),
  });
});

afterEach(() => {
  close();
});

async function note(path: string, text: string) {
  await engine.save({ kind: 'note', name: path, body: encoder.encode(text) });
}

async function loaded(open?: string) {
  const notesStore = createNotesStore({ notes: () => notes, sync: null });
  await notesStore.getState().load();
  if (open !== undefined) {
    await notesStore.getState().openNote(open);
  }
  return notesStore;
}

describe('createNotesStore links (UC-21)', () => {
  it('given notes, when loaded, then the link targets are the vault’s files', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Projects/Plan.md', '');

    // Act
    const notesStore = await loaded();

    // Assert
    expect(notesStore.getState().targets.files()).toEqual(['Idea.md', 'Projects/Plan.md']);
  });

  it('given a link to a heading, when followed, then its note opens at that heading (step 3)', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n\nIntro.\n\n## Plan\n');
    await note('Index.md', 'See [[Idea#Plan]].\n');
    const notesStore = await loaded('Index.md');

    // Act
    await notesStore.getState().follow({ path: 'Idea', subpath: '#Plan' });

    // Assert
    const { open, linkNotice } = notesStore.getState();
    expect(open?.path).toBe('Idea.md');
    expect(open?.jump).toMatchObject({ line: 5, heading: 'Plan' });
    expect(linkNotice).toBeNull();
  });

  it('given a heading the note does not have, when followed, then the note opens at its start and says so (AF-02)', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n');
    await note('Index.md', '[[Idea#Gone]]\n');
    const notesStore = await loaded('Index.md');

    // Act
    await notesStore.getState().follow({ path: 'Idea', subpath: '#Gone' });

    // Assert
    const { open, linkNotice } = notesStore.getState();
    expect(open?.path).toBe('Idea.md');
    expect(open?.jump).toMatchObject({ line: 1, heading: null });
    expect(linkNotice).toEqual({ kind: 'heading-missing', heading: 'Gone', note: 'Idea' });
  });

  it('given a link to a note that does not exist, when followed, then the new-note form offers it, and creating it opens it (AF-01)', async () => {
    // Arrange
    await note('Projects/Index.md', '[[Work/Later]]\n');
    const notesStore = await loaded('Projects/Index.md');

    // Act
    await notesStore.getState().follow({ path: 'Work/Later', subpath: null });
    const offered = notesStore.getState().creating;
    await notesStore.getState().create({ name: 'Later', folder: 'Work' });

    // Assert
    expect(offered).toEqual({ folder: 'Work', name: 'Later' });
    expect(notesStore.getState().open?.path).toBe('Work/Later.md');
    expect(notesStore.getState().targets.resolve('Work/Later', 'Projects/Index.md')).toBe('Work/Later.md');
    await vi.waitFor(async () => {
      await notesStore.getState().loadBacklinks();
      expect(notesStore.getState().backlinks).toHaveLength(1);
    });
  });

  it('given a link to a file that is not there or not a note, when followed, then it says so and nothing opens', async () => {
    // Arrange
    await note('Index.md', '![[gone.png]] ![[here.png]]\n');
    await vault.write('here.png', new Uint8Array([1]));
    const notesStore = await loaded('Index.md');

    // Act
    await notesStore.getState().follow({ path: 'gone.png', subpath: null });
    const missing = notesStore.getState().linkNotice;
    await notesStore.getState().follow({ path: 'here.png', subpath: null });

    // Assert
    expect(missing).toEqual({ kind: 'not-in-vault', path: 'gone.png' });
    expect(notesStore.getState().linkNotice).toEqual({ kind: 'not-a-note', path: 'here.png' });
    expect(notesStore.getState().open?.path).toBe('Index.md');
    expect(notesStore.getState().creating).toBeNull();
  });

  it('given a link to a heading of the open note, when followed, then the note stays and jumps there, each time', async () => {
    // Arrange
    await note('Index.md', '# Top\n\n[[#Top]]\n');
    const notesStore = await loaded('Index.md');

    // Act
    await notesStore.getState().follow({ path: '', subpath: '#Top' });
    const first = notesStore.getState().open?.jump;
    await notesStore.getState().follow({ path: '', subpath: '#Top' });

    // Assert
    expect(first).toMatchObject({ line: 1 });
    expect(notesStore.getState().open?.jump?.seq).toBeGreaterThan(first?.seq ?? 0);
  });

  it('given a note created by another app since the targets were read, when a link to it is followed, then it opens', async () => {
    // Arrange
    await note('Index.md', '[[Fresh]]\n');
    const notesStore = await loaded('Index.md');
    await note('Fresh.md', 'new');

    // Act
    await notesStore.getState().follow({ path: 'Fresh', subpath: null });

    // Assert
    expect(notesStore.getState().open?.path).toBe('Fresh.md');
  });

  it('given an open note, when opened, then its backlinks are read with their context (FR-NO-12)', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', 'See [[Idea]].\n');

    // Act
    const notesStore = await loaded('Idea.md');

    // Assert
    await vi.waitFor(() => {
      expect(notesStore.getState().backlinks).toEqual([
        {
          source: 'Index.md',
          links: [
            {
              embed: false,
              subpath: null,
              display: null,
              context: { line: 1, text: 'See [[Idea]].', start: 4, end: 12 },
            },
          ],
        },
      ]);
    });
  });

  it('given the open note, when another note starts linking to it or arrives from another device, then its backlinks follow', async () => {
    // Arrange
    await note('Idea.md', '');
    const notesStore = await loaded('Idea.md');
    await vi.waitFor(() => {
      expect(notesStore.getState().backlinks).toEqual([]);
    });

    // Act
    await note('Index.md', '[[Idea]]\n');
    await items.put({
      itemId: 'd4444444-0000-4000-8000-000000000000',
      kind: 'note',
      contentKeyId: PERSONAL,
      name: 'From B.md',
      body: encoder.encode('[[Idea]] from B\n'),
      trashedAt: null,
      revision: '1',
      base: null,
      pending: false,
      changedAt: new Date(),
      rejection: null,
      failure: null,
    });

    // Assert
    await vi.waitFor(() => {
      const backlinks = notesStore.getState().backlinks;
      expect(Array.isArray(backlinks) ? backlinks.map((backlink) => backlink.source) : backlinks).toEqual([
        'From B.md',
        'Index.md',
      ]);
    });
  });

  it('given a backlink, when its line is opened, then the linking note opens at that line', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', 'one\ntwo [[Idea]]\n');
    const notesStore = await loaded('Idea.md');

    // Act
    await notesStore.getState().openNote('Index.md', { line: 2 });

    // Assert
    expect(notesStore.getState().open?.jump).toMatchObject({ line: 2 });
  });

  it('given backlinks or the link index that never answer, when a note is opened, then it opens all the same', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n');
    const never = new Promise<never>(() => undefined);
    vi.spyOn(notes, 'backlinks').mockReturnValue(never);
    vi.spyOn(notes, 'onLinksChanged').mockReturnValue(never);
    const notesStore = createNotesStore({ notes: () => notes, sync: null });
    await notesStore.getState().load();

    // Act
    await notesStore.getState().openNote('Idea.md');

    // Assert
    expect(notesStore.getState().open?.text).toBe('# Idea\n');
    expect(notesStore.getState().backlinks).toBeNull();
  });

  it('given backlinks that cannot be read, when the note opens, then they are said to be unavailable', async () => {
    // Arrange
    await note('Idea.md', '');
    vi.spyOn(notes, 'backlinks').mockRejectedValue(new Error('the index is gone'));

    // Act
    const notesStore = await loaded('Idea.md');

    // Assert
    await vi.waitFor(() => {
      expect(notesStore.getState().backlinks).toBe('unavailable');
    });
  });

  it('given a note, when its headings are asked for, then they are read from it', async () => {
    // Arrange
    await note('Idea.md', '# Idea\n## Plan\n');
    const notesStore = await loaded();

    // Act
    const headings = await notesStore.getState().headings('Idea.md');

    // Assert
    expect(headings.map((heading) => heading.text)).toEqual(['Idea', 'Plan']);
  });

  it('given links shown, when forgotten (signed out), then none of it stays', async () => {
    // Arrange
    await note('Idea.md', '');
    const notesStore = await loaded('Idea.md');
    await notesStore.getState().follow({ path: 'Gone.png', subpath: null });

    // Act
    notesStore.getState().forget();

    // Assert
    const state = notesStore.getState();
    expect(state.backlinks).toBeNull();
    expect(state.linkNotice).toBeNull();
    expect(state.targets.files()).toEqual([]);
  });
});
