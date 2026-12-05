import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { ItemChangedError, SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { FakeClock } from '../testing/fake-clock';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import type { VaultStore } from '../storage/vault-store';
import { randomKey } from '../vault/vault-crypto';
import { EntryNameInvalidError, FolderNameInvalidError } from './entry-names';
import { NoteIndex, watchedVault } from './note-index';
import { Notes } from './notes';
import { EntryNotFoundError, FolderIntoItselfError, ORGANIZE_JOURNAL_KEY } from './organize';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();

let store: RecordStore;
let close: () => void;
let clock: FakeClock;
/** The vault folder as another app sees it: its changes are reported to no one. */
let raw: MemoryVaultStore;
/** The vault folder as the app writes through it, which tells the link index. */
let vault: VaultStore;
let links: NoteIndex;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

function notesOver(): Notes {
  return new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    index: () => Promise.resolve(links),
  });
}

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));
  raw = new MemoryVaultStore(clock);
  links = new NoteIndex({ vault: raw, store });
  vault = watchedVault(raw, (paths) => {
    links.changed(paths);
  });
  items = new RecordStoreSyncItems(store, { vault });
  const key = await randomKey();
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, key]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = notesOver();
});

afterEach(() => {
  close();
});

/** A note that is an item, as the app creates it. */
async function note(path: string, text: string): Promise<string> {
  return (await engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

async function text(path: string): Promise<string> {
  return decoder.decode(await vault.read(path));
}

async function paths(): Promise<string[]> {
  return (await vault.list()).map((entry) => entry.path);
}

async function journal(): Promise<string | undefined> {
  const rows = await store.db.select().from(appSetting);
  return rows.find((row) => row.key === ORGANIZE_JOURNAL_KEY)?.value;
}

describe('Notes.createFolder (UC-20)', () => {
  it('given a parent and a name, when a folder is created, then it is in the tree, empty, and waits to upload as an item', async () => {
    // Arrange
    await note('Projects/Idea.md', '');

    // Act
    const created = await notes.createFolder('projects/Later');

    // Assert
    expect(created.path).toBe('Projects/Later');
    expect(await items.folders()).toEqual([{ itemId: created.itemId, path: 'Projects/Later' }]);
    expect((await items.get(created.itemId))?.pending).toBe(true);
    const tree = await notes.tree();
    expect(tree.folders[0]?.folders).toEqual([{ name: 'Later', path: 'Projects/Later', folders: [], files: [] }]);
    await expect(vault.write('Projects/Later', encoder.encode('x'))).rejects.toThrow();
  });

  it.each([
    ['a note of that name', 'Projects/Idea.md', 'Projects/Idea.md'],
    ['a folder of that name in another case', 'Projects/later/x.md', 'Projects/Later'],
  ])(
    'given %s in the parent, when a folder is created, then it is refused as taken (AF-01)',
    async (_case, existing, wanted) => {
      // Arrange
      await note(existing, '');

      // Act
      const act = notes.createFolder(wanted);

      // Assert
      await expect(act).rejects.toThrow(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ problem: 'taken' });
    },
  );

  it('given a name the vault cannot hold, when a folder is created, then it says why (AF-01)', async () => {
    // Act
    const name = notes.createFolder('Projects/What?');
    const parent = notes.createFolder('CON/Inside');
    const empty = notes.createFolder('/');

    // Assert
    await expect(name).rejects.toMatchObject({ problem: 'forbidden-character' });
    await expect(name).rejects.toThrow(EntryNameInvalidError);
    await expect(parent).rejects.toThrow(FolderNameInvalidError);
    await expect(empty).rejects.toMatchObject({ problem: 'empty' });
  });
});

describe('Notes.rename (UC-20)', () => {
  it('given a note linked from others, when renamed, then it is the same item at the new path and only the links change in them', async () => {
    // Arrange
    const idea = await note('Projects/Idea.md', '# Idea\n');
    const bom = '﻿';
    await note('Daily.md', `${bom}See [[Idea]] and [[Idea#Next|next]].\r\n\`[[Idea]]\` stays\r\n![[Idea]]\r\n`);
    await note('Other.md', 'Nothing here.\n');
    const before = await vault.stat('Other.md');

    // Act
    const result = await notes.rename('Projects/Idea.md', 'Plan');

    // Assert
    expect(result).toMatchObject({ kind: 'note', from: 'Projects/Idea.md', to: 'Projects/Plan.md', links: 3 });
    expect(result.updated).toEqual(['Daily.md']);
    expect(await items.itemAt('Projects/Plan.md')).toBe(idea);
    expect((await items.get(idea))?.pending).toBe(true);
    expect(await text('Projects/Plan.md')).toBe('# Idea\n');
    expect(await paths()).toEqual(['Daily.md', 'Other.md', 'Projects/Plan.md']);
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await vault.read('Daily.md'))).toBe(
      `${bom}See [[Plan]] and [[Plan#Next|next]].\r\n\`[[Idea]]\` stays\r\n![[Plan]]\r\n`,
    );
    expect(await vault.stat('Other.md')).toEqual(before);
    expect(await journal()).toBeUndefined();
  });

  it('given a note, when renamed with .md, in another case only, or to its own name, then each works', async () => {
    // Arrange
    const idea = await note('Idea.md', '');

    // Act
    await notes.rename('Idea.md', 'Plan.md');
    await notes.rename('Plan.md', 'plan');
    const same = await notes.rename('plan.md', 'plan');

    // Assert
    expect(await paths()).toEqual(['plan.md']);
    expect(await items.itemAt('plan.md')).toBe(idea);
    expect(same).toMatchObject({ from: 'plan.md', to: 'plan.md', moved: [], links: 0 });
  });

  it.each([
    ['taken by a note in another case', 'other', 'taken'],
    ['empty', ' ', 'empty'],
    ['reserved', 'nul', 'reserved'],
    ['ending with a period', 'Plan.', 'trailing-space-or-period'],
  ])(
    'given a name %s, when a note is renamed to it, then it is refused and nothing moves (AF-01)',
    async (_case, name, problem) => {
      // Arrange
      await note('Idea.md', '');
      await note('Other.md', '');
      await note('sub/x.md', '');

      // Act
      const act = notes.rename('Idea.md', name.trim() === '' ? '' : name);

      // Assert
      await expect(act).rejects.toThrow(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ problem });
      expect(await paths()).toEqual(['Idea.md', 'Other.md', 'sub/x.md']);
    },
  );

  it('given nothing at a path, when renamed, then it is refused as not found', async () => {
    // Act
    const act = notes.rename('Missing.md', 'x');

    // Assert
    await expect(act).rejects.toThrow(EntryNotFoundError);
  });

  it('given a folder with notes, a subfolder, an attachment and links into it, when renamed, then everything under it moves and every link follows', async () => {
    // Arrange
    const one = await note('Projects/One.md', 'Two: [[Projects/Sub/Two]] ![pic](../Projects/img/pic.png)\n');
    const two = await note('Projects/Sub/Two.md', 'two\n');
    await vault.write('Projects/img/pic.png', new Uint8Array([1, 2, 3]));
    const empty = await notes.createFolder('Projects/Empty');
    await note('Index.md', '[[Projects/One|one]] [two](Projects/Sub/Two.md) ![[pic.png]]\n');

    // Act
    const result = await notes.rename('Projects', 'Work');

    // Assert
    expect(result).toMatchObject({ kind: 'folder', from: 'Projects', to: 'Work' });
    expect(await paths()).toEqual(['Index.md', 'Work/One.md', 'Work/Sub/Two.md', 'Work/img/pic.png']);
    expect(await items.itemAt('Work/One.md')).toBe(one);
    expect(await items.itemAt('Work/Sub/Two.md')).toBe(two);
    expect(await items.folders()).toEqual([{ itemId: empty.itemId, path: 'Work/Empty' }]);
    expect(await text('Index.md')).toBe('[[Work/One|one]] [two](Work/Sub/Two.md) ![[pic.png]]\n');
    expect(await text('Work/One.md')).toBe('Two: [[Work/Sub/Two]] ![pic](img/pic.png)\n');
    await vault.write('Projects', encoder.encode('the old folder is gone'));
  });

  it('given an attachment, when renamed, then its name is taken as typed and embeds follow', async () => {
    // Arrange
    await vault.write('img/pic.png', new Uint8Array([1]));
    await note('Note.md', '![[pic.png|200]]\n');

    // Act
    const result = await notes.rename('img/pic.png', 'sunset.png');

    // Assert
    expect(result).toMatchObject({ kind: 'file', to: 'img/sunset.png', links: 1 });
    expect(await text('Note.md')).toBe('![[sunset.png|200]]\n');
  });
});

