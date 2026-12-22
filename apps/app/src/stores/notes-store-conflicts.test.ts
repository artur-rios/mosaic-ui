import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore, type SyncState } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDrawingStore } from './drawing-store';
import { conflictCopiesOf, createNotesStore, type NotesSyncSource } from './notes-store';

// UC-16 steps 2 to 4 in the stores: a note with a conflict copy is marked from the tree, its copy opens beside it
// (FR-SY-19), and deleting the copy sends it to the Trash and clears the mark; a drawing's copies show with it (AF-01).

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const COPY = 'Work/Plan (conflict copy from Phone, 2026-12-05).md';

/** A sync whose finished syncs the test announces. */
class FakeSync implements NotesSyncSource {
  private readonly states = new Set<(state: SyncState) => void>();

  subscribe(listener: (state: SyncState) => void) {
    this.states.add(listener);
    return () => this.states.delete(listener);
  }

  onRemoteChange() {
    return () => undefined;
  }

  synced() {
    for (const listener of this.states) {
      listener({ status: 'synced', pending: 0, rejected: 0, failure: null, lastSyncedAt: new Date() });
    }
  }
}

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault, trash: new MemoryVaultStore() });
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

async function file(kind: string, path: string, text = 'text\n'): Promise<string> {
  return (await engine.save({ kind, name: path, body: encoder.encode(text) })).itemId;
}

async function loaded(sync: NotesSyncSource | null = null) {
  const notesStore = createNotesStore({ notes: () => notes, sync, saveDelayMs: 60_000 });
  await notesStore.getState().load();
  return notesStore;
}

