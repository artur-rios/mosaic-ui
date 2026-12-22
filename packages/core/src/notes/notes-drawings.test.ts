import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VaultFileNotFoundError } from '../storage/errors';
import type { RecordStore } from '../storage/record-store';
import { ItemChangedError, SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { DrawingInvalidError, emptyDrawing } from './drawings';
import { EntryNameInvalidError, FolderNameInvalidError } from './entry-names';
import { DrawingWriteFailedError, Notes } from './notes';

// UC-26: drawings as files of the vault folder, made, opened and saved through the notes.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  items = new RecordStoreSyncItems(store, { vault });
  const key = await randomKey();
  const clock = new FakeClock(new Date('2026-12-05T10:00:00.000Z'));
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, key]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
    clock,
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    clock,
  });
});

afterEach(() => {
  close();
});

/** A drawing's file with `elements`, as Excalidraw writes one. */
function drawing(elements: Record<string, unknown>[] = []): Uint8Array {
  return encoder.encode(
    JSON.stringify({ type: 'excalidraw', version: 2, source: 'mosaic', elements, appState: {}, files: {} }, null, 2),
  );
}

const RECTANGLE = { id: 'r1', type: 'rectangle', x: 0, y: 0, width: 10, height: 10, version: 1 };
const ELLIPSE = { id: 'e1', type: 'ellipse', x: 0, y: 0, width: 10, height: 10, version: 1 };

describe('Notes.createDrawing', () => {
  it('given a name and a folder, when a drawing is created, then an empty .excalidraw file is there, a drawing waiting to upload (FR-DG-04, step 1)', async () => {
    // Arrange
    await vault.write('Sketches/Other.md', encoder.encode('x'));

    // Act
    const created = await notes.createDrawing({ name: 'Plan', folder: 'Sketches' });

    // Assert
    expect(created.path).toBe('Sketches/Plan.excalidraw');
    expect(await vault.read('Sketches/Plan.excalidraw')).toEqual(emptyDrawing());
    expect(await items.itemAt('Sketches/Plan.excalidraw')).toBe(created.itemId);
    expect(await items.get(created.itemId)).toMatchObject({
      kind: 'drawing',
      name: 'Sketches/Plan.excalidraw',
      contentKeyId: PERSONAL,
      pending: true,
    });
  });

  it('given the root and a name with the extension, when a drawing is created, then it is at the top, the extension once', async () => {
    // Act
    const created = await notes.createDrawing({ name: 'Plan.excalidraw', folder: '/' });

    // Assert
    expect(created.path).toBe('Plan.excalidraw');
  });

  it('given a folder typed in another case, when a drawing is created in it, then it goes in the folder that exists', async () => {
    // Arrange
    await vault.write('Work/Idea.md', encoder.encode('x'));

    // Act
    const created = await notes.createDrawing({ name: 'Plan', folder: 'WORK' });

    // Assert
    expect(created.path).toBe('Work/Plan.excalidraw');
  });

  it.each([
    ['', 'empty'],
    ['a/b', 'forbidden-character'],
    ['NUL', 'reserved'],
    ['Plan.', 'trailing-space-or-period'],
    ['plan', 'taken'],
  ])(
    'given the name %j, when a drawing is created, then it is refused as %s and nothing is written (AF-01)',
    async (name, problem) => {
      // Arrange
      await vault.write('Sketches/PLAN.excalidraw', drawing());

      // Act
      const act = notes.createDrawing({ name, folder: 'Sketches' });

      // Assert
      await expect(act).rejects.toBeInstanceOf(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ problem });
      expect((await vault.list()).map((entry) => entry.path)).toEqual(['Sketches/PLAN.excalidraw']);
    },
  );

  it('given a folder name the vault cannot hold, when a drawing is created in it, then the folder is refused (AF-01)', async () => {
    // Act
    const act = notes.createDrawing({ name: 'Plan', folder: 'Work:2027' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(FolderNameInvalidError);
  });
});

describe('Notes.openDrawing', () => {
  it('given a drawing, when opened, then answers its bytes, its scene and its item (FR-DG-05, step 1)', async () => {
    // Arrange
    const created = await notes.createDrawing({ name: 'Plan', folder: '' });

    // Act
    const opened = await notes.openDrawing('Plan.excalidraw');

    // Assert
    expect(opened).toEqual({
      path: 'Plan.excalidraw',
      itemId: created.itemId,
      bytes: emptyDrawing(),
      scene: { elements: [], appState: { gridSize: 20, viewBackgroundColor: '#ffffff' }, files: {} },
    });
  });

  it('given a file that is not a valid drawing, when opened, then it is refused and the file is left byte for byte (AF-02)', async () => {
    // Arrange
    const garbage = encoder.encode('{"type": "excalidraw", "elements": "nope"}\n');
    await vault.write('Broken.excalidraw', garbage);
    const save = vi.spyOn(engine, 'save');

    // Act
    const act = notes.openDrawing('Broken.excalidraw');

    // Assert
    await expect(act).rejects.toBeInstanceOf(DrawingInvalidError);
    expect(await vault.read('Broken.excalidraw')).toEqual(garbage);
    expect(save).not.toHaveBeenCalled();
  });

  it('given no file at the path, when opened, then it is not found', async () => {
    // Act
    const act = notes.openDrawing('Gone.excalidraw');

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultFileNotFoundError);
  });
});