describe('Notes.move (UC-20)', () => {
  it('given a note linked by name and by path, when moved into a folder, then name links stay and path links follow', async () => {
    // Arrange
    const idea = await note('Inbox/Idea.md', '');
    await note('Inbox/Keep.md', '');
    await note('Daily.md', '[[Idea]] [[Inbox/Idea]] [i](Inbox/Idea.md)\n');
    await notes.createFolder('Archive');

    // Act
    const result = await notes.move('Inbox/Idea.md', 'archive');

    // Assert
    expect(result).toMatchObject({ kind: 'note', from: 'Inbox/Idea.md', to: 'Archive/Idea.md', links: 2 });
    expect(await items.itemAt('Archive/Idea.md')).toBe(idea);
    expect(await text('Daily.md')).toBe('[[Idea]] [[Archive/Idea]] [i](Archive/Idea.md)\n');
  });

  it('given the last note of a folder, when moved out, then the folder stays, as a folder of its own', async () => {
    // Arrange
    await note('Inbox/Idea.md', '');

    // Act
    await notes.move('Inbox/Idea.md', '');

    // Assert
    expect((await items.folders()).map((folder) => folder.path)).toEqual(['Inbox']);
    expect((await notes.tree()).folders.map((folder) => folder.path)).toEqual(['Inbox']);
  });

  it('given a note moved to a deeper folder, when it links relatively, then its links still lead to the same notes', async () => {
    // Arrange
    await note('A/Note.md', '[o](../B/Other.md) [[./Sub/Child]]\n');
    await note('A/Sub/Child.md', '');
    await note('B/Other.md', '');

    // Act
    await notes.move('A/Note.md', 'C/D');

    // Assert
    expect(await text('C/D/Note.md')).toBe('[o](../../B/Other.md) [[../../A/Sub/Child]]\n');
  });

  it.each([
    ['itself', 'Projects'],
    ['a folder inside it', 'projects/Sub'],
    ['a folder inside one inside it', 'Projects/Sub/Deep'],
  ])('given a folder, when moved into %s, then it is refused and nothing moves (AF-02)', async (_case, target) => {
    // Arrange
    await note('Projects/Sub/x.md', '');

    // Act
    const act = notes.move('Projects', target);

    // Assert
    await expect(act).rejects.toThrow(FolderIntoItselfError);
    expect(await paths()).toEqual(['Projects/Sub/x.md']);
  });

  it('given a note of the same name in the target folder, when moved there, then it is refused as taken (AF-01)', async () => {
    // Arrange
    await note('Idea.md', 'top');
    await note('Archive/idea.md', 'archived');

    // Act
    const act = notes.move('Idea.md', 'Archive');

    // Assert
    await expect(act).rejects.toMatchObject({ problem: 'taken' });
    expect(await text('Idea.md')).toBe('top');
  });

  it('given a folder, when moved where it is, then nothing changes', async () => {
    // Arrange
    await note('A/B/x.md', '');

    // Act
    const result = await notes.move('A/B', 'a');

    // Assert
    expect(result).toMatchObject({ from: 'A/B', to: 'A/B', moved: [] });
  });
});

