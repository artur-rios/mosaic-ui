import {
  DrawingWriteFailedError,
  emptyDrawing,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  type RecordStore,
  type RemoteChange,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDrawingStore, type DrawingSyncSource } from './drawing-store';

// The drawing open in the canvas (UC-26 step 2, FR-DG-05): opened from its file, saved a pause after drawing and on
// close, and kept in step with changes from other devices.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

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
  vi.useRealTimers();
});

/** A drawing's file holding `elements`, as Excalidraw writes it. */
function scene(elements: Record<string, unknown>[], background = '#ffffff'): string {
  return JSON.stringify(
    {
      type: 'excalidraw',
      version: 2,
      source: 'mosaic',
      elements,
      appState: { viewBackgroundColor: background },
      files: {},
    },
    null,
    2,
  );
}

const RECTANGLE = { id: 'r', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 1 };
const ELLIPSE = { id: 'e', type: 'ellipse', x: 0, y: 0, width: 10, height: 10, version: 1 };

function syncSource() {
  const listeners: ((change: RemoteChange) => void)[] = [];
  const source: DrawingSyncSource = {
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

async function text(path: string): Promise<string> {
  return decoder.decode(await vault.read(path));
}

async function opened(options: { sync?: DrawingSyncSource; saveDelayMs?: number } = {}) {
  await engine.save({ kind: 'drawing', name: 'Plan.excalidraw', body: emptyDrawing() });
  const drawingStore = createDrawingStore({ notes: () => notes, sync: options.sync ?? null, ...options });
  await drawingStore.getState().open('Plan.excalidraw');
  return drawingStore;
}

describe('createDrawingStore (UC-26)', () => {
  it('given a drawing, when opened, then its scene is ready for the canvas, saved as it is', async () => {
    // Act
    const drawingStore = await opened();

    // Assert
    const state = drawingStore.getState();
    expect(state.path).toBe('Plan.excalidraw');
    expect(state.status).toBe('ready');
    expect(state.scene).toEqual({
      elements: [],
      appState: { gridSize: 20, viewBackgroundColor: '#ffffff' },
      files: {},
    });
    expect(state.saving).toBe('saved');
    expect(state.name).toBe('Plan');
  });

  it('given a drawing changed in the canvas, when the drawing pauses, then the file holds the scene once (FR-DG-05)', async () => {
    // Arrange
    vi.useFakeTimers();
    const drawingStore = await opened({ saveDelayMs: 1000 });
    const serialize = vi.fn(() => scene([RECTANGLE]));

    // Act
    drawingStore.getState().change(serialize);
    drawingStore.getState().change(serialize);
    expect(drawingStore.getState().saving).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(1000);
    await drawingStore.getState().flush();

    // Assert
    expect(await text('Plan.excalidraw')).toBe(scene([RECTANGLE]));
    expect(serialize).toHaveBeenCalledTimes(1);
    expect(drawingStore.getState().saving).toBe('saved');
  });

  it('given a change not saved yet, when the drawing closes, then it is saved first and the store is empty', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    drawingStore.getState().change(() => scene([RECTANGLE]));

    // Act
    const closed = await drawingStore.getState().close();

    // Assert
    expect(closed).toBe(true);
    expect(await text('Plan.excalidraw')).toBe(scene([RECTANGLE]));
    expect(drawingStore.getState().path).toBeNull();
    expect(drawingStore.getState().status).toBe('idle');
  });

  it('given the canvas sends what the file already holds, when saved, then nothing is written', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 0 });
    const write = vi.spyOn(vault, 'write');

    // Act
    drawingStore.getState().change(() => decoder.decode(emptyDrawing()));
    await drawingStore.getState().flush();

    // Assert
    expect(write).not.toHaveBeenCalled();
    expect(drawingStore.getState().saving).toBe('saved');
  });

  it('given a file that is not a valid drawing, when opened, then it says it cannot be opened, and nothing is ever written to it (AF-02)', async () => {
    // Arrange
    await vault.write('Broken.excalidraw', encoder.encode('{"type": "not a drawing"}'));
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null, saveDelayMs: 0 });
    const write = vi.spyOn(vault, 'write');

    // Act
    await drawingStore.getState().open('Broken.excalidraw');
    drawingStore.getState().change(() => scene([RECTANGLE]));
    await drawingStore.getState().flush();
    await drawingStore.getState().close();

    // Assert
    expect(drawingStore.getState().status).toBe('idle');
    expect(write).not.toHaveBeenCalled();
    expect(await text('Broken.excalidraw')).toBe('{"type": "not a drawing"}');
  });

  it('given a file that is not a valid drawing, when opened, then its status says so', async () => {
    // Arrange
    await vault.write('Broken.excalidraw', encoder.encode('not json'));
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null });

    // Act
    await drawingStore.getState().open('Broken.excalidraw');

    // Assert
    expect(drawingStore.getState().status).toBe('invalid');
    expect(drawingStore.getState().scene).toBeNull();
  });

  it('given a drawing that is not in the vault, when opened, then it says it is missing', async () => {
    // Arrange
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null });

    // Act
    await drawingStore.getState().open('Gone.excalidraw');

    // Assert
    expect(drawingStore.getState().status).toBe('missing');
  });

  it('given the vault cannot be read, when opened, then it says it failed', async () => {
    // Arrange
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null });
    vi.spyOn(notes, 'openDrawing').mockRejectedValueOnce(new Error('disk'));

    // Act
    await drawingStore.getState().open('Plan.excalidraw');

    // Assert
    expect(drawingStore.getState().status).toBe('failed');
  });

  it('given no vault, when opened, then it says it failed and nothing is read', async () => {
    // Arrange
    const drawingStore = createDrawingStore({ notes: null, sync: null });

    // Act
    await drawingStore.getState().open('Plan.excalidraw');

    // Assert
    expect(drawingStore.getState().status).toBe('failed');
  });

  it('given another device changed the open drawing and nothing was drawn here, when its change lands, then the canvas shows it (sync while open)', async () => {
    // Arrange
    const { source, send } = syncSource();
    const drawingStore = await opened({ sync: source, saveDelayMs: 0 });
    const itemId = (await items.itemAt('Plan.excalidraw')) ?? '';
    const before = drawingStore.getState().sceneSeq;
    await vault.write('Plan.excalidraw', encoder.encode(scene([ELLIPSE])));

    // Act
    send({ itemId, kind: 'drawing', name: 'Plan.excalidraw', by: 'Phone', trashed: false, cameBack: false });
    await drawingStore.getState().flush();

    // Assert
    const state = drawingStore.getState();
    expect(state.scene?.elements).toEqual([ELLIPSE]);
    expect(state.sceneSeq).toBeGreaterThan(before);
    expect(state.notice).toEqual({ kind: 'updated', by: 'Phone' });
    expect(await text('Plan.excalidraw')).toBe(scene([ELLIPSE]));
  });

  it('given another device changed the open drawing while it was drawn here, when its change lands, then this drawing is kept and theirs is a conflict copy (sync while open)', async () => {
    // Arrange
    const { source, send } = syncSource();
    const drawingStore = await opened({ sync: source, saveDelayMs: 60_000 });
    const itemId = (await items.itemAt('Plan.excalidraw')) ?? '';
    drawingStore.getState().change(() => scene([RECTANGLE]));
    await vault.write('Plan.excalidraw', encoder.encode(scene([ELLIPSE])));

    // Act
    send({ itemId, kind: 'drawing', name: 'Plan.excalidraw', by: 'Phone', trashed: false, cameBack: false });
    await drawingStore.getState().flush();

    // Assert
    const state = drawingStore.getState();
    expect(await text('Plan.excalidraw')).toBe(scene([RECTANGLE]));
    expect(state.notice).toEqual({
      kind: 'conflict-copy',
      by: 'Phone',
      copy: expect.stringMatching(/^Plan \(conflict copy from Phone, .+\)\.excalidraw$/u) as string,
    });
    expect(await text(state.notice?.kind === 'conflict-copy' ? state.notice.copy : '')).toBe(scene([ELLIPSE]));
    expect(state.saving).toBe('saved');
  });

  it('given the open drawing renamed on another device, when its change lands, then it stays open at its new path', async () => {
    // Arrange
    const { source, send } = syncSource();
    const drawingStore = await opened({ sync: source, saveDelayMs: 0 });
    const itemId = (await items.itemAt('Plan.excalidraw')) ?? '';
    await vault.move('Plan.excalidraw', 'Route.excalidraw');

    // Act
    send({ itemId, kind: 'drawing', name: 'Route.excalidraw', by: 'Phone', trashed: false, cameBack: false });
    await drawingStore.getState().flush();

    // Assert
    expect(drawingStore.getState().path).toBe('Route.excalidraw');
    expect(drawingStore.getState().name).toBe('Route');
  });

  it('given a change to another item, when it lands, then the open drawing is left as it is', async () => {
    // Arrange
    const { source, send } = syncSource();
    const drawingStore = await opened({ sync: source, saveDelayMs: 0 });
    const before = drawingStore.getState().sceneSeq;

    // Act
    send({ itemId: 'other', kind: 'drawing', name: 'Other.excalidraw', by: 'Phone', trashed: false, cameBack: false });
    send({ itemId: 'note', kind: 'note', name: 'Plan.excalidraw', by: 'Phone', trashed: false, cameBack: false });
    await drawingStore.getState().flush();

    // Assert
    expect(drawingStore.getState().sceneSeq).toBe(before);
    expect(drawingStore.getState().notice).toBeNull();
  });

  it('given the vault folder cannot be written, when saved, then the drawing stays and says why; the next change tries again', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 0 });
    const save = vi.spyOn(notes, 'saveDrawing').mockRejectedValueOnce(new DrawingWriteFailedError('disk-full'));

    // Act
    drawingStore.getState().change(() => scene([RECTANGLE]));
    await drawingStore.getState().flush();
    const failed = drawingStore.getState();
    drawingStore.getState().change(() => scene([RECTANGLE]));
    await drawingStore.getState().flush();

    // Assert
    expect(failed.saving).toBe('failed');
    expect(failed.failure).toBe('disk-full');
    expect(save).toHaveBeenCalledTimes(2);
    expect(drawingStore.getState().saving).toBe('saved');
    expect(drawingStore.getState().failure).toBeNull();
    expect(await text('Plan.excalidraw')).toBe(scene([RECTANGLE]));
  });

  it('given a save that fails for another reason, when the drawing closes, then it says so and stays open', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    vi.spyOn(notes, 'saveDrawing').mockRejectedValueOnce(new Error('boom'));
    drawingStore.getState().change(() => scene([RECTANGLE]));

    // Act
    const closed = await drawingStore.getState().close();

    // Assert
    expect(closed).toBe(false);
    expect(drawingStore.getState().path).toBe('Plan.excalidraw');
    expect(drawingStore.getState().failure).toBe('unknown');
  });

  it('given a drawing that could not be saved, when it is closed without saving, then it closes and the change is let go', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    vi.spyOn(notes, 'saveDrawing').mockRejectedValue(new Error('boom'));
    drawingStore.getState().change(() => scene([RECTANGLE]));
    await drawingStore.getState().close();

    // Act
    drawingStore.getState().discard();

    // Assert
    expect(drawingStore.getState().path).toBeNull();
    expect(await text('Plan.excalidraw')).toBe(decoder.decode(emptyDrawing()));
  });

  it('given the vault forgotten, when the state is cleared, then nothing is open and nothing waiting is saved', async () => {
    // Arrange
    vi.useFakeTimers();
    const drawingStore = await opened({ saveDelayMs: 1000 });
    drawingStore.getState().change(() => scene([RECTANGLE]));

    // Act
    drawingStore.getState().forget();
    await vi.advanceTimersByTimeAsync(2000);

    // Assert
    expect(drawingStore.getState().path).toBeNull();
    expect(await text('Plan.excalidraw')).toBe(decoder.decode(emptyDrawing()));
  });

  it('given another drawing opened, when it opens, then the first one is saved first', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    await engine.save({ kind: 'drawing', name: 'Other.excalidraw', body: emptyDrawing() });
    drawingStore.getState().change(() => scene([RECTANGLE]));

    // Act
    await drawingStore.getState().open('Other.excalidraw');

    // Assert
    expect(await text('Plan.excalidraw')).toBe(scene([RECTANGLE]));
    expect(drawingStore.getState().path).toBe('Other.excalidraw');
  });
});