describe('Notes.saveDrawing', () => {
  it('given a drawing changed on the canvas, when saved, then its file holds the new bytes, waiting to upload (FR-DG-05, step 2)', async () => {
    // Arrange
    const created = await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    const next = drawing([RECTANGLE]);

    // Act
    const saved = await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next });

    // Assert
    expect(saved).toEqual({ outcome: 'saved', bytes: next });
    expect(await vault.read('Plan.excalidraw')).toEqual(next);
    expect(await items.get(created.itemId)).toMatchObject({ kind: 'drawing', pending: true });
    expect((await items.get(created.itemId))?.body).toEqual(next);
  });

  it('given nothing changed, when saved, then nothing is written', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    const save = vi.spyOn(engine, 'save');

    // Act
    const saved = await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: bytes.slice() });

    // Assert
    expect(saved.outcome).toBe('unchanged');
    expect(save).not.toHaveBeenCalled();
  });

  it('given a drawing another app wrote, when saved, then it becomes a drawing item where it is', async () => {
    // Arrange
    await vault.write('Outside.excalidraw', drawing());
    const { bytes, itemId } = await notes.openDrawing('Outside.excalidraw');

    // Act
    await notes.saveDrawing({ path: 'Outside.excalidraw', base: bytes, next: drawing([RECTANGLE]) });

    // Assert
    expect(itemId).toBeNull();
    const now = await items.itemAt('Outside.excalidraw');
    expect(await items.get(now ?? '')).toMatchObject({ kind: 'drawing', name: 'Outside.excalidraw' });
    expect(await vault.read('Outside.excalidraw')).toEqual(drawing([RECTANGLE]));
  });

  it('given the file changed meanwhile and nothing drawn, when saved, then the change is taken as it is (sync while open)', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    await vault.write('Plan.excalidraw', drawing([ELLIPSE]));
    const save = vi.spyOn(engine, 'save');

    // Act
    const saved = await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: bytes });

    // Assert
    expect(saved).toEqual({ outcome: 'reloaded', bytes: drawing([ELLIPSE]) });
    expect(save).not.toHaveBeenCalled();
  });

  it('given the file changed meanwhile and something drawn, when saved, then the drawing keeps what was drawn and the other version is a conflict copy beside it (FR-SY-07)', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: 'Sketches' });
    const { bytes } = await notes.openDrawing('Sketches/Plan.excalidraw');
    await vault.write('Sketches/Plan.excalidraw', drawing([ELLIPSE]));

    // Act
    const saved = await notes.saveDrawing({
      path: 'Sketches/Plan.excalidraw',
      base: bytes,
      next: drawing([RECTANGLE]),
      by: 'Phone',
    });

    // Assert
    const copy = 'Sketches/Plan (conflict copy from Phone, 2026-12-05).excalidraw';
    expect(saved).toEqual({ outcome: 'conflict-copy', bytes: drawing([RECTANGLE]), conflictCopy: copy });
    expect(await vault.read('Sketches/Plan.excalidraw')).toEqual(drawing([RECTANGLE]));
    expect(await vault.read(copy)).toEqual(drawing([ELLIPSE]));
    expect(await items.get((await items.itemAt(copy)) ?? '')).toMatchObject({ kind: 'drawing', pending: true });
  });

  it('given the file changed meanwhile and something drawn, when saved, then the copy is made through the one conflict-copy path every merge uses (UC-16 AF-01)', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    await vault.write('Plan.excalidraw', drawing([ELLIPSE]));
    const saveConflictCopy = vi.spyOn(engine, 'saveConflictCopy');

    // Act
    await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: drawing([RECTANGLE]), by: 'Phone' });

    // Assert
    expect(saveConflictCopy).toHaveBeenCalledWith(
      expect.objectContaining({ of: 'Plan.excalidraw', kind: 'drawing', body: drawing([ELLIPSE]), by: 'Phone' }),
    );
  });

  it('given a conflict copy of that name already, when another is made, then it is numbered before the extension', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    await vault.write('Plan (conflict copy from another app, 2026-12-05).excalidraw', drawing());
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    await vault.write('Plan.excalidraw', drawing([ELLIPSE]));

    // Act
    const saved = await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: drawing([RECTANGLE]) });

    // Assert
    expect(saved.conflictCopy).toBe('Plan (conflict copy from another app, 2026-12-05) 2.excalidraw');
  });

  it('given the file gone meanwhile, when saved, then it is written again', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    await vault.delete('Plan.excalidraw');

    // Act
    const saved = await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: drawing([RECTANGLE]) });

    // Assert
    expect(saved.outcome).toBe('saved');
    expect(await vault.read('Plan.excalidraw')).toEqual(drawing([RECTANGLE]));
  });

  it('given a change arriving while saving, when the save is refused as changed, then it reads the file again and keeps both', async () => {
    // Arrange
    const created = await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');
    const save = engine.save.bind(engine);
    vi.spyOn(engine, 'save').mockImplementationOnce(async () => {
      await save({ itemId: created.itemId, kind: 'drawing', name: 'Plan.excalidraw', body: drawing([ELLIPSE]) });
      throw new ItemChangedError();
    });

    // Act
    const saved = await notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: drawing([RECTANGLE]) });

    // Assert
    expect(saved.outcome).toBe('conflict-copy');
    expect(await vault.read('Plan.excalidraw')).toEqual(drawing([RECTANGLE]));
    expect(await vault.read(saved.conflictCopy ?? '')).toEqual(drawing([ELLIPSE]));
  });

  it('given bytes that are not a drawing, when saved, then nothing is written over the file', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    const { bytes } = await notes.openDrawing('Plan.excalidraw');

    // Act
    const act = notes.saveDrawing({ path: 'Plan.excalidraw', base: bytes, next: encoder.encode('oops') });

    // Assert
    await expect(act).rejects.toBeInstanceOf(DrawingInvalidError);
    expect(await vault.read('Plan.excalidraw')).toEqual(emptyDrawing());
  });

  it.each([
    [Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }), 'permission'],
    [new DOMException('The quota has been exceeded.', 'QuotaExceededError'), 'quota'],
    ['something else', 'unknown'],
  ])(
    'given the write fails with %s, when saved, then it fails saying why without the drawing',
    async (error, problem) => {
      // Arrange
      await notes.createDrawing({ name: 'Secret plan', folder: '' });
      const { bytes } = await notes.openDrawing('Secret plan.excalidraw');
      vi.spyOn(engine, 'save').mockRejectedValueOnce(error);

      // Act
      const saving = notes.saveDrawing({ path: 'Secret plan.excalidraw', base: bytes, next: drawing([RECTANGLE]) });

      // Assert
      await expect(saving).rejects.toBeInstanceOf(DrawingWriteFailedError);
      await expect(saving).rejects.toMatchObject({ code: 'drawing-write-failed', problem });
      await expect(saving).rejects.not.toHaveProperty('message', expect.stringMatching(/Secret|secret/u));
    },
  );
});

