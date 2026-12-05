import {
  AttachmentTooLargeError,
  AttachmentWriteFailedError,
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  type RecordStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNotesStore, type NotesStoreOptions } from './notes-store';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
/** 5 December 2026, 10:00 on this machine's clock: what a pasted image is named after. */
const NOW = new Date(2026, 11, 5, 10, 0, 0);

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

async function opened(options: Partial<NotesStoreOptions> = {}) {
  await engine.save({ kind: 'note', name: 'Trip.md', body: encoder.encode('# Trip\n') });
  const notesStore = createNotesStore({ notes: () => notes, sync: null, now: () => NOW, ...options });
  await notesStore.getState().load();
  await notesStore.getState().openNote('Trip.md');
  return notesStore;
}

function photo(name = 'photo.png', type = 'image/png') {
  return new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], name, { type });
}

describe('createNotesStore attachments (UC-23)', () => {
  it('given a file picked for the open note, when attached, then it is in the attachments folder and its embed is answered', async () => {
    // Arrange
    const notesStore = await opened();

    // Act
    const embeds = await notesStore.getState().attach([photo()], 'pick');

    // Assert
    expect(embeds).toEqual(['![[photo.png]]']);
    expect(await vault.read('attachments/photo.png')).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    expect(notesStore.getState().targets.resolve('photo.png', 'Trip.md')).toBe('attachments/photo.png');
    expect(notesStore.getState().attachProblem).toBeNull();
  });

  it('given an image pasted, when attached, then it is named for when it was pasted', async () => {
    // Arrange
    const notesStore = await opened();

    // Act
    const embeds = await notesStore.getState().attach([photo('image.png')], 'paste');

    // Assert
    expect(embeds).toEqual(['![[Pasted image 20261205100000.png]]']);
    expect((await vault.list()).map((entry) => entry.path)).toContain('attachments/Pasted image 20261205100000.png');
  });

  it('given a file that is no image pasted or dropped, when attached, then it keeps its name', async () => {
    // Arrange
    const notesStore = await opened();

    // Act
    const pasted = await notesStore.getState().attach([photo('paper.pdf', 'application/pdf')], 'paste');
    const dropped = await notesStore.getState().attach([photo('photo.png')], 'drop');

    // Assert
    expect(pasted).toEqual(['![[paper.pdf]]']);
    expect(dropped).toEqual(['![[photo.png]]']);
  });

  it('given two files of the same name, when attached together, then the second is numbered (step 2)', async () => {
    // Arrange
    const notesStore = await opened();

    // Act
    const embeds = await notesStore.getState().attach([photo(), photo()], 'pick');

    // Assert
    expect(embeds).toEqual(['![[photo.png]]', '![[photo 1.png]]']);
  });

  it('given a file larger than the item limit, when attached, then it is refused, saying the limit, and nothing is added (AF-01)', async () => {
    // Arrange
    const notesStore = await opened();
    vi.spyOn(notes, 'addAttachment').mockRejectedValue(new AttachmentTooLargeError(2 * 1024 * 1024));

    // Act
    const embeds = await notesStore.getState().attach([photo('scan.pdf', 'application/pdf')], 'pick');

    // Assert
    expect(embeds).toEqual([]);
    expect(notesStore.getState().attachProblem).toEqual({
      kind: 'too-large',
      name: 'scan.pdf',
      limitBytes: 2 * 1024 * 1024,
    });
  });

  it('given a file that cannot be written, when attached, then it says why and the files after it are not tried', async () => {
    // Arrange
    const notesStore = await opened();
    const adding = vi.spyOn(notes, 'addAttachment').mockRejectedValue(new AttachmentWriteFailedError('disk-full'));

    // Act
    const embeds = await notesStore.getState().attach([photo(), photo('b.png')], 'pick');

    // Assert
    expect(embeds).toEqual([]);
    expect(adding).toHaveBeenCalledTimes(1);
    expect(notesStore.getState().attachProblem).toEqual({
      kind: 'write-failed',
      name: 'photo.png',
      problem: 'disk-full',
    });
  });

  it('given a problem said, when a file is attached after it, then the problem goes', async () => {
    // Arrange
    const notesStore = await opened();
    vi.spyOn(notes, 'addAttachment').mockRejectedValueOnce(new AttachmentTooLargeError(1024));
    await notesStore.getState().attach([photo()], 'pick');

    // Act
    await notesStore.getState().attach([photo()], 'pick');

    // Assert
    expect(notesStore.getState().attachProblem).toBeNull();
  });

  it('given no note open, when files are attached, then nothing is added', async () => {
    // Arrange
    const notesStore = createNotesStore({ notes: () => notes, sync: null });

    // Act
    const embeds = await notesStore.getState().attach([photo()], 'pick');

    // Assert
    expect(embeds).toEqual([]);
    expect(await vault.list()).toEqual([]);
  });

  it('given a file of the vault, when read for an embed, then its bytes are answered', async () => {
    // Arrange
    const notesStore = await opened();
    await vault.write('attachments/photo.png', new Uint8Array([1, 2, 3]));

    // Act
    const bytes = await notesStore.getState().readFile('attachments/photo.png');

    // Assert
    expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe('createNotesStore attachments folder (UC-23)', () => {
  it('given no folder chosen, when loaded, then attachments go to the default folder', async () => {
    // Act
    const notesStore = await opened();

    // Assert
    expect(notesStore.getState().attachmentsFolder).toBe('attachments');
  });

  it('given a folder chosen, when attached, then the file goes there and the choice is kept for this device', async () => {
    // Arrange
    const notesStore = await opened();

    // Act
    await notesStore.getState().chooseAttachmentsFolder('Files/Media');
    await notesStore.getState().attach([photo()], 'pick');

    // Assert
    expect(notesStore.getState().attachmentsFolder).toBe('Files/Media');
    expect(await notes.attachmentsFolder()).toBe('Files/Media');
    expect((await vault.list()).map((entry) => entry.path)).toContain('Files/Media/photo.png');
  });

  it('given a folder that cannot be one, when chosen, then it says why and the folder stays', async () => {
    // Arrange
    const notesStore = await opened();

    // Act
    await notesStore.getState().chooseAttachmentsFolder('a/../b');

    // Assert
    expect(notesStore.getState().attachmentsFolder).toBe('attachments');
    expect(notesStore.getState().attachmentsFolderProblem?.kind).toBe('folder');
  });
});

describe('createNotesStore opening files that are not notes (UC-23 AF-03)', () => {
  it('given a way to open files, when a link to a file that is not a note is followed, then the file opens with the system', async () => {
    // Arrange
    const openFile = vi.fn(() => Promise.resolve());
    const notesStore = await opened({ openFile });
    await vault.write('attachments/data.zip', new Uint8Array([1]));
    await notesStore.getState().refresh();

    // Act
    await notesStore.getState().follow({ path: 'data.zip', subpath: null });

    // Assert
    expect(openFile).toHaveBeenCalledWith('attachments/data.zip');
    expect(notesStore.getState().linkNotice).toBeNull();
    expect(notesStore.getState().open?.path).toBe('Trip.md');
  });

  it('given a file the system cannot open, when its link is followed, then it says so', async () => {
    // Arrange
    const openFile = vi.fn(() => Promise.reject(new Error('no app')));
    const notesStore = await opened({ openFile });
    await vault.write('data.zip', new Uint8Array([1]));
    await notesStore.getState().refresh();

    // Act
    await notesStore.getState().follow({ path: 'data.zip', subpath: null });

    // Assert
    expect(notesStore.getState().linkNotice).toEqual({ kind: 'cannot-open', path: 'data.zip' });
  });
});

describe('createNotesStore never starting programs (UC-23 AF-03)', () => {
  it('given a link to a program in the vault, when followed, then it is not opened and it says why', async () => {
    // Arrange
    const openFile = vi.fn(() => Promise.resolve());
    const notesStore = await opened({ openFile });
    await vault.write('setup.exe', new Uint8Array([1]));
    await notesStore.getState().refresh();

    // Act
    await notesStore.getState().follow({ path: 'setup.exe', subpath: null });

    // Assert
    expect(openFile).not.toHaveBeenCalled();
    expect(notesStore.getState().linkNotice).toEqual({ kind: 'program', path: 'setup.exe' });
  });
});