describe('Notes organizing, with changes meanwhile (UC-20)', () => {
  it('given a linking note changed while its links are rewritten, when saved, then the change stays and its links follow', async () => {
    // Arrange
    await note('Idea.md', '');
    const index = await note('Index.md', '[[Idea]]\n');
    const save = engine.save.bind(engine);
    vi.spyOn(engine, 'save').mockImplementationOnce(async () => {
      await save({ itemId: index, kind: 'note', name: 'Index.md', body: encoder.encode('[[Idea]] and more\n') });
      throw new ItemChangedError();
    });

    // Act
    await notes.rename('Idea.md', 'Plan');

    // Assert
    expect(await text('Index.md')).toBe('[[Plan]] and more\n');
  });

  it('given a note another app wrote that links to a renamed note, when renamed, then it becomes an item with its links updated', async () => {
    // Arrange
    await note('Idea.md', '');
    await vault.write('Outside.md', encoder.encode('[[Idea]]'));

    // Act
    await notes.rename('Idea.md', 'Plan');

    // Assert
    expect(await text('Outside.md')).toBe('[[Plan]]');
    expect(await items.itemAt('Outside.md')).not.toBeNull();
  });

  it('given a file that is no item and a folder holding only it, when the folder is moved, then the file moves on disk', async () => {
    // Arrange
    await vault.write('Media/clip.mp4', new Uint8Array([7]));
    await vault.write('Media/.hidden', new Uint8Array([8]));

    // Act
    const result = await notes.move('media', 'Archive');

    // Assert
    expect(result.kind).toBe('folder');
    expect(await paths()).toEqual(['Archive/Media/.hidden', 'Archive/Media/clip.mp4']);
    expect(await notes.tree()).toMatchObject({ folders: [{ path: 'Archive', folders: [{ path: 'Archive/Media' }] }] });
  });
});

