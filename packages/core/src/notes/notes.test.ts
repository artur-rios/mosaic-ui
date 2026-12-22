import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VaultLockedError } from '../pairing/errors';
import { FakeClock } from '../testing/fake-clock';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { encryptedItemSize } from '../sync/item-envelope';
import { ItemChangedError, SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { AttachmentTooLargeError, ATTACHMENTS_FOLDER_KEY } from './attachments';
import { EntryNameInvalidError, FolderNameInvalidError } from './entry-names';
import {
  AttachmentWriteFailedError,
  NoteWriteFailedError,
  Notes,
  TemplateNotFoundError,
  TemplatesFolderNotSetError,
  TOOLBAR_KEY,
  WRITING_MODE_KEY,
} from './notes';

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

async function file(path: string, text: string): Promise<void> {
  await vault.write(path, encoder.encode(text));
}

async function text(path: string): Promise<string> {
  return decoder.decode(await vault.read(path));
}

describe('Notes.tree', () => {
  it('given files in folders, when the tree is asked for, then answers folders first and names without case, notes without .md', async () => {
    // Arrange
    await file('zebra.md', '');
    await file('Apple.md', '');
    await file('Projects/App/Idea.md', '');
    await file('Projects/picture.png', '');
    await file('archive/Old.md', '');
    await file('.obsidian/app.json', '{}');

    // Act
    const tree = await notes.tree();

    // Assert
    expect(tree).toEqual({
      name: '',
      path: '',
      folders: [
        { name: 'archive', path: 'archive', folders: [], files: [{ name: 'Old', path: 'archive/Old.md', note: true }] },
        {
          name: 'Projects',
          path: 'Projects',
          folders: [
            {
              name: 'App',
              path: 'Projects/App',
              folders: [],
              files: [{ name: 'Idea', path: 'Projects/App/Idea.md', note: true }],
            },
          ],
          files: [{ name: 'picture.png', path: 'Projects/picture.png', note: false }],
        },
      ],
      files: [
        { name: 'Apple', path: 'Apple.md', note: true },
        { name: 'zebra', path: 'zebra.md', note: true },
      ],
    });
  });

  it('given an empty vault, when the tree is asked for, then answers the root alone', async () => {
    // Act
    const tree = await notes.tree();

    // Assert
    expect(tree).toEqual({ name: '', path: '', folders: [], files: [] });
  });
});

describe('Notes.create', () => {
  it('given a name and a folder, when a blank note is created, then an empty Markdown file is there, indexed and waiting to upload (main flow)', async () => {
    // Arrange
    await file('Projects/Other.md', 'x');

    // Act
    const created = await notes.create({ name: 'Idea', folder: 'Projects' });

    // Assert
    expect(created.path).toBe('Projects/Idea.md');
    expect(await text('Projects/Idea.md')).toBe('');
    expect(await items.itemAt('Projects/Idea.md')).toBe(created.itemId);
    expect(await items.get(created.itemId)).toMatchObject({
      kind: 'note',
      name: 'Projects/Idea.md',
      contentKeyId: PERSONAL,
      pending: true,
    });
  });

  it('given the root, when a note is created, then it is at the top of the vault', async () => {
    // Act
    const created = await notes.create({ name: 'Inbox.md', folder: '' });

    // Assert
    expect(created.path).toBe('Inbox.md');
    expect(await text('Inbox.md')).toBe('');
  });

  it('given a folder that does not exist yet, when a note is created in it, then the folder is made with it', async () => {
    // Act
    const created = await notes.create({ name: 'Plan', folder: 'Work/2027' });

    // Assert
    expect(created.path).toBe('Work/2027/Plan.md');
    expect((await notes.tree()).folders.map((folder) => folder.name)).toEqual(['Work']);
  });

  it('given a folder typed in another case, when a note is created in it, then it goes in the folder that exists', async () => {
    // Arrange
    await file('Projects/App/Other.md', 'x');

    // Act
    const created = await notes.create({ name: 'Idea', folder: 'projects/APP' });

    // Assert
    expect(created.path).toBe('Projects/App/Idea.md');
  });

  it('given a file where a folder of the path would go, when a note is created there, then the folder is refused as taken', async () => {
    // Arrange
    await file('Projects.md', 'x');
    await file('Plans', 'a file without an extension');

    // Act
    const act = notes.create({ name: 'Idea', folder: 'Plans' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid', problem: 'taken' });
    await expect(act).rejects.toBeInstanceOf(FolderNameInvalidError);
  });

  it.each([
    ['', 'empty'],
    ['a/b', 'forbidden-character'],
    ['NUL', 'reserved'],
    ['Idea.', 'trailing-space-or-period'],
    ['idea', 'taken'],
    ['Folder', 'taken'],
  ])(
    'given the name %j, when a note is created, then it is refused as %s and nothing is written (AF-01)',
    async (name, problem) => {
      // Arrange
      await file('Notes/Idea.md', 'mine');
      await file('Notes/Folder.md/inner.md', 'x');

      // Act
      const act = notes.create({ name: name === 'Folder' ? 'Folder.md' : name, folder: 'Notes' });

      // Assert
      await expect(act).rejects.toBeInstanceOf(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ problem });
      expect((await vault.list()).map((entry) => entry.path)).toEqual(['Notes/Folder.md/inner.md', 'Notes/Idea.md']);
      expect(await items.states()).toEqual([]);
    },
  );

  it('given a folder name the vault cannot hold, when a note is created, then the folder is refused', async () => {
    // Act
    const act = notes.create({ name: 'Idea', folder: 'Pro*jects' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid', problem: 'forbidden-character' });
  });

  it('given a templates folder and a template, when a note is created from it, then the note holds a copy of its content (FR-NO-02)', async () => {
    // Arrange
    await file('Templates/Meeting.md', '# Meeting\n\n## Attendees\n');
    await notes.setTemplatesFolder('Templates');

    // Act
    const created = await notes.create({ name: 'Standup', folder: 'Work', template: 'Meeting' });

    // Assert
    expect(await text('Work/Standup.md')).toBe('# Meeting\n\n## Attendees\n');
    expect(await text('Templates/Meeting.md')).toBe('# Meeting\n\n## Attendees\n');
    expect(decoder.decode((await items.get(created.itemId))?.body)).toBe('# Meeting\n\n## Attendees\n');
  });

  it('given no templates folder, when a note is created from a template, then it is refused as not set (AF-02)', async () => {
    // Act
    const act = notes.create({ name: 'Standup', folder: '', template: 'Meeting' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(TemplatesFolderNotSetError);
    expect(await vault.list()).toEqual([]);
  });

  it('given a templates folder without that template, when a note is created from it, then it is refused as not found', async () => {
    // Arrange
    await file('Templates/Meeting.md', 'x');
    await notes.setTemplatesFolder('Templates');

    // Act
    const act = notes.create({ name: 'Standup', folder: '', template: 'Weekly' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(TemplateNotFoundError);
  });

  it('given a locked vault, when a note is created, then it fails as locked and nothing is written', async () => {
    // Arrange
    const locked = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: new SyncEngine({
        remote: () => new MemoryRemote(),
        items: () => Promise.resolve(items),
        keys: () => Promise.resolve(null),
        device: () => Promise.resolve(null),
      }),
      settings: () => Promise.resolve(store),
    });

    // Act
    const act = locked.create({ name: 'Idea', folder: '' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-locked' });
    expect(await vault.list()).toEqual([]);
  });
});

describe('Notes templates (FR-NO-03)', () => {
  it('given no templates folder, when the templates are asked for, then answers no folder and none', async () => {
    // Act
    const templates = await notes.templates();

    // Assert
    expect(templates).toEqual({ folder: null, templates: [] });
  });

  it('given a templates folder, when the templates are asked for, then answers its notes at any depth, by name', async () => {
    // Arrange
    await file('Templates/Meeting.md', 'x');
    await file('Templates/Work/Standup.md', 'x');
    await file('Templates/logo.png', 'x');
    await file('Other/Note.md', 'x');
    await notes.setTemplatesFolder('/Templates/');

    // Act
    const templates = await notes.templates();

    // Assert
    expect(templates).toEqual({
      folder: 'Templates',
      templates: [
        { name: 'Meeting', path: 'Templates/Meeting.md' },
        { name: 'Work/Standup', path: 'Templates/Work/Standup.md' },
      ],
    });
  });

  it('given a templates folder, when it is cleared, then none is set', async () => {
    // Arrange
    await notes.setTemplatesFolder('Templates');

    // Act
    await notes.setTemplatesFolder(null);

    // Assert
    expect(await notes.templatesFolder()).toBeNull();
  });

  it('given the root or a folder name the vault cannot hold, when chosen as the templates folder, then it is refused', async () => {
    // Act
    const root = notes.setTemplatesFolder('/');
    const invalid = notes.setTemplatesFolder('Tem:plates');

    // Assert
    await expect(root).rejects.toMatchObject({ code: 'folder-name-invalid', problem: 'empty' });
    await expect(invalid).rejects.toMatchObject({ code: 'folder-name-invalid', problem: 'forbidden-character' });
  });
});

describe('Notes.read', () => {
  it('given a note, when read, then answers its text', async () => {
    // Arrange
    const created = await notes.create({ name: 'Idea', folder: '' });
    await engine.save({ itemId: created.itemId, kind: 'note', name: created.path, body: encoder.encode('# Idea\n') });

    // Act
    const read = await notes.read('Idea.md');

    // Assert
    expect(read).toBe('# Idea\n');
  });
});

const BOM = [0xef, 0xbb, 0xbf];

async function bytes(path: string): Promise<number[]> {
  return [...(await vault.read(path))];
}

describe('Notes.open and Notes.save (UC-19)', () => {
  it('given a note, when opened, then answers its item and its document, the text with LF breaks', async () => {
    // Arrange
    const created = await notes.create({ name: 'Idea', folder: 'Projects' });
    await file('Projects/Idea.md', '# Idea\r\n\r\nText.\r\n');

    // Act
    const opened = await notes.open('Projects/Idea.md');

    // Assert
    expect(opened.path).toBe('Projects/Idea.md');
    expect(opened.itemId).toBe(created.itemId);
    expect(opened.document.text).toBe('# Idea\n\nText.\n');
  });

  it('given a file another app wrote, when opened, then it has no item yet', async () => {
    // Arrange
    await file('From Obsidian.md', 'old');

    // Act
    const opened = await notes.open('From Obsidian.md');

    // Assert
    expect(opened.itemId).toBeNull();
  });

  it('given a word typed in a note with a BOM and CRLF breaks, when saved, then only that word changes in the file and it waits to upload (FR-NO-08)', async () => {
    // Arrange
    const created = await notes.create({ name: 'Idea', folder: '' });
    await vault.write('Idea.md', Uint8Array.from([...BOM, ...encoder.encode('# Idea\r\n\r\nText.')]));
    const { document } = await notes.open('Idea.md');

    // Act
    const saved = await notes.save({
      path: 'Idea.md',
      base: document,
      next: document.withText('# Idea\n\nMore text.'),
    });

    // Assert
    expect(saved.outcome).toBe('saved');
    expect(await bytes('Idea.md')).toEqual([...BOM, ...encoder.encode('# Idea\r\n\r\nMore text.')]);
    expect(saved.document.bytes).toEqual(await vault.read('Idea.md'));
    expect(await items.get(created.itemId)).toMatchObject({ pending: true, name: 'Idea.md' });
  });

  it('given no change, when saved, then nothing is written', async () => {
    // Arrange
    await notes.create({ name: 'Idea', folder: '' });
    const { document } = await notes.open('Idea.md');
    const save = vi.spyOn(engine, 'save');

    // Act
    const saved = await notes.save({ path: 'Idea.md', base: document, next: document.withText('') });

    // Assert
    expect(saved).toMatchObject({ outcome: 'unchanged', document });
    expect(save).not.toHaveBeenCalled();
  });

  it('given a file another app wrote, when saved, then it becomes an item in place', async () => {
    // Arrange
    await file('From Obsidian.md', 'old');
    const { document } = await notes.open('From Obsidian.md');

    // Act
    await notes.save({ path: 'From Obsidian.md', base: document, next: document.withText('new') });

    // Assert
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['From Obsidian.md']);
    expect(await text('From Obsidian.md')).toBe('new');
    expect(await items.itemAt('From Obsidian.md')).not.toBeNull();
  });

  it('given the file changed on disk and nothing typed, when saved, then the new version is taken without writing (AF-01)', async () => {
    // Arrange
    await notes.create({ name: 'Idea', folder: '' });
    const { document } = await notes.open('Idea.md');
    await file('Idea.md', 'from another device\n');
    const save = vi.spyOn(engine, 'save');

    // Act
    const saved = await notes.save({ path: 'Idea.md', base: document, next: document });

    // Assert
    expect(saved.outcome).toBe('reloaded');
    expect(saved.document.text).toBe('from another device\n');
    expect(save).not.toHaveBeenCalled();
  });

  it('given the file changed on disk in other lines than those typed, when saved, then both changes are merged into the file (AF-01)', async () => {
    // Arrange
    const created = await notes.create({ name: 'List', folder: '' });
    await engine.save({
      itemId: created.itemId,
      kind: 'note',
      name: 'List.md',
      body: encoder.encode('a\r\nb\r\nc\r\n'),
    });
    const { document } = await notes.open('List.md');
    await engine.save({
      itemId: created.itemId,
      kind: 'note',
      name: 'List.md',
      body: encoder.encode('a\r\nb\r\nC\r\n'),
    });

    // Act
    const saved = await notes.save({ path: 'List.md', base: document, next: document.withText('A\nb\nc\n') });

    // Assert
    expect(saved.outcome).toBe('merged');
    expect(saved.document.text).toBe('A\nb\nC\n');
    expect(await text('List.md')).toBe('A\r\nb\r\nC\r\n');
  });

  it('given the file changed on disk in the lines typed, when saved, then the note keeps what was typed and the other version becomes a conflict copy beside it (AF-01, FR-SY-05)', async () => {
    // Arrange
    const created = await notes.create({ name: 'List', folder: 'Shopping' });
    await engine.save({
      itemId: created.itemId,
      kind: 'note',
      name: 'Shopping/List.md',
      body: encoder.encode('milk\n'),
    });
    const { document } = await notes.open('Shopping/List.md');
    await file('Shopping/List.md', 'bread\n');

    // Act
    const saved = await notes.save({
      path: 'Shopping/List.md',
      base: document,
      next: document.withText('eggs\n'),
      by: 'Phone',
    });

    // Assert
    expect(saved).toMatchObject({
      outcome: 'conflict-copy',
      conflictCopy: 'Shopping/List (conflict copy from Phone, 2026-12-05).md',
    });
    expect(saved.document.text).toBe('eggs\n');
    expect(await text('Shopping/List.md')).toBe('eggs\n');
    expect(await text('Shopping/List (conflict copy from Phone, 2026-12-05).md')).toBe('bread\n');
    const copy = await items.itemAt('Shopping/List (conflict copy from Phone, 2026-12-05).md');
    expect(copy).not.toBeNull();
    expect(await items.get(copy ?? '')).toMatchObject({ kind: 'note', pending: true });
  });

  it('given the file changed on disk in the lines typed, when saved, then the copy is made through the one conflict-copy path every merge uses (UC-16)', async () => {
    // Arrange
    await notes.create({ name: 'List', folder: 'Shopping' });
    await file('Shopping/List.md', 'milk\n');
    await file('Shopping/notes from another app.txt', 'x');
    const { document } = await notes.open('Shopping/List.md');
    await file('Shopping/List.md', 'bread\n');
    const saveConflictCopy = vi.spyOn(engine, 'saveConflictCopy');

    // Act
    await notes.save({ path: 'Shopping/List.md', base: document, next: document.withText('eggs\n'), by: 'Phone' });

    // Assert
    expect(saveConflictCopy).toHaveBeenCalledWith({
      of: 'Shopping/List.md',
      kind: 'note',
      body: encoder.encode('bread\n'),
      by: 'Phone',
      contentKeyId: PERSONAL,
      taken: ['List.md', 'notes from another app.txt'],
    });
  });

  it('given a conflict copy of that name already and a device name the vault cannot hold, when another is made, then it takes a free, valid name', async () => {
    // Arrange
    await notes.create({ name: 'List', folder: '' });
    await file('List (conflict copy from A-B, 2026-12-05).md', 'first copy\n');
    await file('List.md', 'milk\n');
    const { document } = await notes.open('List.md');
    await file('List.md', 'bread\n');

    // Act
    const saved = await notes.save({ path: 'List.md', base: document, next: document.withText('eggs\n'), by: 'A/B' });

    // Assert
    expect(saved.conflictCopy).toBe('List (conflict copy from A-B, 2026-12-05) 2.md');
    expect(await text('List (conflict copy from A-B, 2026-12-05) 2.md')).toBe('bread\n');
  });

  it('given a change arriving while the note is saved, when the save is refused as changed, then it reads the file again and merges', async () => {
    // Arrange
    const created = await notes.create({ name: 'List', folder: '' });
    await engine.save({ itemId: created.itemId, kind: 'note', name: 'List.md', body: encoder.encode('a\nb\nc\n') });
    const { document } = await notes.open('List.md');
    const save = engine.save.bind(engine);
    vi.spyOn(engine, 'save').mockImplementationOnce(async () => {
      await save({ itemId: created.itemId, kind: 'note', name: 'List.md', body: encoder.encode('a\nb\nC\n') });
      throw new ItemChangedError();
    });

    // Act
    const saved = await notes.save({ path: 'List.md', base: document, next: document.withText('A\nb\nc\n') });

    // Assert
    expect(saved.outcome).toBe('merged');
    expect(await text('List.md')).toBe('A\nb\nC\n');
  });

  it('given a locked vault, when saved, then it fails as locked', async () => {
    // Arrange
    await file('Idea.md', 'old');
    const { document } = await notes.open('Idea.md');
    const locked = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: {
        save: () => Promise.reject(new VaultLockedError()),
        rename: engine.rename.bind(engine),
        item: engine.item.bind(engine),
        setTrashed: engine.setTrashed.bind(engine),
        saveConflictCopy: engine.saveConflictCopy.bind(engine),
        deletePermanently: engine.deletePermanently.bind(engine),
      },
      settings: () => Promise.resolve(store),
    });

    // Act
    const saving = locked.save({ path: 'Idea.md', base: document, next: document.withText('new') });

    // Assert
    await expect(saving).rejects.toBeInstanceOf(VaultLockedError);
  });

  it.each([
    [Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }), 'permission'],
    [Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }), 'disk-full'],
    [new DOMException('The quota has been exceeded.', 'QuotaExceededError'), 'quota'],
    [new DOMException('A requested file or directory could not be found.', 'NotFoundError'), 'folder-missing'],
    [new Error('No such file or directory (os error 2)'), 'folder-missing'],
    [new Error('failed to write: Permission denied (os error 13)'), 'permission'],
    [new Error('No space left on device (os error 28)'), 'disk-full'],
    [new Error('database or disk is full'), 'disk-full'],
    [new Error('wrapped', { cause: Object.assign(new Error('x'), { code: 'EROFS' }) }), 'permission'],
    ['something else', 'unknown'],
  ])(
    'given the write fails with %s, when saved, then it fails saying why without the note (AF-02)',
    async (error, problem) => {
      // Arrange
      await notes.create({ name: 'Secret plan', folder: '' });
      const { document } = await notes.open('Secret plan.md');
      vi.spyOn(engine, 'save').mockRejectedValueOnce(error);

      // Act
      const saving = notes.save({ path: 'Secret plan.md', base: document, next: document.withText('the secret') });

      // Assert
      await expect(saving).rejects.toBeInstanceOf(NoteWriteFailedError);
      await expect(saving).rejects.toMatchObject({ code: 'note-write-failed', problem });
      await expect(saving).rejects.not.toHaveProperty('message', expect.stringMatching(/Secret|secret/u));
    },
  );
});

describe('Notes attachments (UC-23)', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);

  it('given a file picked for a note, when added, then it is copied into the attachments folder under its name, an attachment waiting to upload, and embedded by name (main flow)', async () => {
    // Arrange
    await file('Trip.md', '# Trip\n');

    // Act
    const added = await notes.addAttachment({ name: 'photo.png', content: PNG, note: 'Trip.md' });

    // Assert
    expect(added).toMatchObject({ path: 'attachments/photo.png', embed: '![[photo.png]]' });
    expect(await vault.read('attachments/photo.png')).toEqual(PNG);
    const item = await items.get(added.itemId);
    expect(item).toMatchObject({ kind: 'attachment', name: 'attachments/photo.png', pending: true });
    expect(item?.body).toEqual(PNG);
  });

  it('given a file of that name in the attachments folder in another case, when added, then it takes the next free numbered name', async () => {
    // Arrange
    await notes.addAttachment({ name: 'Photo.PNG', content: PNG, note: 'Trip.md' });

    // Act
    const added = await notes.addAttachment({ name: 'photo.png', content: new Uint8Array([1]), note: 'Trip.md' });

    // Assert
    expect(added).toMatchObject({ path: 'attachments/photo 1.png', embed: '![[photo 1.png]]' });
    expect(await vault.read('attachments/Photo.PNG')).toEqual(PNG);
  });

  it('given a file of that name elsewhere in the vault, when added, then the embed is its full path, the shortest that finds it', async () => {
    // Arrange
    await file('Trips/Trip.md', '');
    await file('Trips/photo.png', 'another');

    // Act
    const added = await notes.addAttachment({ name: 'photo.png', content: PNG, note: 'Trips/Trip.md' });

    // Assert
    expect(added.embed).toBe('![[attachments/photo.png]]');
  });

  it('given no attachments folder chosen, when asked, then it is "attachments" at the top of the vault', async () => {
    // Act
    const folder = await notes.attachmentsFolder();

    // Assert
    expect(folder).toBe('attachments');
  });

  it('given an attachments folder chosen, when a file is added, then it goes there, spelled as the vault spells it, and the setting stays on this device', async () => {
    // Arrange
    await file('media/old.png', 'x');
    await notes.setAttachmentsFolder('/Media/Images/');

    // Act
    const added = await notes.addAttachment({ name: 'photo.png', content: PNG, note: 'Trip.md' });

    // Assert
    expect(await notes.attachmentsFolder()).toBe('Media/Images');
    expect(added.path).toBe('media/Images/photo.png');
    const rows = await store.db.select().from(appSetting);
    expect(rows).toContainEqual({ key: ATTACHMENTS_FOLDER_KEY, value: 'Media/Images' });
  });

  it('given the top of the vault chosen as the attachments folder, when a file is added, then it goes at the top', async () => {
    // Arrange
    await notes.setAttachmentsFolder('/');

    // Act
    const added = await notes.addAttachment({ name: 'photo.png', content: PNG, note: 'Trip.md' });

    // Assert
    expect(await notes.attachmentsFolder()).toBe('');
    expect(added.path).toBe('photo.png');
  });

  it('given an attachments folder chosen, when cleared, then it is "attachments" again; a name the vault cannot hold is refused', async () => {
    // Arrange
    await notes.setAttachmentsFolder('Media');

    // Act
    await notes.setAttachmentsFolder(null);
    const invalid = notes.setAttachmentsFolder('Me:dia');

    // Assert
    expect(await notes.attachmentsFolder()).toBe('attachments');
    await expect(invalid).rejects.toBeInstanceOf(FolderNameInvalidError);
  });

  it('given an item limit the remote said and a file larger than it once encrypted, when added, then it is refused before copying, saying the limit (AF-01)', async () => {
    // Arrange
    const limited = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: {
        save: engine.save.bind(engine),
        rename: engine.rename.bind(engine),
        item: engine.item.bind(engine),
        setTrashed: engine.setTrashed.bind(engine),
        saveConflictCopy: engine.saveConflictCopy.bind(engine),
        deletePermanently: engine.deletePermanently.bind(engine),
        knownItemLimit: () => 100,
      },
      settings: () => Promise.resolve(store),
    });

    // Act
    const adding = limited.addAttachment({ name: 'video.mp4', content: new Uint8Array(100), note: 'Trip.md' });

    // Assert
    await expect(adding).rejects.toBeInstanceOf(AttachmentTooLargeError);
    await expect(adding).rejects.toMatchObject({ limitBytes: 100 });
    expect(await vault.list()).toEqual([]);
    expect(await items.all()).toEqual([]);
  });

  it('given an item limit the remote said and a file within it, when added, then it is added', async () => {
    // Arrange
    const limited = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: {
        save: engine.save.bind(engine),
        rename: engine.rename.bind(engine),
        item: engine.item.bind(engine),
        setTrashed: engine.setTrashed.bind(engine),
        saveConflictCopy: engine.saveConflictCopy.bind(engine),
        deletePermanently: engine.deletePermanently.bind(engine),
        knownItemLimit: () => 1000,
      },
      settings: () => Promise.resolve(store),
    });

    // Act
    const added = await limited.addAttachment({ name: 'photo.png', content: PNG, note: 'Trip.md' });

    // Assert
    expect(added.path).toBe('attachments/photo.png');
  });

  /** Notes whose account details say `account` as the item limit, and whose sync learned `remote` from a refusal. */
  function withLimits(account: () => Promise<number | null>, remote: number | null = null): Notes {
    return new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: {
        save: engine.save.bind(engine),
        rename: engine.rename.bind(engine),
        item: engine.item.bind(engine),
        setTrashed: engine.setTrashed.bind(engine),
        saveConflictCopy: engine.saveConflictCopy.bind(engine),
        deletePermanently: engine.deletePermanently.bind(engine),
        knownItemLimit: () => remote,
      },
      settings: () => Promise.resolve(store),
      itemLimit: account,
    });
  }

  it("given the account's item limit and a file larger than it once encrypted, when added, then it is refused before copying, saying the limit (AF-01)", async () => {
    // Arrange
    const limited = withLimits(() => Promise.resolve(100));

    // Act
    const adding = limited.addAttachment({ name: 'video.mp4', content: new Uint8Array(60), note: 'Trip.md' });

    // Assert
    await expect(adding).rejects.toBeInstanceOf(AttachmentTooLargeError);
    await expect(adding).rejects.toMatchObject({ limitBytes: 100 });
    expect(await vault.list()).toEqual([]);
    expect(await items.all()).toEqual([]);
  });

  it("given the account's item limit, when a file exactly at it once encrypted is added, then it is added, and one byte more is refused", async () => {
    // Arrange
    const envelope = encryptedItemSize({ kind: 'attachment', name: 'attachments/clip.mp4', body: new Uint8Array(0) });
    const limited = withLimits(() => Promise.resolve(envelope + 64));

    // Act
    const fits = await limited.addAttachment({ name: 'clip.mp4', content: new Uint8Array(64), note: 'Trip.md' });
    const over = limited.addAttachment({ name: 'clap.mp4', content: new Uint8Array(65), note: 'Trip.md' });

    // Assert
    expect(fits.path).toBe('attachments/clip.mp4');
    await expect(over).rejects.toBeInstanceOf(AttachmentTooLargeError);
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['attachments/clip.mp4']);
  });

  it.each([
    ['the account says the smaller', 100, 1000],
    ['a refusal of the remote said the smaller since', 1000, 100],
  ])(
    'given both an account item limit and one the remote said, when %s, then the smaller applies',
    async (_, account, remote) => {
      // Arrange
      const limited = withLimits(() => Promise.resolve(account), remote);

      // Act
      const adding = limited.addAttachment({ name: 'video.mp4', content: new Uint8Array(200), note: 'Trip.md' });

      // Assert
      await expect(adding).rejects.toMatchObject({ limitBytes: 100 });
    },
  );

  it.each([
    ['not known (offline, or an older server)', () => Promise.resolve(null)],
    ['unreadable', () => Promise.reject(new Error('unreadable'))],
  ])(
    "given the account's item limit %s, when a file is added, then the limit a refusal of the remote said applies",
    async (_, account) => {
      // Arrange
      const limited = withLimits(account, 100);

      // Act
      const adding = limited.addAttachment({ name: 'video.mp4', content: new Uint8Array(200), note: 'Trip.md' });

      // Assert
      await expect(adding).rejects.toMatchObject({ limitBytes: 100 });
    },
  );

  it('given no item limit known at all, when a large file is added, then it is copied, for the remote to judge (UC-15 AF-05)', async () => {
    // Arrange
    const limited = withLimits(() => Promise.resolve(null));

    // Act
    const added = await limited.addAttachment({ name: 'video.mp4', content: new Uint8Array(4096), note: 'Trip.md' });

    // Assert
    expect(added.path).toBe('attachments/video.mp4');
  });

  it('given a locked vault, when a file is added, then it fails as locked and nothing is written', async () => {
    // Arrange
    const locked = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: new SyncEngine({
        remote: () => new MemoryRemote(),
        items: () => Promise.resolve(items),
        keys: () => Promise.resolve(null),
        device: () => Promise.resolve(null),
      }),
      settings: () => Promise.resolve(store),
    });

    // Act
    const adding = locked.addAttachment({ name: 'photo.png', content: PNG, note: 'Trip.md' });

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'vault-locked' });
    expect(await vault.list()).toEqual([]);
  });

  it('given the copy fails to be written, when a file is added, then it fails saying why without naming it', async () => {
    // Arrange
    vi.spyOn(engine, 'save').mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));

    // Act
    const adding = notes.addAttachment({ name: 'Secret.png', content: PNG, note: 'Trip.md' });

    // Assert
    await expect(adding).rejects.toBeInstanceOf(AttachmentWriteFailedError);
    await expect(adding).rejects.toMatchObject({ code: 'attachment-write-failed', problem: 'disk-full' });
    await expect(adding).rejects.not.toHaveProperty('message', expect.stringMatching(/Secret/u));
  });

  it('given an attachment, when its file is read, then answers its bytes as they are', async () => {
    // Arrange
    const added = await notes.addAttachment({ name: 'photo.png', content: PNG, note: 'Trip.md' });

    // Act
    const bytes = await notes.readFile(added.path);

    // Assert
    expect(bytes).toEqual(PNG);
  });
});

describe('Notes writing settings (FR-NO-07)', () => {
  it('given nothing chosen, when the writing settings are read, then live preview with the toolbar', async () => {
    // Act
    const settings = await notes.writingSettings();

    // Assert
    expect(settings).toEqual({ mode: 'live-preview', toolbar: true });
  });

  it('given edit mode and no toolbar chosen, when read again, then they are kept on the device and nothing syncs', async () => {
    // Act
    await notes.setWritingSettings({ mode: 'edit', toolbar: false });
    const settings = await notes.writingSettings();
    await notes.setWritingSettings({ toolbar: true });

    // Assert
    expect(settings).toEqual({ mode: 'edit', toolbar: false });
    expect(await notes.writingSettings()).toEqual({ mode: 'edit', toolbar: true });
    expect(await items.states()).toEqual([]);
  });

  it('given a stored value it does not know, when read, then the default is used', async () => {
    // Arrange
    await store.db.insert(appSetting).values([
      { key: WRITING_MODE_KEY, value: 'typewriter' },
      { key: TOOLBAR_KEY, value: 'maybe' },
    ]);

    // Act
    const settings = await notes.writingSettings();

    // Assert
    expect(settings).toEqual({ mode: 'live-preview', toolbar: true });
  });
});