describe('Notes.drawings', () => {
  it('given drawings, notes and hidden files, when the drawings are listed, then answers each drawing by path with its item', async () => {
    // Arrange
    const plan = await notes.createDrawing({ name: 'Plan', folder: 'Work' });
    await vault.write('Outside.excalidraw', drawing());
    await vault.write('Idea.md', encoder.encode('x'));
    await vault.write('.trash/Old.excalidraw', drawing());

    // Act
    const drawings = await notes.drawings();

    // Assert
    expect(drawings).toEqual([
      { path: 'Outside.excalidraw', itemId: null },
      { path: 'Work/Plan.excalidraw', itemId: plan.itemId },
    ]);
  });
});

describe('Notes and drawings elsewhere', () => {
  it('given a drawing and a note, when the tree is read, then the drawing shows by its file name, marked a drawing', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: '' });
    await vault.write('Idea.md', encoder.encode('x'));

    // Act
    const tree = await notes.tree();

    // Assert
    expect(tree.files).toEqual([
      { name: 'Idea', path: 'Idea.md', note: true },
      { name: 'Plan.excalidraw', path: 'Plan.excalidraw', note: false, drawing: true },
    ]);
  });

  it('given a drawing file added to a note, when it is copied in, then it is a drawing item', async () => {
    // Arrange
    await vault.write('Trip.md', encoder.encode('# Trip\n'));

    // Act
    const added = await notes.addAttachment({ name: 'map.excalidraw', content: drawing(), note: 'Trip.md' });

    // Assert
    expect(added.embed).toBe('![[map.excalidraw]]');
    expect(await items.get(added.itemId)).toMatchObject({ kind: 'drawing', name: 'attachments/map.excalidraw' });
  });

  it('given a drawing embedded in notes, when it is renamed and moved, then every embed follows it (UC-20, FR-NO-10)', async () => {
    // Arrange
    await notes.createDrawing({ name: 'Plan', folder: 'Sketches' });
    await vault.write(
      'Trip.md',
      encoder.encode('See ![[Plan.excalidraw]] and [[Sketches/Plan.excalidraw|the plan]].\n'),
    );

    // Act
    await notes.rename('Sketches/Plan.excalidraw', 'Route.excalidraw');
    await notes.move('Sketches/Route.excalidraw', 'Archive');

    // Assert
    expect(decoder.decode(await vault.read('Trip.md'))).toBe(
      'See ![[Route.excalidraw]] and [[Archive/Route.excalidraw|the plan]].\n',
    );
    expect(await vault.read('Archive/Route.excalidraw')).toEqual(emptyDrawing());
  });
});