describe('createDrawingStore: the drawing as drawn now (UC-27)', () => {
  it('given a change not saved yet, when the drawing is asked for, then it is the scene drawn, without saving it', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    drawingStore.getState().change(() => scene([RECTANGLE], '#fafafa'));

    // Act
    const drawn = drawingStore.getState().current();

    // Assert
    expect(drawn?.elements).toEqual([RECTANGLE]);
    expect(drawn?.appState).toEqual({ viewBackgroundColor: '#fafafa' });
    expect(drawingStore.getState().saving).toBe('unsaved');
    expect(JSON.parse(await text('Plan.excalidraw'))).toMatchObject({ elements: [] });
  });

  it('given a change being saved, when the drawing is asked for before the save ends, then it is the scene drawn, not the one saved before', async () => {
    // Arrange: the save of what was drawn has started and not ended.
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    const saveDrawing = notes.saveDrawing.bind(notes);
    const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
    const save = vi.spyOn(notes, 'saveDrawing').mockImplementationOnce(async (request) => {
      await held;
      return saveDrawing(request);
    });
    drawingStore.getState().change(() => scene([RECTANGLE]));
    const flushed = drawingStore.getState().flush();
    await vi.waitFor(() => {
      expect(save).toHaveBeenCalledOnce();
    });

    // Act
    const drawn = drawingStore.getState().current();

    // Assert
    expect(drawingStore.getState().saving).toBe('saving');
    expect(drawn?.elements).toEqual([RECTANGLE]);

    // And once saved, the same.
    release(undefined);
    await flushed;
    expect(drawingStore.getState().current()?.elements).toEqual([RECTANGLE]);
  });

  it('given nothing drawn since it opened, when the drawing is asked for, then it is the scene the file holds', async () => {
    // Arrange
    const drawingStore = await opened();

    // Act
    const drawn = drawingStore.getState().current();

    // Assert
    expect(drawn).toEqual(drawingStore.getState().scene);
  });

  it('given the canvas answering something that is no drawing, when the drawing is asked for, then it is the scene shown', async () => {
    // Arrange
    const drawingStore = await opened({ saveDelayMs: 60_000 });
    drawingStore.getState().change(() => 'not a drawing');

    // Act
    const drawn = drawingStore.getState().current();

    // Assert
    expect(drawn).toEqual(drawingStore.getState().scene);
  });

  it('given no drawing open, when the drawing is asked for, then there is none', () => {
    // Arrange
    const drawingStore = createDrawingStore({ notes: () => notes, sync: null });

    // Act
    const drawn = drawingStore.getState().current();

    // Assert
    expect(drawn).toBeNull();
  });
});
