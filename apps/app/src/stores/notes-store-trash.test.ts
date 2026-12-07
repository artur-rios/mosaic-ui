import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore, type RemoteChange } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDrawingStore } from './drawing-store';
import { createNotesStore, type NotesSyncSource } from './notes-store';

// UC-50: deleting a note, a drawing, a file or a folder to the Trash from the notes, and the open note or drawing
// following a deletion made on another device.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** A sync whose remote changes the test hands over. */
class FakeSync implements NotesSyncSource {
  private readonly changes = new Set<(change: RemoteChange) => void>();

  subscribe() {
    return () => undefined;
  }

  onRemoteChange(listener: (change: RemoteChange) => void) {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  heard(change: RemoteChange) {
    for (const listener of this.changes) {
      listener(change);
    }
  }
}

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let trash: MemoryVaultStore;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  trash = new MemoryVaultStore();
  items = new RecordStoreSyncItems(store, { vault, trash });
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
  });
});

afterEach(() => {
  close();
});

async function note(path: string, text = 'text\n'): Promise<string> {
  return (await engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

async function loaded(sync: NotesSyncSource | null = null) {
  const notesStore = createNotesStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
  await notesStore.getState().load();
  return notesStore;
}

function treePaths(folder: { files: { path: string }[]; folders: { path: string; files: { path: string }[] }[] }) {
  return [...folder.folders.map((each) => each.path), ...folder.files.map((each) => each.path)];
}

describe('createNotesStore trash (UC-50)', () => {
  it('given the open note with typing waiting, when it is deleted, then the typing is saved first, it goes to the Trash, closes, and the tree says so', async () => {
    // Arrange
    const itemId = await note('Plan.md', 'old\n');
    await note('Other.md');
    const notesStore = await loaded();
    await notesStore.getState().openNote('Plan.md');
    notesStore.getState().edit('typed\n');

    // Act
    const deleted = await notesStore.getState().trash('Plan.md');

    // Assert
    expect(deleted).toBe(true);
    const state = notesStore.getState();
    expect(state.open).toBeNull();
    expect(treePaths(state.tree ?? { files: [], folders: [] })).toEqual(['Other.md']);
    expect(state.organized).toEqual({ action: 'trashed', kind: 'note', path: 'Plan.md', files: 1, folders: 0 });
    expect(decoder.decode(await trash.read(itemId))).toBe('typed\n');
  });

  it('given a folder holding the open note and a pinned one, when the folder is deleted, then all of it leaves the tree, the note closes and the pin goes (AF-01)', async () => {
    // Arrange
    await note('Work/Plan.md');
    await note('Work/Later/Idea.md');
    await note('Index.md');
    await notes.setPinned('Work/Later/Idea.md', true);
    const notesStore = await loaded();
    await notesStore.getState().openNote('Work/Plan.md');

    // Act
    const deleted = await notesStore.getState().trash('Work');

    // Assert
    expect(deleted).toBe(true);
    const state = notesStore.getState();
    expect(state.open).toBeNull();
    expect(treePaths(state.tree ?? { files: [], folders: [] })).toEqual(['Index.md']);
    expect(state.folders).toEqual([]);
    expect(state.pinned).toEqual([]);
    expect(state.organized).toEqual({ action: 'trashed', kind: 'folder', path: 'Work', files: 2, folders: 1 });
  });

  it('given another note open, when a note is deleted from the tree, then the open note stays open', async () => {
    // Arrange
    await note('Plan.md');
    await note('Other.md');
    const notesStore = await loaded();
    await notesStore.getState().openNote('Other.md');

    // Act
    await notesStore.getState().trash('Plan.md');

    // Assert
    expect(notesStore.getState().open?.path).toBe('Other.md');
  });

  it('given a path gone meanwhile, when it is deleted, then nothing changes and the problem says it is gone', async () => {
    // Arrange
    await note('Plan.md');
    const notesStore = await loaded();
    await vault.delete('Plan.md');

    // Act
    const deleted = await notesStore.getState().trash('Plan.md');

    // Assert
    expect(deleted).toBe(false);
    expect(notesStore.getState().organizeProblem).toEqual({ kind: 'not-found' });
    expect(notesStore.getState().organized).toBeNull();
  });

  it('given the open note, when another device put it in the Trash, then it closes and says who did, saving nothing back', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md');
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Plan.md');
    await engine.setTrashed(itemId, new Date('2027-01-14T09:00:00.000Z'));

    // Act
    sync.heard({ itemId, kind: 'note', name: 'Plan.md', by: 'Phone', trashed: true, cameBack: false });
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toBeNull();
    expect(notesStore.getState().trashNotice).toEqual({ kind: 'trashed', path: 'Plan.md', by: 'Phone' });
    expect(await vault.list()).toEqual([]);
  });
});

describe('createNotesStore when a deletion meets an edit (UC-50: the edit wins)', () => {
  it('given typing waiting in the open note, when another device put it in the Trash, then the typing is saved and brings the same note back, still open', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md', 'old\n');
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Plan.md');
    notesStore.getState().edit('typed\n');
    await engine.setTrashed(itemId, new Date('2027-01-14T09:00:00.000Z'));
    expect(await vault.list()).toEqual([]);

    // Act
    sync.heard({ itemId, kind: 'note', name: 'Plan.md', by: 'Phone', trashed: true, cameBack: false });
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({ path: 'Plan.md', text: 'typed\n', saving: 'saved' });
    expect(notesStore.getState().trashNotice).toBeNull();
    expect(await items.get(itemId)).toMatchObject({ trashedAt: null, pending: true });
    expect(decoder.decode(await vault.read('Plan.md'))).toBe('typed\n');
    expect(await trash.list()).toEqual([]);
  });

  it('given a note deleted here, when another device edited it meanwhile and it comes back, then the notes say so, naming that device', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Work/Plan.md');
    const notesStore = await loaded(sync);

    // Act
    sync.heard({ itemId, kind: 'note', name: 'Work/Plan.md', by: 'Phone', trashed: false, cameBack: true });

    // Assert
    expect(notesStore.getState().trashNotice).toEqual({ kind: 'came-back', path: 'Work/Plan.md', by: 'Phone' });
  });
});

