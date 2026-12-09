import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import type { VaultStore } from '../storage/vault-store';
import { SyncEngine, type ContentKeyRing } from '../sync/sync-engine';
import { FOLDER_KIND, RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { NoteIndex, watchedVault } from './note-index';
import { Notes } from './notes';
import { EntryNotFoundError, TRASH_JOURNAL_KEY } from './organize';
import { PIN_KIND } from './pins';

// UC-50, FR-TR-01: a note, drawing, attachment or folder deleted goes to the Trash: its files leave the vault folder for
// the device's Trash area, each item's revision is marked trashed with one deletion time, and the note index, the pins
// and the other devices follow.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NOW = new Date('2027-01-14T09:00:00.000Z');

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Vault {
  remote: MemoryRemote;
  ring: ContentKeyRing;
}

interface Device {
  notes: Notes;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  store: RecordStore;
  /** The vault folder as another app sees it. */
  raw: MemoryVaultStore;
  /** The vault folder as the app writes through it, which tells the note index. */
  vault: VaultStore;
  trash: MemoryVaultStore;
  index: NoteIndex;
  clock: FakeClock;
}

async function sharedVault(): Promise<Vault> {
  return {
    remote: new MemoryRemote(),
    ring: { keys: new Map([[PERSONAL, await randomKey()]]), personalKeyId: PERSONAL },
  };
}

async function device(shared: Vault, name: string): Promise<Device> {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const clock = new FakeClock(NOW);
  const listed: AccountDevice = {
    id: crypto.randomUUID(),
    name,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: keys.publicKey,
  };
  shared.remote.addDevice(listed);
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const raw = new MemoryVaultStore(clock);
  const trash = new MemoryVaultStore(clock);
  const index = new NoteIndex({ vault: raw, store });
  const vault = watchedVault(raw, (paths) => {
    index.changed(paths);
  });
  const items = new RecordStoreSyncItems(store, { vault, trash, clock });
  const engine = new SyncEngine({
    remote: () => shared.remote,
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve(shared.ring),
    device: () => Promise.resolve({ id: listed.id, signingPrivateKey: keys.privateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 0,
  });
  const notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    index: () => Promise.resolve(index),
    clock,
  });
  return { notes, engine, items, store, raw, vault, trash, index, clock };
}

async function laptop(): Promise<Device> {
  return device(await sharedVault(), 'Laptop');
}

async function write(on: Device, path: string, text: string): Promise<string> {
  return (await on.engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

async function files(on: Device): Promise<string[]> {
  return (await on.raw.list()).map((entry) => entry.path);
}

async function trashedItems(on: Device) {
  return (await on.items.all())
    .filter((item) => item.trashedAt !== null && item.kind !== PIN_KIND)
    .map((item) => ({ kind: item.kind, name: item.name, trashedAt: item.trashedAt, pending: item.pending }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

describe('Notes.trash (UC-50)', () => {
  it('given a note linked from another, found by search and pinned, when deleted, then it leaves the vault folder for the Trash area and the index, its links show missing and its pin goes (main flow, UC-20 AF-03, UC-24 AF-02)', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'Projects/Plan.md', '# Plan\nthe roadmap #work\n');
    await write(on, 'Index.md', 'see [[Plan]]\n');
    await on.notes.togglePin('Projects/Plan.md');
    expect((await on.notes.search('roadmap')).total).toBe(1);

    // Act
    const result = await on.notes.trash('projects/plan.md');

    // Assert
    expect(result).toEqual({
      kind: 'note',
      path: 'Projects/Plan.md',
      trashedAt: NOW,
      files: ['Projects/Plan.md'],
      folders: [],
      unpinned: 1,
    });
    expect(await files(on)).toEqual(['Index.md']);
    expect(decoder.decode(await on.trash.read(itemId))).toBe('# Plan\nthe roadmap #work\n');
    expect(await on.items.get(itemId)).toMatchObject({ name: 'Projects/Plan.md', trashedAt: NOW, pending: true });
    expect((await on.notes.search('roadmap')).total).toBe(0);
    expect(await on.notes.tags()).toEqual([]);
    expect((await on.notes.links('Index.md'))[0]?.target).toBeNull();
    expect(await on.notes.backlinks('Projects/Plan.md')).toEqual([]);
    expect(await on.notes.pinnedNotes()).toEqual([]);
    expect((await on.items.ofKind(PIN_KIND)).every((pin) => pin.trashedAt !== null)).toBe(true);
  });

  it('given the last note of a folder, when deleted, then the folder stays, as a folder of its own, as in Obsidian', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Projects/Plan.md', 'x');

    // Act
    await on.notes.trash('Projects/Plan.md');

    // Assert
    expect((await on.items.folders()).map((folder) => folder.path)).toEqual(['Projects']);
    expect((await on.notes.tree()).folders.map((folder) => folder.path)).toEqual(['Projects']);
  });

  it('given a drawing and an attachment embedded in a note, when each is deleted, then both go to the Trash area byte for byte and the embeds show missing', async () => {
    // Arrange
    const on = await laptop();
    const bytes = new Uint8Array([0x89, 0x50, 0x00, 0xff]);
    await write(on, 'Note.md', '![[scan.png]] ![[Sketch.excalidraw]]\n');
    const drawing = await on.notes.createDrawing({ name: 'Sketch', folder: '' });
    const attachment = await on.notes.addAttachment({ name: 'scan.png', content: bytes, note: 'Note.md' });

    // Act
    const trashedDrawing = await on.notes.trash('Sketch.excalidraw');
    const trashedAttachment = await on.notes.trash('attachments/scan.png');

    // Assert
    expect(trashedDrawing).toMatchObject({ kind: 'file', files: ['Sketch.excalidraw'] });
    expect(trashedAttachment).toMatchObject({ kind: 'file', files: ['attachments/scan.png'] });
    expect(await files(on)).toEqual(['Note.md']);
    expect(await on.trash.read(attachment.itemId)).toEqual(bytes);
    expect((await on.items.get(drawing.itemId))?.trashedAt).toEqual(NOW);
    expect((await on.notes.links('Note.md')).map((link) => link.target)).toEqual([null, null]);
  });

  it('given a file another app wrote, when deleted, then it becomes an item in the Trash and leaves the vault folder', async () => {
    // Arrange
    const on = await laptop();
    await on.raw.write('From Obsidian.md', encoder.encode('written elsewhere'));

    // Act
    const result = await on.notes.trash('From Obsidian.md');

    // Assert
    expect(result.files).toEqual(['From Obsidian.md']);
    expect(await files(on)).toEqual([]);
    expect(await trashedItems(on)).toEqual([{ kind: 'note', name: 'From Obsidian.md', trashedAt: NOW, pending: true }]);
    const [item] = (await on.items.all()).filter((each) => each.kind === 'note');
    expect(decoder.decode(item?.body)).toBe('written elsewhere');
  });

  it('given a folder with notes, a subfolder, a drawing, an attachment, an empty folder and a file no item holds, when deleted, then all of it goes to the Trash at one time, the folder as one entry (AF-01)', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Projects/Plan.md', 'plan');
    await write(on, 'Projects/Later/Idea.md', 'idea');
    await on.notes.createDrawing({ name: 'Map', folder: 'Projects/Later' });
    await on.engine.save({ kind: 'attachment', name: 'Projects/scan.png', body: new Uint8Array([1]) });
    await on.notes.createFolder('Projects/Empty');
    await on.raw.write('Projects/notes.txt', encoder.encode('no item'));
    await write(on, 'Elsewhere.md', 'links to [[Plan]]');
    on.clock.advance(1000);
    const at = on.clock.now();

    // Act
    const result = await on.notes.trash('projects');

    // Assert
    expect(result).toEqual({
      kind: 'folder',
      path: 'Projects',
      trashedAt: at,
      files: [
        'Projects/Later/Idea.md',
        'Projects/Later/Map.excalidraw',
        'Projects/Plan.md',
        'Projects/notes.txt',
        'Projects/scan.png',
      ],
      folders: ['Projects', 'Projects/Empty'],
      unpinned: 0,
    });
    expect(await files(on)).toEqual(['Elsewhere.md']);
    expect(await on.items.folders()).toEqual([]);
    expect((await on.notes.tree()).folders).toEqual([]);
    expect(await on.raw.removeFolder('Projects')).toBe(false);
    expect(await trashedItems(on)).toEqual([
      { kind: FOLDER_KIND, name: 'Projects', trashedAt: at, pending: true },
      { kind: FOLDER_KIND, name: 'Projects/Empty', trashedAt: at, pending: true },
      { kind: 'note', name: 'Projects/Later/Idea.md', trashedAt: at, pending: true },
      { kind: 'drawing', name: 'Projects/Later/Map.excalidraw', trashedAt: at, pending: true },
      { kind: 'note', name: 'Projects/Plan.md', trashedAt: at, pending: true },
      { kind: 'attachment', name: 'Projects/notes.txt', trashedAt: at, pending: true },
      { kind: 'attachment', name: 'Projects/scan.png', trashedAt: at, pending: true },
    ]);
    expect((await on.trash.list()).length).toBe(5);
    expect((await on.notes.links('Elsewhere.md'))[0]?.target).toBeNull();
  });

  it('given a folder item holding a hidden file, when deleted, then that folder item is the entry in the Trash and the hidden file is left as it is', async () => {
    // Arrange
    const on = await laptop();
    const folder = await on.notes.createFolder('Archive');
    await on.raw.write('Archive/.DS_Store', new Uint8Array([0]));

    // Act
    const result = await on.notes.trash('Archive');

    // Assert
    expect(result).toMatchObject({ kind: 'folder', files: [], folders: ['Archive'] });
    expect((await on.items.get(folder.itemId))?.trashedAt).toEqual(NOW);
    expect(await files(on)).toEqual(['Archive/.DS_Store']);
    expect((await on.notes.tree()).folders).toEqual([]);
  });

  it('given nothing at a path, when deleted, then it is refused as not found and nothing changes', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Plan.md', 'x');

    // Act
    const act = on.notes.trash('Missing.md');

    // Assert
    await expect(act).rejects.toBeInstanceOf(EntryNotFoundError);
    expect(await trashedItems(on)).toEqual([]);
  });

  it('given a folder deletion stopped part way, when the notes are next used, then it is finished at the same time', async () => {
    // Arrange: the plan was kept, and only the first note went before the stop.
    const on = await laptop();
    const first = await write(on, 'Projects/A.md', 'a');
    await write(on, 'Projects/B.md', 'b');
    const stopped = on.engine;
    let calls = 0;
    const once = new Notes({
      vault: () => Promise.resolve(on.vault),
      items: () => Promise.resolve(on.items),
      sync: {
        save: (change) => stopped.save(change),
        rename: (itemId, name) => stopped.rename(itemId, name),
        item: (itemId) => stopped.item(itemId),
        saveConflictCopy: (input) => stopped.saveConflictCopy(input),
        deletePermanently: (itemId) => stopped.deletePermanently(itemId),
        setTrashed: async (itemId, at) => {
          calls += 1;
          if (calls > 1) {
            throw new Error('stopped');
          }
          return stopped.setTrashed(itemId, at);
        },
      },
      settings: () => Promise.resolve(on.store),
      clock: on.clock,
    });
    await expect(once.trash('Projects')).rejects.toThrow('stopped');
    expect((await on.items.get(first))?.trashedAt).toEqual(NOW);
    on.clock.advance(60_000);

    // Act
    await on.notes.tree();

    // Assert
    expect(await files(on)).toEqual([]);
    expect((await trashedItems(on)).map((item) => [item.name, item.trashedAt])).toEqual([
      ['Projects', NOW],
      ['Projects/A.md', NOW],
      ['Projects/B.md', NOW],
    ]);
    const settings = await on.store.db.select().from(appSetting);
    expect(settings.find((row) => row.key === TRASH_JOURNAL_KEY)).toBeUndefined();
  });

  it('given a note and a folder deleted on one device, when the other syncs, then they leave its vault folder, its search and its backlinks, and its pins go', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    await write(a, 'Plan.md', 'the roadmap\n');
    await write(a, 'Work/Idea.md', 'see [[Plan]]\n');
    await write(a, 'Index.md', 'see [[Idea]] and [[Plan]]\n');
    await a.notes.togglePin('Plan.md');
    await a.engine.sync();
    await b.engine.sync();
    expect((await b.notes.pinnedNotes()).map((note) => note.path)).toEqual(['Plan.md']);

    // Act
    await a.notes.trash('Plan.md');
    await a.notes.trash('Work');
    await a.engine.sync();
    await b.engine.sync();
    const released = await b.notes.reconcilePins();

    // Assert
    expect(await files(b)).toEqual(['Index.md']);
    expect((await b.trash.list()).length).toBe(2);
    expect((await b.notes.search('roadmap')).total).toBe(0);
    expect((await b.notes.links('Index.md')).map((link) => link.target)).toEqual([null, null]);
    expect((await b.notes.tree()).folders).toEqual([]);
    expect(await b.notes.pinnedNotes()).toEqual([]);
    expect(released).toBe(0);
  });

  /** Writes `text` into the note at `path` on `on` as the editor does: opened, then saved over what it read. */
  async function edit(on: Device, path: string, text: string) {
    const { document } = await on.notes.open(path);
    await on.notes.save({ path, base: document, next: document.withText(text) });
  }

  /** Whether the note at `path` is back on `on`: its file in the vault holding `text`, found, unpinned, no Trash copy. */
  async function back(on: Device, path: string, text: string, word: string) {
    expect(decoder.decode(await on.raw.read(path))).toBe(text);
    expect((await on.notes.search(word)).total).toBe(1);
    expect(await on.notes.pinnedNotes()).toEqual([]);
    const itemId = await on.items.itemAt(path);
    expect((await on.items.get(itemId ?? ''))?.trashedAt).toBeNull();
    expect(await on.trash.stat(itemId ?? '')).toBeNull();
  }

  it.each([
    ['the deletion', 'a'],
    ['the edit', 'b'],
  ] as const)(
    'given a pinned note deleted on one device while edited on the other, when %s syncs first, then the edit wins: it is back on both, out of every Trash, with its pin released',
    async (_first, first) => {
      // Arrange
      const shared = await sharedVault();
      const a = await device(shared, 'Laptop');
      const b = await device(shared, 'Phone');
      await write(a, 'Plan.md', 'the roadmap\n');
      await a.notes.togglePin('Plan.md');
      await a.engine.sync();
      await b.engine.sync();

      // Act
      await a.notes.trash('Plan.md');
      await edit(b, 'Plan.md', 'the roadmap, edited\n');
      for (const on of first === 'a' ? [a, b, a] : [b, a, b]) {
        await on.engine.sync();
      }
      await a.notes.reconcilePins();
      await b.notes.reconcilePins();

      // Assert
      for (const on of [a, b]) {
        await back(on, 'Plan.md', 'the roadmap, edited\n', 'edited');
      }
    },
  );

  it('given a folder deleted on one device while one of its notes is edited on the other, when both sync, then that note is back in its folder on both and the rest stays in the Trash (AF-01)', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    await write(a, 'Projects/Plan.md', 'the plan\n');
    await write(a, 'Projects/Later/Idea.md', 'an idea\n');
    await a.engine.sync();
    await b.engine.sync();

    // Act
    await a.notes.trash('Projects');
    await edit(b, 'Projects/Plan.md', 'the plan, edited\n');
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();

    // Assert
    for (const on of [a, b]) {
      expect(await files(on)).toEqual(['Projects/Plan.md']);
      await back(on, 'Projects/Plan.md', 'the plan, edited\n', 'edited');
      expect((await on.notes.tree()).folders.map((folder) => folder.path)).toEqual(['Projects']);
      expect((await trashedItems(on)).map((item) => item.name)).toEqual(['Projects', 'Projects/Later/Idea.md']);
      expect((await on.trash.list()).length).toBe(1);
    }
  });

  it('given the open note deleted on another device, when typing made before that arrived is saved, then it brings the same note back out of the Trash with the typing', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    const itemId = await write(a, 'Plan.md', 'the plan\n');
    await a.engine.sync();
    await b.engine.sync();
    const { document } = await b.notes.open('Plan.md');
    await a.notes.trash('Plan.md');
    await a.engine.sync();
    await b.engine.sync();
    expect(await files(b)).toEqual([]);

    // Act
    const saved = await b.notes.save({ path: 'Plan.md', itemId, base: document, next: document.withText('typed\n') });
    await b.engine.sync();
    await a.engine.sync();

    // Assert
    expect(saved.outcome).toBe('saved');
    for (const on of [a, b]) {
      expect(await on.items.itemAt('Plan.md')).toBe(itemId);
      await back(on, 'Plan.md', 'typed\n', 'typed');
    }
  });

  it('given the open note changed in the same lines and deleted on another device, when typing made before that arrived is saved, then the note comes back with the typing and the other version is a conflict copy beside it, with no conflict markers (FR-SY-05, FR-SY-27)', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    const itemId = await write(a, 'Plan.md', 'the plan\n');
    await a.engine.sync();
    await b.engine.sync();
    const { document } = await b.notes.open('Plan.md');
    await a.engine.save({ itemId, kind: 'note', name: 'Plan.md', body: encoder.encode('their plan\n') });
    await a.notes.trash('Plan.md');
    await a.engine.sync();
    await b.engine.sync();

    // Act
    const saved = await b.notes.save({
      path: 'Plan.md',
      itemId,
      base: document,
      next: document.withText('my plan\n'),
      by: 'Laptop',
    });
    await b.engine.sync();
    await a.engine.sync();

    // Assert
    const copy = 'Plan (conflict copy from Laptop, 2027-01-14).md';
    expect(saved).toMatchObject({ outcome: 'conflict-copy', conflictCopy: copy });
    for (const on of [a, b]) {
      expect(await files(on)).toEqual([copy, 'Plan.md']);
      expect(decoder.decode(await on.raw.read('Plan.md'))).toBe('my plan\n');
      expect(decoder.decode(await on.raw.read(copy))).toBe('their plan\n');
      expect((await on.items.get(itemId))?.trashedAt).toBeNull();
    }
  });

  it('given an open drawing deleted on another device, when strokes made before that arrived are saved, then they bring the same drawing back out of the Trash', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    const { itemId } = await a.notes.createDrawing({ name: 'Sketch', folder: '' });
    await a.engine.sync();
    await b.engine.sync();
    const opened = await b.notes.openDrawing('Sketch.excalidraw');
    await a.notes.trash('Sketch.excalidraw');
    await a.engine.sync();
    await b.engine.sync();
    expect(await files(b)).toEqual([]);
    const drawn = encoder.encode(
      '{"type":"excalidraw","version":2,"elements":[{"id":"r","type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":1}],"appState":{},"files":{}}',
    );

    // Act
    const saved = await b.notes.saveDrawing({ path: 'Sketch.excalidraw', itemId, base: opened.bytes, next: drawn });
    await b.engine.sync();
    await a.engine.sync();

    // Assert
    expect(saved).toEqual({ outcome: 'saved', bytes: drawn });
    for (const on of [a, b]) {
      expect(await on.items.itemAt('Sketch.excalidraw')).toBe(itemId);
      expect(await on.raw.read('Sketch.excalidraw')).toEqual(drawn);
      expect((await on.items.get(itemId))?.trashedAt).toBeNull();
      expect(await on.trash.list()).toEqual([]);
    }
  });
});