describe('Notes organizing, interrupted (UC-20)', () => {
  it('given a folder rename stopped part way, when the notes are next used, then it is finished and each link rewritten once', async () => {
    // Arrange
    await note('F/One.md', '1');
    await note('F/Two.md', '2');
    await note('Index.md', '[[F/One]] [[F/Two]]\n');
    const rename = engine.rename.bind(engine);
    vi.spyOn(engine, 'rename').mockImplementationOnce(rename).mockRejectedValueOnce(new Error('The app was closed.'));
    await expect(notes.rename('F', 'G')).rejects.toThrow('The app was closed.');
    expect(await journal()).toBeDefined();

    // Act
    const tree = await notesOver().tree();

    // Assert
    expect(await paths()).toEqual(['G/One.md', 'G/Two.md', 'Index.md']);
    expect(await text('Index.md')).toBe('[[G/One]] [[G/Two]]\n');
    expect(tree.folders.map((folder) => folder.path)).toEqual(['G']);
    expect(await journal()).toBeUndefined();
  });

  it('given a rename stopped before any move, when replayed twice, then the links are rewritten once and the note moved', async () => {
    // Arrange
    const idea = await note('Idea.md', '');
    await note('Index.md', '[[Idea]]\n');
    vi.spyOn(engine, 'rename').mockRejectedValueOnce(new Error('The app was closed.'));
    await expect(notes.rename('Idea.md', 'Plan')).rejects.toThrow();

    // Act
    await notesOver().recover();
    await notesOver().recover();

    // Assert
    expect(await text('Index.md')).toBe('[[Plan]]\n');
    expect(await items.itemAt('Plan.md')).toBe(idea);
  });

  it('given a stop the replay cannot get past, when the tree is asked for, then it still answers and the replay waits', async () => {
    // Arrange
    await note('Idea.md', '');
    const failing = vi.spyOn(engine, 'rename').mockRejectedValue(new Error('The disk is gone.'));
    await expect(notes.rename('Idea.md', 'Plan')).rejects.toThrow();

    // Act
    const tree = await notesOver().tree();
    failing.mockRestore();
    const moved = notesOver();
    await moved.recover();

    // Assert
    expect(tree.files.map((file) => file.path)).toEqual(['Idea.md']);
    expect(await paths()).toEqual(['Plan.md']);
  });
});

