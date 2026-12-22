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

  it("given a project's records coming back, when heard, then the notes say nothing: the projects do (UC-31)", async () => {
    // Arrange
    const sync = new FakeSync();
    const notesStore = await loaded(sync);

    // Act
    for (const kind of ['project', 'board-column', 'view', 'issue-counter']) {
      sync.heard({ itemId: crypto.randomUUID(), kind, name: kind, by: 'Phone', trashed: false, cameBack: true });
    }

    // Assert
    expect(notesStore.getState().trashNotice).toBeNull();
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

// FR-SY-27 extended (UC-52): what was changed here and not synced is kept as a new item when the item was deleted
// permanently on another device, and the editor or the canvas follows it.
describe('createNotesStore when a permanent deletion meets an edit (UC-52: the edit is kept)', () => {
  /** What the engine does when the deletion finds no change of the note waiting: the note goes. */
  async function deletedPermanently(sync: FakeSync, itemId: string, name: string, kind = 'note') {
    await items.remove(itemId);
    sync.heard({ itemId, kind, name, by: 'another device', trashed: true, cameBack: false, deleted: true });
  }

  it('given typing waiting in the open note, when it was deleted permanently on another device, then the typing is saved as a new note at its path, still open, and the notes say it came back', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Work/Plan.md', 'old\n');
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Work/Plan.md');
    notesStore.getState().edit('typed\n');

    // Act
    await deletedPermanently(sync, itemId, 'Work/Plan.md');
    await notesStore.getState().flush();

    // Assert
    const open = notesStore.getState().open;
    expect(open).toMatchObject({ path: 'Work/Plan.md', text: 'typed\n', saving: 'saved' });
    expect(open?.itemId).not.toBe(itemId);
    expect(await items.get(open?.itemId ?? '')).toMatchObject({ kind: 'note', trashedAt: null, pending: true });
    expect(await items.get(itemId)).toBeNull();
    expect(decoder.decode(await vault.read('Work/Plan.md'))).toBe('typed\n');
    expect(notesStore.getState().trashNotice).toEqual({ kind: 'kept', path: 'Work/Plan.md', by: null });
  });

  it('given typing waiting in the open note and its path taken since, when it was deleted permanently, then the typing is kept under a numbered name, never merged into the other note', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md', 'old\n');
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Plan.md');
    notesStore.getState().edit('typed\n');
    await items.remove(itemId);
    await note('Plan.md', 'another plan\n');

    // Act
    sync.heard({ itemId, kind: 'note', name: 'Plan.md', by: 'Laptop', trashed: true, cameBack: false, deleted: true });
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({ path: 'Plan 1.md', text: 'typed\n', saving: 'saved' });
    expect(decoder.decode(await vault.read('Plan.md'))).toBe('another plan\n');
    expect(decoder.decode(await vault.read('Plan 1.md'))).toBe('typed\n');
    expect(notesStore.getState().trashNotice).toEqual({ kind: 'kept', path: 'Plan 1.md', by: 'Laptop' });
  });

  it('given the open note kept as a new item by sync, with typing waiting, when sync says so, then the editor follows the new item and saves the typing into it', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md', 'old\n');
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Plan.md');
    notesStore.getState().edit('typed\n');
    await items.remove(itemId);
    const kept = await note('Plan 1.md', 'old\n');

    // Act
    sync.heard({
      itemId: kept,
      kind: 'note',
      name: 'Plan 1.md',
      by: 'another device',
      trashed: false,
      cameBack: true,
      keptFrom: itemId,
    });
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toMatchObject({
      path: 'Plan 1.md',
      itemId: kept,
      text: 'typed\n',
      saving: 'saved',
    });
    expect(decoder.decode(await vault.read('Plan 1.md'))).toBe('typed\n');
    expect(notesStore.getState().trashNotice).toEqual({ kind: 'kept', path: 'Plan 1.md', by: null });
  });

  it('given the open note with nothing waiting, when it was deleted permanently on another device, then it closes and nothing is saved back', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = await note('Plan.md', 'old\n');
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Plan.md');

    // Act
    await deletedPermanently(sync, itemId, 'Plan.md');
    await notesStore.getState().flush();

    // Assert
    expect(notesStore.getState().open).toBeNull();
    expect(await vault.list()).toEqual([]);
    expect(await items.all()).toEqual([]);
  });

  it('given strokes waiting in the open drawing, when it was deleted permanently on another device, then they are saved as a new drawing at its path, and the canvas stays saying so', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = (await notes.createDrawing({ name: 'Sketch', folder: '' })).itemId;
    const drawingStore = createDrawingStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await drawingStore.getState().open('Sketch.excalidraw');
    const drawn =
      '{"type":"excalidraw","version":2,"elements":[{"id":"r","type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":1}],"appState":{},"files":{}}';
    drawingStore.getState().change(() => drawn);

    // Act
    await deletedPermanently(sync, itemId, 'Sketch.excalidraw', 'drawing');
    await drawingStore.getState().flush();

    // Assert
    expect(drawingStore.getState()).toMatchObject({
      path: 'Sketch.excalidraw',
      status: 'ready',
      saving: 'saved',
      notice: { kind: 'kept', by: null },
    });
    expect(await items.get(itemId)).toBeNull();
    const kept = (await items.all()).find((item) => item.name === 'Sketch.excalidraw');
    expect(kept).toMatchObject({ kind: 'drawing', trashedAt: null, pending: true });
    expect(decoder.decode(await vault.read('Sketch.excalidraw'))).toBe(drawn);
  });

  it('given the open drawing kept as a new item by sync, when sync says so, then the canvas follows it and what is drawn next saves into it', async () => {
    // Arrange
    const sync = new FakeSync();
    const itemId = (await notes.createDrawing({ name: 'Sketch', folder: '' })).itemId;
    const drawingStore = createDrawingStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
    await drawingStore.getState().open('Sketch.excalidraw');
    const body = await vault.read('Sketch.excalidraw');
    await items.remove(itemId);
    const kept = (await engine.save({ kind: 'drawing', name: 'Sketch 1.excalidraw', body })).itemId;
    const drawn =
      '{"type":"excalidraw","version":2,"elements":[{"id":"r","type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":1}],"appState":{},"files":{}}';
    drawingStore.getState().change(() => drawn);

    // Act
    sync.heard({
      itemId: kept,
      kind: 'drawing',
      name: 'Sketch 1.excalidraw',
      by: 'Laptop',
      trashed: false,
      cameBack: true,
      keptFrom: itemId,
    });
    await drawingStore.getState().flush();

    // Assert
    expect(drawingStore.getState()).toMatchObject({
      path: 'Sketch 1.excalidraw',
      name: 'Sketch 1',
      status: 'ready',
      saving: 'saved',
      notice: { kind: 'kept', by: 'Laptop' },
    });
    expect(await items.get(kept)).toMatchObject({ name: 'Sketch 1.excalidraw', pending: true });
    expect(decoder.decode(await vault.read('Sketch 1.excalidraw'))).toBe(drawn);
  });
});