describe('createDrawingStore trash (UC-50)', () => {
  async function drawing(path: string): Promise<string> {
    return (await notes.createDrawing({ name: path.replace(/\.excalidraw$/u, ''), folder: '' })).itemId;
  }

  it('given the open drawing with a change waiting, when it is deleted, then the change is saved first and it goes to the Trash, closed', async () => {
    // Arrange
    const itemId = await drawing('Sketch.excalidraw');
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null, saveDelayMs: 60_000 });
    await drawingStore.getState().open('Sketch.excalidraw');
    drawingStore.getState().change(() => '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}');

    // Act
    const deleted = await drawingStore.getState().trash();

    // Assert
    expect(deleted).toBe(true);
    expect(drawingStore.getState()).toMatchObject({ path: null, status: 'trashed', trashedBy: null });
    expect(await vault.list()).toEqual([]);
    expect(decoder.decode(await trash.read(itemId))).toContain('"elements":[]');
  });

  it('given the open drawing, when another device put it in the Trash, then it closes and says who did', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await drawing('Sketch.excalidraw');
    const drawingStore = createDrawingStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await drawingStore.getState().open('Sketch.excalidraw');
    await engine.setTrashed(itemId, new Date('2027-01-14T09:00:00.000Z'));

    // Act
    sync.heard({ itemId, kind: 'drawing', name: 'Sketch.excalidraw', by: 'Phone', trashed: true, cameBack: false });
    await drawingStore.getState().flush();

    // Assert
    expect(drawingStore.getState()).toMatchObject({ status: 'trashed', trashedBy: 'Phone', name: 'Sketch' });
    expect(await vault.list()).toEqual([]);
  });

  it('given strokes waiting in the open drawing, when another device put it in the Trash, then they are saved, bring the same drawing back, and it stays open saying so', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await drawing('Sketch.excalidraw');
    const drawingStore = createDrawingStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await drawingStore.getState().open('Sketch.excalidraw');
    const drawn =
      '{"type":"excalidraw","version":2,"elements":[{"id":"r","type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":1}],"appState":{},"files":{}}';
    drawingStore.getState().change(() => drawn);
    await engine.setTrashed(itemId, new Date('2027-01-14T09:00:00.000Z'));

    // Act
    sync.heard({ itemId, kind: 'drawing', name: 'Sketch.excalidraw', by: 'Phone', trashed: true, cameBack: false });
    await drawingStore.getState().flush();

    // Assert
    expect(drawingStore.getState()).toMatchObject({
      path: 'Sketch.excalidraw',
      status: 'ready',
      saving: 'saved',
      trashedBy: null,
      notice: { kind: 'came-back', by: 'Phone' },
    });
    expect(await items.get(itemId)).toMatchObject({ trashedAt: null, pending: true });
    expect(decoder.decode(await vault.read('Sketch.excalidraw'))).toBe(drawn);
    expect(await trash.list()).toEqual([]);
  });
});