describe('createNotesStore with conflict copies (UC-16)', () => {
  it('given a note with a conflict copy, when the tree is read, then the note is marked with its copy (step 2)', async () => {
    // Arrange
    await file('note', 'Work/Plan.md', 'mine\n');
    await file('note', COPY, 'theirs\n');

    // Act
    const notesStore = await loaded();

    // Assert
    expect(conflictCopiesOf(notesStore.getState().tree, 'Work/Plan.md')).toEqual([
      { path: COPY, device: 'Phone', date: '2026-12-05' },
    ]);
    expect(conflictCopiesOf(notesStore.getState().tree, COPY)).toEqual([]);
    expect(conflictCopiesOf(null, 'Work/Plan.md')).toEqual([]);
  });

  it('given the open note and its copy, when the copy is opened beside it, then its text shows beside the note, which stays open for writing (step 3, FR-SY-19)', async () => {
    // Arrange
    await file('note', 'Work/Plan.md', 'mine\n');
    await file('note', COPY, 'theirs\n');
    const notesStore = await loaded();
    await notesStore.getState().openNote('Work/Plan.md');

    // Act
    await notesStore.getState().openBeside(COPY);

    // Assert
    expect(notesStore.getState().beside).toEqual({ path: COPY, device: 'Phone', date: '2026-12-05', text: 'theirs\n' });
    expect(notesStore.getState().open?.path).toBe('Work/Plan.md');
    notesStore.getState().edit('mine and theirs\n');
    await notesStore.getState().flush();
    expect(await notes.read('Work/Plan.md')).toBe('mine and theirs\n');
  });

  it('given the copy beside the note, when it is deleted, then it goes to the Trash, closes, and the note is no longer marked (step 4)', async () => {
    // Arrange
    await file('note', 'Work/Plan.md');
    await file('note', COPY);
    const notesStore = await loaded();
    await notesStore.getState().openNote('Work/Plan.md');
    await notesStore.getState().openBeside(COPY);

    // Act
    const deleted = await notesStore.getState().deleteCopy(COPY);

    // Assert
    expect(deleted).toBe(true);
    expect(notesStore.getState().beside).toBeNull();
    expect(notesStore.getState().open?.path).toBe('Work/Plan.md');
    expect(conflictCopiesOf(notesStore.getState().tree, 'Work/Plan.md')).toEqual([]);
    expect(await notes.conflicts()).toEqual([]);
  });

  it('given the copy beside the note, when a sync brings its change or its deletion from another device, then it shows the change, then closes', async () => {
    // Arrange
    await file('note', 'Work/Plan.md');
    const copyId = await file('note', COPY, 'theirs\n');
    const sync = new FakeSync();
    const notesStore = await loaded(sync);
    await notesStore.getState().openNote('Work/Plan.md');
    await notesStore.getState().openBeside(COPY);

    // Act
    await engine.save({ itemId: copyId, kind: 'note', name: COPY, body: encoder.encode('theirs, edited\n') });
    await notesStore.getState().refresh();
    const edited = notesStore.getState().beside?.text;
    await notes.trash(COPY);
    await notesStore.getState().refresh();

    // Assert
    expect(edited).toBe('theirs, edited\n');
    expect(notesStore.getState().beside).toBeNull();
  });

  it('given the copy beside the note, when another note opens, or the beside pane is closed, then the copy is no longer beside it', async () => {
    // Arrange
    await file('note', 'Work/Plan.md');
    await file('note', COPY);
    await file('note', 'Other.md');
    const notesStore = await loaded();
    await notesStore.getState().openNote('Work/Plan.md');
    await notesStore.getState().openBeside(COPY);

    // Act
    notesStore.getState().closeBeside();
    const closed = notesStore.getState().beside;
    await notesStore.getState().openBeside(COPY);
    await notesStore.getState().openNote('Other.md');

    // Assert
    expect(closed).toBeNull();
    expect(notesStore.getState().beside).toBeNull();
  });

  it('given the copy beside the note, when the note is renamed, then the copy follows it and stays beside it (UC-20)', async () => {
    // Arrange
    await file('note', 'Work/Plan.md');
    await file('note', COPY, 'theirs\n');
    const notesStore = await loaded();
    await notesStore.getState().openNote('Work/Plan.md');
    await notesStore.getState().openBeside(COPY);

    // Act
    await notesStore.getState().rename('Work/Plan.md', 'Roadmap');

    // Assert
    const copy = 'Work/Roadmap (conflict copy from Phone, 2026-12-05).md';
    expect(notesStore.getState().open?.path).toBe('Work/Roadmap.md');
    expect(notesStore.getState().beside).toMatchObject({ path: copy, text: 'theirs\n' });
    expect(conflictCopiesOf(notesStore.getState().tree, 'Work/Roadmap.md').map((each) => each.path)).toEqual([copy]);
  });

  it('given a copy that cannot be read, when opened beside, then nothing opens and the problem is said', async () => {
    // Arrange
    await file('note', 'Work/Plan.md');
    const notesStore = await loaded();
    await notesStore.getState().openNote('Work/Plan.md');

    // Act
    await notesStore.getState().openBeside(COPY);

    // Assert
    expect(notesStore.getState().beside).toBeNull();
    expect(notesStore.getState().besideProblem).toEqual({ kind: 'not-found' });
  });
});

describe('createDrawingStore with conflict copies (UC-16 AF-01)', () => {
  const DRAWING = '{"type":"excalidraw","version":2,"elements":[],"appState":{},"files":{}}';
  const COPY_DRAWING = 'Plan (conflict copy from Phone, 2026-12-05).excalidraw';

  it('given a drawing with a conflict copy, when it opens, then its copies are listed, and deleting the copy sends it to the Trash and clears them', async () => {
    // Arrange
    await file('drawing', 'Plan.excalidraw', DRAWING);
    await file('drawing', COPY_DRAWING, DRAWING);
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null });

    // Act
    await drawingStore.getState().open('Plan.excalidraw');
    const listed = drawingStore.getState().copies;
    const deleted = await drawingStore.getState().deleteCopy(COPY_DRAWING);

    // Assert
    expect(listed).toEqual([{ path: COPY_DRAWING, device: 'Phone', date: '2026-12-05' }]);
    expect(deleted).toBe(true);
    expect(drawingStore.getState().copies).toEqual([]);
    expect(await notes.conflicts()).toEqual([]);
  });
});
