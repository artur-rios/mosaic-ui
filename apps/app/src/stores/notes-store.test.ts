import {
  MosaicError,
  NoteWriteFailedError,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  VaultLockedError,
  type RecordStore,
  type RemoteChange,
  type SyncState,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore, type NotesSyncSource } from './notes-store';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SYNCED: SyncState = { status: 'synced', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };

class FakeSync implements NotesSyncSource {
  private readonly listeners = new Set<(state: SyncState) => void>();
  private readonly changes = new Set<(change: RemoteChange) => void>();

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onRemoteChange(listener: (change: RemoteChange) => void) {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  emit(state: SyncState) {
    for (const listener of this.listeners) {
      listener(state);
    }
  }

  /** Another device's change was applied to a note, as the sync engine says after writing its file. */
  change(change: RemoteChange) {
    for (const listener of this.changes) {
      listener(change);
    }
  }
}

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let items: RecordStoreSyncItems;
let notes: Notes;
let engine: SyncEngine;
let sync: FakeSync;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  items = new RecordStoreSyncItems(store, { vault });
  const key = new Uint8Array(32).fill(7);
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
    clock: { now: () => new Date('2026-12-05T10:00:00.000Z') },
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

  it('given a save that fails, when the note is edited, then keeps the text, says why, and saves at the next change (AF-02)', async () => {
    // Arrange
    await file('Idea.md', '');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    await notesStore.getState().openNote('Idea.md');
    vi.spyOn(notes, 'save').mockRejectedValueOnce(new NoteWriteFailedError('disk-full'));

    // Act
    notesStore.getState().edit('kept');
    await notesStore.getState().flush();
    const failed = notesStore.getState().open;
    notesStore.getState().edit('kept and more');
    await notesStore.getState().flush();

    // Assert
    expect(failed).toMatchObject({ text: 'kept', saving: 'failed', failure: 'disk-full' });
    expect(notesStore.getState().open).toMatchObject({ text: 'kept and more', saving: 'saved', failure: null });
    expect(await text('Idea.md')).toBe('kept and more');
  });

  it('given a locked vault, when the note is saved, then says the keys are not here and keeps the text', async () => {
    // Arrange
    await file('Idea.md', '');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    await notesStore.getState().openNote('Idea.md');
    vi.spyOn(notes, 'save').mockRejectedValueOnce(new VaultLockedError());

    // Act
    notesStore.getState().edit('kept');
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({ text: 'kept', saving: 'failed', failure: 'locked' });
  });

  it('given a save that fails for another reason, when saved, then says the vault folder cannot be written', async () => {
    // Arrange
    await file('Idea.md', '');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    await notesStore.getState().openNote('Idea.md');
    vi.spyOn(notes, 'save').mockRejectedValueOnce(new Error('odd'));

    // Act
    notesStore.getState().edit('kept');
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({ saving: 'failed', failure: 'unknown' });
  });

  it('given the same text typed back, when saved, then nothing is written (FR-NO-08)', async () => {
    // Arrange
    await file('Idea.md', 'same');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    await notesStore.getState().openNote('Idea.md');
    const write = vi.spyOn(engine, 'save');

    // Act
    notesStore.getState().edit('sam');
    notesStore.getState().edit('same');
    await notesStore.getState().flush();

    // Assert
    expect(write).not.toHaveBeenCalled();
    expect(notesStore.getState().open?.saving).toBe('saved');
  });