describe('Notes.entry (UC-20)', () => {
  it.each([
    ['projects/idea.md', 'note', 'Projects/Idea.md'],
    ['PROJECTS', 'folder', 'Projects'],
    ['/Projects/', 'folder', 'Projects'],
    ['Projects/pic.png', 'file', 'Projects/pic.png'],
    ['Empty', 'folder', 'Empty'],
  ])('given %s, when looked up, then it is a %s spelled as the vault spells it', async (given, kind, path) => {
    // Arrange
    await note('Projects/Idea.md', '');
    await vault.write('Projects/pic.png', new Uint8Array([1]));
    await notes.createFolder('Empty');

    // Act
    const entry = await notes.entry(given);

    // Assert
    expect(entry).toEqual({ kind, path });
  });

  it.each([['Nothing'], [''], ['Projects/Idea.md/x']])(
    'given %j, when looked up, then nothing is there',
    async (given) => {
      // Arrange
      await note('Projects/Idea.md', '');

      // Act
      const looking = notes.entry(given);

      // Assert
      await expect(looking).rejects.toBeInstanceOf(EntryNotFoundError);
    },
  );
});

describe('Notes organizing with the link index (UC-20, UC-21)', () => {
  it('given an index, when a note is renamed, then only the notes that move or link by its names are read', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', 'See [[Idea]].\n');
    await note('Elsewhere.md', '[[Other]]\n');
    await note('Archive/Plan.md', '');
    await note('Daily/Today.md', '[[Plan]]\n');
    await links.idle();
    const read = vi.spyOn(raw, 'read');

    // Act
    const result = await notes.rename('Idea.md', 'Plan');

    // Assert: Today's link by the name the note takes would lead to it, so it is written with its path.
    expect(result.updated).toEqual(['Daily/Today.md', 'Index.md']);
    expect(await text('Index.md')).toBe('See [[Plan]].\n');
    expect(await text('Daily/Today.md')).toBe('[[Archive/Plan]]\n');
    expect(read.mock.calls.map(([path]) => path)).not.toContain('Elsewhere.md');
  });

  it('given a link another app added since the index read the note, when its target is renamed, then that link follows too', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', 'Nothing yet.\n');
    await links.idle();
    clock.advance(1000);
    await raw.write('Index.md', encoder.encode('Now [[Idea]].\n'));

    // Act
    await notes.rename('Idea.md', 'Plan');

    // Assert
    expect(await text('Index.md')).toBe('Now [[Plan]].\n');
  });

  it('given a renamed note, when its backlinks are read, then the notes linking to it are there', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', '[[Idea]]\n');

    // Act
    await notes.rename('Idea.md', 'Plan');

    // Assert
    expect((await notes.backlinks('Plan.md')).map((backlink) => backlink.source)).toEqual(['Index.md']);
    expect(await notes.backlinks('Idea.md')).toEqual([]);
  });

  it('given no index, when a note is renamed, then every note is read for links, as before', async () => {
    // Arrange
    await note('Idea.md', '');
    await note('Index.md', '[[Idea]]\n');
    await note('Other.md', 'nothing\n');
    const read = vi.spyOn(raw, 'read');
    const unindexed = new Notes({
      vault: () => Promise.resolve(vault),
      items: () => Promise.resolve(items),
      sync: engine,
      settings: () => Promise.resolve(store),
    });

    // Act
    await unindexed.rename('Idea.md', 'Plan');

    // Assert
    expect(await text('Index.md')).toBe('[[Plan]]\n');
    expect(read.mock.calls.map(([path]) => path)).toContain('Other.md');
  });
});
