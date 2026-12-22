import { Notes, RecordStoreSyncItems, SyncEngine, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileToSave } from '../platform/services';
import { createImageExportStore, type ImageExportRequest } from './image-export-store';

// Exporting a diagram or a drawing (UC-27): the format chosen, the image made, then saved where the User says (step 2),
// or into the vault as an attachment that syncs (AF-02).

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let items: RecordStoreSyncItems;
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
});

afterEach(() => {
  close();
});

function notesWith(itemLimit: number | null = null): Notes {
  return new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    itemLimit: () => Promise.resolve(itemLimit),
  });
}

function request(overrides: Partial<ImageExportRequest> = {}): ImageExportRequest {
  return {
    subject: 'diagram',
    name: 'Plan diagram',
    from: 'Projects/Plan.md',
    render: (format) => Promise.resolve(format === 'png' ? new Uint8Array([137, 80, 78, 71]) : new Uint8Array([60])),
    ...overrides,
  };
}

describe('createImageExportStore (UC-27)', () => {
  it('given an export started, when nothing is chosen yet, then the dialog offers PNG first and nothing is saved', () => {
    // Arrange
    const exports = createImageExportStore({ saveFile: null, notes: null });

    // Act
    exports.getState().start(request());

    // Assert
    expect(exports.getState().request?.name).toBe('Plan diagram');
    expect(exports.getState().format).toBe('png');
    expect(exports.getState().busy).toBe(false);
    expect(exports.getState().saved).toBeNull();
  });

  it.each([
    ['png', 'Plan diagram.png', 'image/png', [137, 80, 78, 71]],
    ['svg', 'Plan diagram.svg', 'image/svg+xml', [60]],
  ] as const)(
    'given %s chosen, when saved as a file, then the image is made in that format and saved under its name (steps 1 to 3)',
    async (format, name, mediaType, bytes) => {
      // Arrange
      const saved: FileToSave[] = [];
      const exports = createImageExportStore({
        saveFile: (file) => {
          saved.push(file);
          return Promise.resolve(true);
        },
        notes: null,
      });
      exports.getState().start(request());
      exports.getState().choose(format);

      // Act
      await exports.getState().saveAs();

      // Assert
      expect(saved).toEqual([{ name, mediaType, bytes: new Uint8Array(bytes) }]);
      expect(exports.getState().request).toBeNull();
      expect(exports.getState().saved).toEqual({ where: 'file', name });
    },
  );

  it('given the save dialog cancelled, when saved as a file, then nothing is saved and the dialog stays open', async () => {
    // Arrange
    const exports = createImageExportStore({ saveFile: () => Promise.resolve(false), notes: null });
    exports.getState().start(request());

    // Act
    await exports.getState().saveAs();

    // Assert
    expect(exports.getState().request).not.toBeNull();
    expect(exports.getState().saved).toBeNull();
    expect(exports.getState().problem).toBeNull();
    expect(exports.getState().busy).toBe(false);
  });

  it('given an image that cannot be made, when saved, then it says so and nothing is saved', async () => {
    // Arrange
    const saveFile = vi.fn(() => Promise.resolve(true));
    const exports = createImageExportStore({ saveFile, notes: null });
    exports.getState().start(request({ render: () => Promise.reject(new Error('no canvas')) }));

    // Act
    await exports.getState().saveAs();

    // Assert
    expect(saveFile).not.toHaveBeenCalled();
    expect(exports.getState().problem).toEqual({ kind: 'render' });
    expect(exports.getState().request).not.toBeNull();
  });

  it('given a file that cannot be written, when saved as a file, then it says so', async () => {
    // Arrange
    const exports = createImageExportStore({ saveFile: () => Promise.reject(new Error('denied')), notes: null });
    exports.getState().start(request());

    // Act
    await exports.getState().saveAs();

    // Assert
    expect(exports.getState().problem).toEqual({ kind: 'save' });
    expect(exports.getState().saved).toBeNull();
  });

  it('given the image saved into the vault, when saved, then it is an attachment in the attachments folder that waits to sync (AF-02)', async () => {
    // Arrange
    const notes = notesWith();
    await notes.setAttachmentsFolder('Files');
    const onSavedToVault = vi.fn();
    const exports = createImageExportStore({ saveFile: null, notes: () => notes, onSavedToVault });
    exports.getState().start(request());
    exports.getState().choose('svg');

    // Act
    await exports.getState().saveToVault();

    // Assert
    expect(await vault.read('Files/Plan diagram.svg')).toEqual(new Uint8Array([60]));
    const itemId = await items.itemAt('Files/Plan diagram.svg');
    expect(await engine.item(itemId ?? '')).toMatchObject({
      kind: 'attachment',
      name: 'Files/Plan diagram.svg',
      pending: true,
    });
    expect(exports.getState().saved).toEqual({ where: 'vault', path: 'Files/Plan diagram.svg' });
    expect(exports.getState().request).toBeNull();
    expect(onSavedToVault).toHaveBeenCalledOnce();
  });

  it('given a name the attachments folder already holds, when saved into the vault, then it gets a number (AF-02)', async () => {
    // Arrange
    const notes = notesWith();
    await vault.write('attachments/Plan diagram.png', new Uint8Array([1]));
    const exports = createImageExportStore({ saveFile: null, notes: () => notes });
    exports.getState().start(request());

    // Act
    await exports.getState().saveToVault();

    // Assert
    expect(exports.getState().saved).toEqual({ where: 'vault', path: 'attachments/Plan diagram 1.png' });
    expect(await vault.read('attachments/Plan diagram.png')).toEqual(new Uint8Array([1]));
  });

  it('given an image larger than the item limit, when saved into the vault, then it is refused with the limit and nothing is copied (AF-02, UC-23 AF-01)', async () => {
    // Arrange
    const exports = createImageExportStore({ saveFile: null, notes: () => notesWith(10) });
    exports.getState().start(request());

    // Act
    await exports.getState().saveToVault();

    // Assert
    expect(exports.getState().problem).toEqual({
      kind: 'vault',
      problem: { name: 'Plan diagram.png', kind: 'too-large', limitBytes: 10 },
    });
    expect(await vault.list()).toEqual([]);
    expect(exports.getState().request).not.toBeNull();
  });

  it('given an export open, when cancelled, then the dialog closes and nothing is saved', () => {
    // Arrange
    const exports = createImageExportStore({ saveFile: null, notes: null });
    exports.getState().start(request());

    // Act
    exports.getState().cancel();

    // Assert
    expect(exports.getState().request).toBeNull();
    expect(exports.getState().saved).toBeNull();
  });

  it('given a platform and a vault, when made, then it says how a file is saved and that the vault can take one', () => {
    // Act
    const web = createImageExportStore({ saveFile: () => Promise.resolve(true), notes: () => notesWith(), web: true });
    const app = createImageExportStore({ saveFile: () => Promise.resolve(true), notes: null });
    const none = createImageExportStore({ saveFile: null, notes: null });

    // Assert
    expect([web.getState().savesBy, web.getState().canSaveToVault]).toEqual(['download', true]);
    expect([app.getState().savesBy, app.getState().canSaveToVault]).toEqual(['dialog', false]);
    expect(none.getState().savesBy).toBeNull();
  });

  it('given a saved image, when another export starts, then what was said of the last one is let go', async () => {
    // Arrange
    const exports = createImageExportStore({ saveFile: () => Promise.resolve(true), notes: null });
    exports.getState().start(request());
    await exports.getState().saveAs();

    // Act
    exports.getState().start(request({ subject: 'drawing', name: 'Sketch', from: 'Sketch.excalidraw' }));

    // Assert
    expect(exports.getState().saved).toBeNull();
    expect(exports.getState().request?.subject).toBe('drawing');
  });
});
