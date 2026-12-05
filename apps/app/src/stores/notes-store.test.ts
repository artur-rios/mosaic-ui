import { MosaicError, Notes, RecordStoreSyncItems, SyncEngine, type RecordStore, type SyncState } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore, type NotesSyncSource } from './notes-store';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SYNCED: SyncState = { status: 'synced', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };

class FakeSync implements NotesSyncSource {
  private readonly listeners = new Set<(state: SyncState) => void>();

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(state: SyncState) {
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let items: RecordStoreSyncItems;
let notes: Notes;
let sync: FakeSync;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  items = new RecordStoreSyncItems(store, { vault });
  const key = new Uint8Array(32).fill(7);
  const engine = new SyncEngine({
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
  });
  sync = new FakeSync();
});

afterEach(() => {
  close();
  vi.useRealTimers();
});

async function file(path: string, text: string) {
  await vault.write(path, encoder.encode(text));
}

async function text(path: string) {
  return decoder.decode(await vault.read(path));
}

describe('createNotesStore', () => {
  it('given notes in folders, when loaded, then holds the tree, the folders and the templates', async () => {
    // Arrange
    await file('Projects/Idea.md', '');
    await file('Templates/Meeting.md', '# Meeting');
    await notes.setTemplatesFolder('Templates');
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().load();

    // Assert
    const state = notesStore.getState();
    expect(state.available).toBe(true);
    expect(state.tree?.folders.map((folder) => folder.name)).toEqual(['Projects', 'Templates']);
    expect(state.folders).toEqual(['Projects', 'Templates']);
    expect(state.templates).toEqual({
      folder: 'Templates',
      templates: [{ name: 'Meeting', path: 'Templates/Meeting.md' }],
    });
    expect(state.loadProblem).toBeNull();
  });

  it('given no notes service, when composed and loaded, then notes are not available', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: null, sync: null });

    // Act
    await notesStore.getState().load();

    // Assert
    expect(notesStore.getState()).toMatchObject({ available: false, tree: null });
  });

  it('given a vault folder that cannot be read, when loaded, then says it is unavailable', async () => {
    // Arrange
    const broken = { tree: () => Promise.reject(new Error('disk')) } as unknown as Notes;
    const notesStore = createNotesStore({ notes: () => broken, sync: null });

    // Act
    await notesStore.getState().load();

    // Assert
    expect(notesStore.getState().loadProblem).toEqual({ kind: 'unavailable' });
  });

  it('given a folder chosen in the file tree, when creating starts, then the form opens on that folder (step 1)', () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    notesStore.getState().startCreating('Projects');

    // Assert
    expect(notesStore.getState().creating).toEqual({ folder: 'Projects' });
    notesStore.getState().cancelCreating();
    expect(notesStore.getState().creating).toBeNull();
  });

  it('given a name and a folder, when a note is created, then the file exists, the tree shows it and it opens for writing (steps 2-4)', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });
    await notesStore.getState().load();
    notesStore.getState().startCreating('');

    // Act
    const created = await notesStore.getState().create({ name: 'Idea', folder: 'Projects' });

    // Assert
    expect(created).toBe(true);
    expect(await text('Projects/Idea.md')).toBe('');
    const state = notesStore.getState();
    expect(state.creating).toBeNull();
    expect(state.open).toMatchObject({ path: 'Projects/Idea.md', name: 'Idea', text: '', saving: 'saved' });
    expect(state.tree?.folders[0]?.files.map((each) => each.path)).toEqual(['Projects/Idea.md']);
  });

  it('given a template, when a note is created from it, then it opens with the template content (FR-NO-02)', async () => {
    // Arrange
    await file('Templates/Meeting.md', '# Meeting\n');
    await notes.setTemplatesFolder('Templates');
    const notesStore = createNotesStore({ notes: () => notes, sync });
    await notesStore.getState().load();

    // Act
    await notesStore.getState().create({ name: 'Standup', folder: '', template: 'Meeting' });

    // Assert
    expect(notesStore.getState().open).toMatchObject({ path: 'Standup.md', text: '# Meeting\n' });
  });

  it.each([
    ['', { kind: 'name', problem: 'empty' }],
    ['Idea', { kind: 'name', problem: 'taken' }],
    ['a|b', { kind: 'name', problem: 'forbidden-character' }],
  ])(
    'given the name %j, when a note is created, then says why and keeps the form open (AF-01)',
    async (name, problem) => {
      // Arrange
      await file('Idea.md', '');
      const notesStore = createNotesStore({ notes: () => notes, sync });
      notesStore.getState().startCreating('');

      // Act
      const created = await notesStore.getState().create({ name, folder: '' });

      // Assert
      expect(created).toBe(false);
      expect(notesStore.getState()).toMatchObject({ createProblem: problem, creating: { folder: '' }, open: null });
    },
  );

  it('given a folder the vault cannot hold, when a note is created, then says why', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().create({ name: 'Idea', folder: 'A:B' });

    // Assert
    expect(notesStore.getState().createProblem).toEqual({ kind: 'folder', problem: 'forbidden-character' });
  });

  it('given no templates folder, when a note is created from a template, then says so (AF-02)', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().create({ name: 'Idea', folder: '', template: 'Meeting' });

    // Assert
    expect(notesStore.getState().createProblem).toEqual({ kind: 'templates-folder-not-set' });
  });

  it.each([
    ['a template that is gone', new MosaicError('template-not-found', 'x'), { kind: 'template-not-found' }],
    ['a locked vault', new MosaicError('vault-locked', 'x'), { kind: 'locked' }],
    ['an error of its own', new MosaicError('something-else', 'x'), { kind: 'unavailable' }],
    ['a failure', new Error('disk'), { kind: 'unavailable' }],
  ])('given %s, when a note is created, then says so', async (_case, error, problem) => {
    // Arrange
    const failing = { create: () => Promise.reject(error) } as unknown as Notes;
    const notesStore = createNotesStore({ notes: () => failing, sync: null });

    // Act
    await notesStore.getState().create({ name: 'Idea', folder: '' });

    // Assert
    expect(notesStore.getState().createProblem).toEqual(problem);
  });

  it('given a folder, when chosen as the templates folder, then the templates are read from it (AF-02)', async () => {
    // Arrange
    await file('Templates/Weekly.md', '');
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().chooseTemplatesFolder('Templates');

    // Assert
    expect(notesStore.getState().templates).toEqual({
      folder: 'Templates',
      templates: [{ name: 'Weekly', path: 'Templates/Weekly.md' }],
    });
    expect(notesStore.getState().createProblem).toBeNull();
  });

  it('given a templates folder the vault cannot hold, when chosen, then says why', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().chooseTemplatesFolder('');

    // Assert
    expect(notesStore.getState().createProblem).toEqual({ kind: 'folder', problem: 'empty' });
  });

  it('given an open note, when its text is edited, then it is saved after a pause and shows saving, then saved', async () => {
    // Arrange
    vi.useFakeTimers();
    const notesStore = createNotesStore({ notes: () => notes, sync, saveDelayMs: 300 });
    await notesStore.getState().create({ name: 'Idea', folder: '' });

    // Act
    notesStore.getState().edit('first line\n');
    const whileTyping = notesStore.getState().open;
    await vi.advanceTimersByTimeAsync(300);

    // Assert
    expect(whileTyping).toMatchObject({ text: 'first line\n', saving: 'unsaved' });
    expect(await text('Idea.md')).toBe('first line\n');
    expect(notesStore.getState().open).toMatchObject({ text: 'first line\n', saving: 'saved' });
  });

  it('given an open note edited, when saved at once, then it does not wait', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await notesStore.getState().create({ name: 'Idea', folder: '' });
    notesStore.getState().edit('typed');

    // Act
    await notesStore.getState().flush();

    // Assert
    expect(await text('Idea.md')).toBe('typed');
    expect(notesStore.getState().open?.saving).toBe('saved');
  });

  it('given a save that fails, when the note is edited, then keeps the text and says it is not saved', async () => {
    // Arrange
    const failing = {
      read: () => Promise.resolve(''),
      tree: () => notes.tree(),
      write: () => Promise.reject(new Error('disk full')),
    } as unknown as Notes;
    const notesStore = createNotesStore({ notes: () => failing, sync: null, saveDelayMs: 0 });
    await notesStore.getState().openNote('Idea.md');

    // Act
    notesStore.getState().edit('kept');
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({ text: 'kept', saving: 'failed' });
  });

  it('given a note in the tree, when opened, then holds its text and name', async () => {
    // Arrange
    await file('Projects/Idea.md', '# Idea\n');
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().openNote('Projects/Idea.md');

    // Assert
    expect(notesStore.getState().open).toEqual({
      path: 'Projects/Idea.md',
      name: 'Idea',
      text: '# Idea\n',
      saving: 'saved',
    });
  });

  it('given a note that cannot be read, when opened, then says it is unavailable', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });

    // Act
    await notesStore.getState().openNote('Missing.md');

    // Assert
    expect(notesStore.getState()).toMatchObject({ open: null, loadProblem: { kind: 'unavailable' } });
  });

  it('given an open note unchanged here, when a sync brings changes, then the tree and its text are read again', async () => {
    // Arrange
    await file('Idea.md', 'old');
    const notesStore = createNotesStore({ notes: () => notes, sync });
    await notesStore.getState().load();
    await notesStore.getState().openNote('Idea.md');
    await file('Idea.md', 'from another device');
    await file('New.md', '');

    // Act
    sync.emit({ ...SYNCED, lastSyncedAt: new Date('2026-12-05T10:00:00Z') });
    await vi.waitFor(() => {
      expect(notesStore.getState().open?.text).toBe('from another device');
    });

    // Assert
    expect(notesStore.getState().tree?.files.map((each) => each.name)).toEqual(['Idea', 'New']);
  });

  it('given an open note with unsaved typing, when a sync brings changes, then the typing is kept', async () => {
    // Arrange
    await file('Idea.md', 'old');
    const notesStore = createNotesStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await notesStore.getState().openNote('Idea.md');
    notesStore.getState().edit('typing');
    await file('Idea.md', 'from another device');

    // Act
    await notesStore.getState().refresh();

    // Assert
    expect(notesStore.getState().open?.text).toBe('typing');
  });

  it('given a sync that is not done, when its state changes, then nothing is read again', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });
    await notesStore.getState().load();
    const refresh = vi.spyOn(notes, 'tree');

    // Act
    sync.emit({ ...SYNCED, status: 'syncing' });
    sync.emit({ ...SYNCED, status: 'offline', pending: 1 });

    // Assert
    expect(refresh).not.toHaveBeenCalled();
  });

  it('given notes shown, when forgotten (signed out), then nothing of them stays', async () => {
    // Arrange
    await file('Idea.md', 'x');
    const notesStore = createNotesStore({ notes: () => notes, sync });
    await notesStore.getState().load();
    await notesStore.getState().openNote('Idea.md');

    // Act
    notesStore.getState().forget();

    // Assert
    expect(notesStore.getState()).toMatchObject({ tree: null, open: null, creating: null, folders: [] });
  });
});
