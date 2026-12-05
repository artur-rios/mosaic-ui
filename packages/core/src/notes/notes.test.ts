import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { EntryNameInvalidError, FolderNameInvalidError } from './entry-names';
import { Notes, TemplateNotFoundError, TemplatesFolderNotSetError } from './notes';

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

describe('Notes.read and Notes.write', () => {
  it('given a note, when read, then answers its text', async () => {
    // Arrange
    const created = await notes.create({ name: 'Idea', folder: '' });
    await engine.save({ itemId: created.itemId, kind: 'note', name: created.path, body: encoder.encode('# Idea\n') });

    // Act
    const read = await notes.read('Idea.md');

    // Assert
    expect(read).toBe('# Idea\n');
  });

  it('given a note, when written, then its file holds the text and the change waits to upload', async () => {
    // Arrange
    const created = await notes.create({ name: 'Idea', folder: '' });

    // Act
    await notes.write('Idea.md', 'typed\n');

    // Assert
    expect(await text('Idea.md')).toBe('typed\n');
    expect(await items.get(created.itemId)).toMatchObject({ pending: true, name: 'Idea.md' });
    expect(await items.states()).toHaveLength(1);
  });

  it('given a file another app wrote, when written, then it becomes an item in place', async () => {
    // Arrange
    await file('From Obsidian.md', 'old');

    // Act
    await notes.write('From Obsidian.md', 'new');

    // Assert
    expect((await vault.list()).map((entry) => entry.path)).toEqual(['From Obsidian.md']);
    expect(await text('From Obsidian.md')).toBe('new');
    expect(await items.itemAt('From Obsidian.md')).not.toBeNull();
  });
});
