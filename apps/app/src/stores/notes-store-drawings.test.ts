import {
  emptyDrawing,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  type RecordStore,
  type RemoteChange,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore, type NotesSyncSource } from './notes-store';

// Drawings on the notes screen (UC-26): made in a folder, opened from the tree or a link, and their previews told when
// a drawing changed.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let items: RecordStoreSyncItems;
let notes: Notes;
let engine: SyncEngine;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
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
  });
});

afterEach(() => {
  close();
});

/** A sync source whose remote changes the test sends. */
function syncSource() {
  const listeners: ((change: RemoteChange) => void)[] = [];
  const source: NotesSyncSource = {
    subscribe: () => () => undefined,
    onRemoteChange: (listener) => {
      listeners.push(listener);
      return () => undefined;
    },
  };
  const send = (change: RemoteChange) => {
    for (const listener of listeners) {
      listener(change);
    }
  };
  return { source, send };
}

async function loaded(sync: NotesSyncSource | null = null) {
  await engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode('# Trip\n') });
  const notesStore = createNotesStore({ notes: () => notes, sync });
  await notesStore.getState().load();
  return notesStore;
}

describe('createNotesStore drawings (UC-26)', () => {
  it('given New drawing in a folder, when started, then the drawing form is for that folder and the note form closes', async () => {
    // Arrange
    const notesStore = await loaded();
    notesStore.getState().startCreating('');

    // Act
    notesStore.getState().startCreatingDrawing('Sketches');

    // Assert
    expect(notesStore.getState().creatingDrawing).toEqual({ folder: 'Sketches' });
    expect(notesStore.getState().creating).toBeNull();
  });

  it('given a name, when a drawing is created, then an empty drawing is in the folder, the tree shows it, and it is to open (FR-DG-04)', async () => {
    // Arrange
    const notesStore = await loaded();
    notesStore.getState().startCreatingDrawing('Sketches');

    // Act
    const created = await notesStore.getState().createDrawing({ name: 'Plan', folder: 'Sketches' });

    // Assert
    expect(created).toBe(true);
    expect(await vault.read('Sketches/Plan.excalidraw')).toEqual(emptyDrawing());
    const state = notesStore.getState();
    expect(state.creatingDrawing).toBeNull();
    expect(state.drawingProblem).toBeNull();
    expect(state.drawingToOpen).toEqual({ path: 'Sketches/Plan.excalidraw', seq: expect.any(Number) as number });
    expect(state.tree?.folders[0]?.files).toEqual([
      { name: 'Plan.excalidraw', path: 'Sketches/Plan.excalidraw', note: false, drawing: true },
    ]);
  });

  it.each([
    ['', 'empty'],
    ['a:b', 'forbidden-character'],
    ['trip', 'taken'],
  ])(
    'given the name %j, when a drawing is created, then the form stays and says why (AF-01)',
    async (name, problem) => {
      // Arrange
      const notesStore = await loaded();
      await vault.write('Trip.excalidraw', emptyDrawing());
      notesStore.getState().startCreatingDrawing('');

      // Act
      const created = await notesStore.getState().createDrawing({ name, folder: '' });

      // Assert
      expect(created).toBe(false);
      expect(notesStore.getState().creatingDrawing).toEqual({ folder: '' });
      expect(notesStore.getState().drawingProblem).toEqual({ kind: 'name', problem });
      expect(notesStore.getState().drawingToOpen).toBeNull();
    },
  );

  it('given the drawing form, when cancelled, then it closes and its problem goes', async () => {
    // Arrange
    const notesStore = await loaded();
    notesStore.getState().startCreatingDrawing('');
    await notesStore.getState().createDrawing({ name: '', folder: '' });

    // Act
    notesStore.getState().cancelCreatingDrawing();

    // Assert
    expect(notesStore.getState().creatingDrawing).toBeNull();
    expect(notesStore.getState().drawingProblem).toBeNull();
  });

  it('given a drawing in the tree, when opened, then it is to open, each time anew, and taken once opened (FR-DG-05)', async () => {
    // Arrange
    const notesStore = await loaded();

    // Act
    await notesStore.getState().openDrawing('Plan.excalidraw');
    const first = notesStore.getState().drawingToOpen;
    await notesStore.getState().openDrawing('Plan.excalidraw');
    const second = notesStore.getState().drawingToOpen;
    notesStore.getState().drawingOpened();

    // Assert
    expect(first?.path).toBe('Plan.excalidraw');
    expect(second?.seq).not.toBe(first?.seq);
    expect(notesStore.getState().drawingToOpen).toBeNull();
  });

  it('given a note being typed in, when a drawing is opened, then the typing is saved first', async () => {
    // Arrange
    const notesStore = await loaded();
    await notesStore.getState().openNote('Trip.md');
    notesStore.getState().edit('# Trip\nmore');

    // Act
    await notesStore.getState().openDrawing('Plan.excalidraw');

    // Assert
    expect(new TextDecoder().decode(await vault.read('Trip.md'))).toBe('# Trip\nmore');
  });

  it('given a link to a drawing in the open note, when followed, then the drawing is to open (FR-DG-05)', async () => {
    // Arrange
    await engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: emptyDrawing() });
    const openFile = vi.fn(() => Promise.resolve());
    await engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode('![[Plan.excalidraw]]') });
    const notesStore = createNotesStore({ notes: () => notes, sync: null, openFile });
    await notesStore.getState().load();
    await notesStore.getState().openNote('Trip.md');

    // Act
    await notesStore.getState().follow({ path: 'Plan.excalidraw', subpath: null });

    // Assert
    expect(notesStore.getState().drawingToOpen?.path).toBe('Sketches/Plan.excalidraw');
    expect(openFile).not.toHaveBeenCalled();
    expect(notesStore.getState().linkNotice).toBeNull();
  });

  it('given a link to a missing drawing, when followed, then it says it is not in the vault and offers no note (AF-03)', async () => {
    // Arrange
    const notesStore = await loaded();
    await notesStore.getState().openNote('Trip.md');

    // Act
    await notesStore.getState().follow({ path: 'Gone.excalidraw', subpath: null });

    // Assert
    expect(notesStore.getState().linkNotice).toEqual({ kind: 'not-in-vault', path: 'Gone.excalidraw' });
    expect(notesStore.getState().creating).toBeNull();
    expect(notesStore.getState().drawingToOpen).toBeNull();
  });

  it('given a drawing or an attachment changed by another device, when the change lands, then the embeds are shown again (FR-DG-06)', async () => {
    // Arrange
    const { source, send } = syncSource();
    const notesStore = await loaded(source);
    const before = notesStore.getState().embedsVersion;
    const change = (kind: string): RemoteChange => ({
      itemId: 'i',
      kind,
      name: kind === 'drawing' ? 'Plan.excalidraw' : 'photo.png',
      by: 'Phone',
      trashed: false,
      cameBack: false,
    });

    // Act
    send(change('drawing'));
    const afterDrawing = notesStore.getState().embedsVersion;
    send(change('attachment'));
    const afterAttachment = notesStore.getState().embedsVersion;
    send({ itemId: 'j', kind: 'pin', name: 'p', by: 'Phone', trashed: false, cameBack: false });

    // Assert
    expect(afterDrawing).toBeGreaterThan(before);
    expect(afterAttachment).toBeGreaterThan(afterDrawing);
    expect(notesStore.getState().embedsVersion).toBe(afterAttachment);
  });

  it('given the vault forgotten, when the state is cleared, then no drawing form or drawing to open is left', async () => {
    // Arrange
    const notesStore = await loaded();
    notesStore.getState().startCreatingDrawing('');
    await notesStore.getState().openDrawing('Plan.excalidraw');

    // Act
    notesStore.getState().forget();

    // Assert
    expect(notesStore.getState().creatingDrawing).toBeNull();
    expect(notesStore.getState().drawingToOpen).toBeNull();
  });

  it('given no vault, when a drawing is created, then nothing happens', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: null, sync: null });

    // Act
    const created = await notesStore.getState().createDrawing({ name: 'Plan', folder: '' });

    // Assert
    expect(created).toBe(false);
  });

  it('given the vault cannot be written, when a drawing is created, then the form says so', async () => {
    // Arrange
    const notesStore = await loaded();
    vi.spyOn(notes, 'createDrawing').mockRejectedValueOnce(new Error('disk'));
    notesStore.getState().startCreatingDrawing('');

    // Act
    const created = await notesStore.getState().createDrawing({ name: 'Plan', folder: '' });

    // Assert
    expect(created).toBe(false);
    expect(notesStore.getState().drawingProblem).toEqual({ kind: 'unavailable' });
  });
});