  it('given a note with CRLF breaks, when typed in and saved, then the breaks stay CRLF (FR-NO-08)', async () => {
    // Arrange
    await file('Idea.md', 'one\r\ntwo\r\n');
    const notesStore = createNotesStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    await notesStore.getState().openNote('Idea.md');

    // Act
    notesStore.getState().edit('one\nthree\ntwo\n');
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open?.text).toBe('one\nthree\ntwo\n');
    expect(await text('Idea.md')).toBe('one\r\nthree\r\ntwo\r\n');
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
      itemId: null,
      text: '# Idea\n',
      saving: 'saved',
      failure: null,
      notice: null,
      external: 0,
    });
    expect(notesStore.getState().reading).toBe(false);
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

  it('given an open note with unsaved typing in the same line, when a sync brings changes, then the typing is kept and the change is a conflict copy', async () => {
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
    expect(await text('Idea.md')).toBe('typing');
    expect(await text('Idea (conflict copy from another app, 2026-12-05).md')).toBe('from another device');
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

describe('createNotesStore writing a note (UC-19)', () => {
  async function opened(content: string, path = 'List.md') {
    const created = await notes.create({ name: path.slice(0, -3), folder: '' });
    await engine.save({ itemId: created.itemId, kind: 'note', name: path, body: encoder.encode(content) });
    const notesStore = createNotesStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await notesStore.getState().load();
    await notesStore.getState().openNote(path);
    return { notesStore, itemId: created.itemId };
  }

  /** Another device's version written as sync writes it, then announced. */
  async function arrives(itemId: string, content: string, path = 'List.md', by = 'Phone') {
    await engine.save({ itemId, kind: 'note', name: path, body: encoder.encode(content) });
    sync.change({ itemId, kind: 'note', name: path, by });
  }

  it('given nothing typed, when another device changes the open note, then the editor shows the new text (AF-01)', async () => {
    // Arrange
    const { notesStore, itemId } = await opened('a\nb\n');

    // Act
    await arrives(itemId, 'a\nB\n');

    // Assert
    await vi.waitFor(() => {
      expect(notesStore.getState().open).toMatchObject({ text: 'a\nB\n', saving: 'saved', external: 1 });
    });
    expect(notesStore.getState().open?.notice).toEqual({ kind: 'updated', by: 'Phone' });
  });

  it('given typing in other lines, when another device changes the open note, then its change is merged into the editor and saved (AF-01)', async () => {
    // Arrange
    const { notesStore, itemId } = await opened('a\nb\nc\n');
    notesStore.getState().edit('A\nb\nc\n');

    // Act
    await arrives(itemId, 'a\nb\nC\n');
    await vi.waitFor(() => {
      expect(notesStore.getState().open?.text).toBe('A\nb\nC\n');
    });
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({ saving: 'saved', notice: { kind: 'updated', by: 'Phone' } });
    expect(await text('List.md')).toBe('A\nb\nC\n');
  });

  it('given typing in the same lines, when another device changes the open note, then the editor keeps the typing and the other version is a conflict copy (AF-01)', async () => {
    // Arrange
    const { notesStore, itemId } = await opened('milk\n');
    notesStore.getState().edit('eggs\n');

    // Act
    await arrives(itemId, 'bread\n');
    await vi.waitFor(() => {
      expect(notesStore.getState().open?.notice).toEqual({
        kind: 'conflict-copy',
        by: 'Phone',
        copy: 'List (conflict copy from Phone, 2026-12-05).md',
      });
    });

    // Assert
    expect(notesStore.getState().open).toMatchObject({ text: 'eggs\n', saving: 'saved', external: 0 });
    expect(await text('List.md')).toBe('eggs\n');
    expect(await text('List (conflict copy from Phone, 2026-12-05).md')).toBe('bread\n');
    expect(notesStore.getState().tree?.files.map((each) => each.name)).toContain(
      'List (conflict copy from Phone, 2026-12-05)',
    );
  });

  it('given typing while a save merges another change, when it ends, then the typing and the change are both kept', async () => {
    // Arrange
    const { notesStore, itemId } = await opened('a\nb\nc\nd\n');
    notesStore.getState().edit('A\nb\nc\nd\n');
    await engine.save({ itemId, kind: 'note', name: 'List.md', body: encoder.encode('a\nb\nC\nd\n') });
    const save = notes.save.bind(notes);
    vi.spyOn(notes, 'save').mockImplementationOnce(async (input) => {
      notesStore.getState().edit('A\nb\nc\nD\n');
      return save(input);
    });

    // Act
    await notesStore.getState().flush();
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open?.text).toBe('A\nb\nC\nD\n');
    expect(await text('List.md')).toBe('A\nb\nC\nD\n');
  });

  it('given a change to another note, when it arrives, then the open note is left alone', async () => {
    // Arrange
    const { notesStore } = await opened('a\n');
    const read = vi.spyOn(notes, 'save');

    // Act
    sync.change({ itemId: 'another', kind: 'note', name: 'Other.md', by: 'Phone' });

    // Assert
    expect(read).not.toHaveBeenCalled();
    expect(notesStore.getState().open?.notice).toBeNull();
  });

  it('given the open note renamed on another device, when the change arrives, then it stays open under its new name', async () => {
    // Arrange
    const { notesStore, itemId } = await opened('a\n');

    // Act
    await engine.save({ itemId, kind: 'note', name: 'Groceries.md', body: encoder.encode('a\n') });
    sync.change({ itemId, kind: 'note', name: 'Groceries.md', by: 'Phone' });

    // Assert
    await vi.waitFor(() => {
      expect(notesStore.getState().open).toMatchObject({ path: 'Groceries.md', name: 'Groceries', text: 'a\n' });
    });
  });

  it("given the writing settings, when loaded and changed, then they are this device's (FR-NO-07, step 4)", async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });
    await notesStore.getState().load();
    const loaded = notesStore.getState().writing;

    // Act
    await notesStore.getState().setWriting({ mode: 'edit' });
    await notesStore.getState().setWriting({ toolbar: false });

    // Assert
    expect(loaded).toEqual({ mode: 'live-preview', toolbar: true });
    expect(notesStore.getState().writing).toEqual({ mode: 'edit', toolbar: false });
    expect(await notes.writingSettings()).toEqual({ mode: 'edit', toolbar: false });
  });

  it('given writing settings that cannot be kept, when changed, then they apply on screen anyway', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });
    vi.spyOn(notes, 'setWritingSettings').mockRejectedValueOnce(new Error('database gone'));

    // Act
    await notesStore.getState().setWriting({ toolbar: false });

    // Assert
    expect(notesStore.getState().writing.toolbar).toBe(false);
  });

  it('given an open note, when read mode is switched on and off, then it is one action each way (FR-NO-05)', async () => {
    // Arrange
    const { notesStore } = await opened('# Title\n');

    // Act
    notesStore.getState().toggleReading();
    const reading = notesStore.getState().reading;
    notesStore.getState().toggleReading();

    // Assert
    expect(reading).toBe(true);
    expect(notesStore.getState().reading).toBe(false);
  });

  it('given writing settings that cannot be read, when loaded, then the defaults stay', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync });
    vi.spyOn(notes, 'writingSettings').mockRejectedValueOnce(new Error('database gone'));

    // Act
    await notesStore.getState().loadWriting();

    // Assert
    expect(notesStore.getState().writing).toEqual({ mode: 'live-preview', toolbar: true });
  });

  it('given no vault, when the writing settings are loaded, then the defaults stay', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: null, sync: null });

    // Act
    await notesStore.getState().loadWriting();

    // Assert
    expect(notesStore.getState().writing).toEqual({ mode: 'live-preview', toolbar: true });
  });
});
