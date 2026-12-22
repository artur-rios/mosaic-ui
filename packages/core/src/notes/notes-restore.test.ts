import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import type { VaultStore } from '../storage/vault-store';
import { SyncEngine, type ContentKeyRing, type RemoteChange } from '../sync/sync-engine';
import { FOLDER_KIND, RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { TRASH_LISTED_KINDS, TrashEntryInFolderError, TrashEntryNotFoundError, trashEntries } from '../trash/trash';
import { randomKey } from '../vault/vault-crypto';
import { DRAWING_KIND } from './drawings';
import { PIN_KIND } from './pins';
import { NoteIndex, watchedVault } from './note-index';
import { Notes } from './notes';
import { RESTORE_JOURNAL_KEY, VaultOrganizer } from './organize';

// UC-51, FR-TR-02, FR-TR-03: the Trash lists what was deleted, and restoring an item puts it back where it was, its
// folder made again when it is gone, a folder with everything that went with it; a name taken since gets a number
// (AF-01). The restored revision syncs, and every device moves its copy back into the vault folder; the note index
// finds it again, and a note's pin stays released (UC-24 AF-02).

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NOW = new Date('2027-01-14T09:00:00.000Z');
const DAY = 86_400_000;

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
  remote: MemoryRemote;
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
  return { remote: shared.remote, notes, engine, items, store, raw, vault, trash, index, clock };
}

async function laptop(): Promise<Device> {
  return device(await sharedVault(), 'Laptop');
}

async function write(on: Device, path: string, text: string): Promise<string> {
  return (await on.engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

async function files(on: Device): Promise<string[]> {
  return (await on.raw.list()).map((entry) => entry.path).sort();
}

async function text(on: Device, path: string): Promise<string> {
  return decoder.decode(await on.raw.read(path));
}

/** The note at `path` is back on `on`: its file holding `body`, its item out of the Trash, no copy left there. */
async function expectBack(on: Device, path: string, body: string) {
  expect(await text(on, path)).toBe(body);
  const itemId = await on.items.itemAt(path);
  expect(itemId).not.toBeNull();
  expect((await on.items.get(itemId ?? ''))?.trashedAt).toBeNull();
  expect(await on.trash.stat(itemId ?? '')).toBeNull();
}

describe('Notes.trashEntries (UC-51 step 1, FR-TR-02)', () => {
  it('given a note and a folder with its contents deleted, when the Trash is listed, then each is one entry with its deletion time, the newest first', async () => {
    // Arrange
    const on = await laptop();
    const plan = await write(on, 'Plan.md', 'the plan\n');
    await write(on, 'Work/Idea.md', 'an idea\n');
    await write(on, 'Work/Sub/Deep.md', 'deep\n');
    await on.notes.trash('Plan.md');
    on.clock.advance(DAY);
    await on.notes.trash('Work');

    // Act
    const entries = await on.notes.trashEntries();

    // Assert
    expect(entries).toEqual([
      {
        id: expect.any(String) as string,
        kind: FOLDER_KIND,
        path: 'Work',
        trashedAt: new Date(NOW.getTime() + DAY),
        files: ['Work/Idea.md', 'Work/Sub/Deep.md'],
        folders: ['Work'],
        items: [
          { itemId: expect.any(String) as string, kind: FOLDER_KIND, path: 'Work' },
          { itemId: expect.any(String) as string, kind: 'note', path: 'Work/Idea.md' },
          { itemId: expect.any(String) as string, kind: 'note', path: 'Work/Sub/Deep.md' },
        ],
      },
      {
        id: plan,
        kind: 'note',
        path: 'Plan.md',
        trashedAt: NOW,
        files: ['Plan.md'],
        folders: [],
        items: [{ itemId: plan, kind: 'note', path: 'Plan.md' }],
      },
    ]);
  });

  it('given a pinned note deleted, when the Trash is listed, then its released pin is not an entry', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Plan.md', 'the plan\n');
    await on.notes.togglePin('Plan.md');
    await on.notes.trash('Plan.md');

    // Act
    const entries = await on.notes.trashEntries();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['Plan.md']);
  });

  it('given nothing deleted, when the Trash is listed, then it is empty', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Plan.md', 'the plan\n');

    // Act
    const entries = await on.notes.trashEntries();

    // Assert
    expect(entries).toEqual([]);
  });
});

describe('Notes.restore (UC-51 steps 2 and 3, FR-TR-03)', () => {
  it('given a note linked from another, when restored by its identifier, then it is back at its path, found by search and by its backlinks, its change waiting to upload (main flow)', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'Projects/Plan.md', '# Plan\nthe roadmap #work\n');
    await write(on, 'Index.md', 'see [[Plan]]\n');
    await write(on, 'Projects/Other.md', 'other\n');
    await on.notes.trash('Projects/Plan.md');
    expect((await on.notes.search('roadmap')).total).toBe(0);
    on.clock.advance(60_000);

    // Act
    const result = await on.notes.restore(itemId);

    // Assert
    expect(result).toEqual({
      id: itemId,
      kind: 'note',
      from: 'Projects/Plan.md',
      path: 'Projects/Plan.md',
      trashedAt: NOW,
      files: ['Projects/Plan.md'],
      folders: [],
      renamed: [],
    });
    await expectBack(on, 'Projects/Plan.md', '# Plan\nthe roadmap #work\n');
    expect(await on.items.get(itemId)).toMatchObject({ pending: true, trashedAt: null });
    expect((await on.notes.search('roadmap')).total).toBe(1);
    expect((await on.notes.links('Index.md')).map((link) => link.target)).toEqual(['Projects/Plan.md']);
    expect((await on.notes.backlinks('Projects/Plan.md')).map((link) => link.source)).toEqual(['Index.md']);
    expect(await on.notes.trashEntries()).toEqual([]);
  });

  it('given a note whose folder went too, when restored by its path in any case, then its folder is made again around it', async () => {
    // Arrange: the note went first; the folder it emptied stayed, then went on its own.
    const on = await laptop();
    await write(on, 'Projects/Plan.md', 'the plan\n');
    await on.notes.trash('Projects/Plan.md');
    on.clock.advance(60_000);
    await on.notes.trash('Projects');
    expect(await files(on)).toEqual([]);
    expect((await on.notes.tree()).folders).toEqual([]);

    // Act
    const result = await on.notes.restore('projects/plan.MD');

    // Assert
    expect(result.path).toBe('Projects/Plan.md');
    expect(await files(on)).toEqual(['Projects/Plan.md']);
    expect((await on.notes.tree()).folders.map((folder) => folder.path)).toEqual(['Projects']);
    expect((await on.notes.trashEntries()).map((entry) => [entry.kind, entry.path])).toEqual([
      [FOLDER_KIND, 'Projects'],
    ]);
  });

  it('given a folder deleted with notes, a drawing, an attachment and folders in it, when restored, then all of it comes back together, as it was', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Work/Idea.md', 'an idea\n');
    await on.engine.save({ kind: DRAWING_KIND, name: 'Work/Sketch.excalidraw', body: encoder.encode('{"a":1}') });
    await on.engine.save({ kind: 'attachment', name: 'Work/Sub/cat.png', body: new Uint8Array([1, 2, 3]) });
    await on.notes.createFolder('Work/Empty');
    await write(on, 'Keep.md', 'keep\n');
    const deleted = await on.notes.trash('Work');
    const [entry] = await on.notes.trashEntries();

    // Act
    const result = await on.notes.restore(entry?.id ?? '');

    // Assert
    expect(result).toMatchObject({
      kind: FOLDER_KIND,
      from: 'Work',
      path: 'Work',
      trashedAt: deleted.trashedAt,
      files: ['Work/Idea.md', 'Work/Sketch.excalidraw', 'Work/Sub/cat.png'],
      folders: ['Work', 'Work/Empty'],
      renamed: [],
    });
    expect(await files(on)).toEqual(['Keep.md', 'Work/Idea.md', 'Work/Sketch.excalidraw', 'Work/Sub/cat.png']);
    expect(await on.raw.read('Work/Sub/cat.png')).toEqual(new Uint8Array([1, 2, 3]));
    expect(await text(on, 'Work/Sketch.excalidraw')).toBe('{"a":1}');
    expect((await on.items.folders()).map((folder) => folder.path)).toEqual(['Work', 'Work/Empty']);
    expect((await on.trash.list()).length).toBe(0);
    expect(await on.notes.trashEntries()).toEqual([]);
  });

  it('given a note deleted and another made at its path since, when restored, then it comes back with a numbered name, and the new one stays (AF-01)', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Projects/Plan.md', 'the old plan\n');
    await on.notes.trash('Projects/Plan.md');
    await write(on, 'Projects/plan.md', 'the new plan\n');
    await write(on, 'Projects/Plan 1.md', 'taken too\n');

    // Act
    const result = await on.notes.restore('Projects/Plan.md');

    // Assert
    expect(result).toMatchObject({
      from: 'Projects/Plan.md',
      path: 'Projects/Plan 2.md',
      files: ['Projects/Plan 2.md'],
      renamed: [{ from: 'Projects/Plan.md', to: 'Projects/Plan 2.md' }],
    });
    await expectBack(on, 'Projects/Plan 2.md', 'the old plan\n');
    expect(await text(on, 'Projects/plan.md')).toBe('the new plan\n');
    expect(await text(on, 'Projects/Plan 1.md')).toBe('taken too\n');
  });

  it('given a folder deleted and a note made at one of its paths since, by another app, when restored, then only that file is numbered and the folder is one again (AF-01)', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Work/Idea.md', 'an idea\n');
    await write(on, 'Work/Other.md', 'other\n');
    await on.notes.trash('Work');
    await on.raw.write('work/Idea.md', encoder.encode('written elsewhere\n'));

    // Act
    const result = await on.notes.restore('Work');

    // Assert
    expect(result.files).toEqual(['work/Idea 1.md', 'work/Other.md']);
    expect(result.folders).toEqual(['work']);
    expect(result.renamed).toEqual([{ from: 'Work/Idea.md', to: 'work/Idea 1.md' }]);
    expect(await files(on)).toEqual(['work/Idea 1.md', 'work/Idea.md', 'work/Other.md']);
    expect(await text(on, 'work/Idea.md')).toBe('written elsewhere\n');
    await expectBack(on, 'work/Idea 1.md', 'an idea\n');
  });

  it('given a pinned note deleted, when restored, then it comes back unpinned (UC-24 AF-02)', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Plan.md', 'the plan\n');
    await on.notes.togglePin('Plan.md');
    await on.notes.trash('Plan.md');

    // Act
    await on.notes.restore('Plan.md');
    await on.notes.reconcilePins();

    // Assert
    expect(await on.notes.isPinned('Plan.md')).toBe(false);
    expect(await on.notes.pinnedNotes()).toEqual([]);
  });

  it('given nothing in the Trash at a path, when restored, then it is refused and nothing changes', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Plan.md', 'the plan\n');

    // Act
    const restoring = on.notes.restore('Plan.md');

    // Assert
    await expect(restoring).rejects.toThrow(TrashEntryNotFoundError);
    expect(await files(on)).toEqual(['Plan.md']);
  });

  it('given a folder restore stopped part way, when the notes are next used, then it is finished, with the names it planned', async () => {
    // Arrange: the plan was kept, and only the folder came back before the stop.
    const on = await laptop();
    await write(on, 'Work/A.md', 'a');
    await write(on, 'Work/B.md', 'b');
    await on.notes.trash('Work');
    await write(on, 'Work/B.md', 'new b');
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
    await expect(once.restore('Work')).rejects.toThrow('stopped');
    expect(await files(on)).toEqual(['Work/B.md']);

    // Act
    await on.notes.tree();

    // Assert
    expect(await files(on)).toEqual(['Work/A.md', 'Work/B 1.md', 'Work/B.md']);
    expect(await text(on, 'Work/A.md')).toBe('a');
    expect(await text(on, 'Work/B 1.md')).toBe('b');
    expect(await on.notes.trashEntries()).toEqual([]);
    const settings = await on.store.db.select().from(appSetting);
    expect(settings.find((row) => row.key === RESTORE_JOURNAL_KEY)).toBeUndefined();
  });

  it('given a kind of record in the Trash, when the organizer restores its entry, then it only leaves the Trash, the same item (records, AF-02 to AF-05 later)', async () => {
    // Arrange
    const on = await laptop();
    const record = await on.engine.save({
      kind: 'task',
      name: 'task',
      body: encoder.encode('{"fields":{}}'),
      trashedAt: NOW,
    });
    const organizer = new VaultOrganizer({
      vault: () => Promise.resolve(on.vault),
      items: () => Promise.resolve(on.items),
      sync: on.engine,
      settings: () => Promise.resolve(on.store),
    });
    const [entry] = trashEntries(await on.items.trashed(), new Set([...TRASH_LISTED_KINDS, 'task']));

    // Act
    const result = await organizer.restore(entry ?? never());

    // Assert
    expect(result).toMatchObject({ id: record.itemId, kind: 'task', files: [], folders: [], renamed: [] });
    expect(await on.items.get(record.itemId)).toMatchObject({ name: 'task', trashedAt: null, pending: true });
  });
});

describe('restoring across devices (UC-51 step 3)', () => {
  it('given a note and a folder restored on one device, when the other syncs, then it moves its copies back into its vault folder, its search and its backlinks', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    await write(a, 'Plan.md', 'the roadmap\n');
    await write(a, 'Work/Idea.md', 'see [[Plan]] for the harbour\n');
    await a.notes.trash('Plan.md');
    await a.notes.trash('Work');
    await a.engine.sync();
    await b.engine.sync();
    expect(await files(b)).toEqual([]);
    expect((await b.notes.trashEntries()).length).toBe(2);

    // Act
    await a.notes.restore('Plan.md');
    await a.notes.restore('Work');
    await a.engine.sync();
    await b.engine.sync();

    // Assert
    expect(await files(b)).toEqual(['Plan.md', 'Work/Idea.md']);
    await expectBack(b, 'Plan.md', 'the roadmap\n');
    await expectBack(b, 'Work/Idea.md', 'see [[Plan]] for the harbour\n');
    expect((await b.items.folders()).map((folder) => folder.path)).toEqual(['Work']);
    expect((await b.trash.list()).length).toBe(0);
    expect(await b.notes.trashEntries()).toEqual([]);
    expect((await b.notes.search('harbour')).total).toBe(1);
    expect((await b.notes.backlinks('Plan.md')).map((link) => link.source)).toEqual(['Work/Idea.md']);
    const stored = await Promise.all(
      (await shared.remote.listChanges(null)).changes.map((change) => shared.remote.getItem(change.itemId)),
    );
    expect(stored.some((revision) => decoder.decode(revision?.content).includes('roadmap'))).toBe(false);
    expect(stored.every((revision) => revision?.trashedAt === null)).toBe(true);
  });

  it('given a note restored with a numbered name on one device (AF-01), when the device holding it in its Trash syncs, then it is back at that name, and nothing says it was edited after its deletion', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    await write(a, 'Plan.md', 'the plan\n');
    await a.notes.trash('Plan.md');
    await write(a, 'Plan.md', 'a new plan\n');
    await a.engine.sync();
    await b.engine.sync();
    expect((await b.notes.trashEntries()).length).toBe(1);
    const heard: RemoteChange[] = [];
    b.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const restored = await a.notes.restore('Plan.md');
    await a.engine.sync();
    await b.engine.sync();

    // Assert
    expect(restored.path).toBe('Plan 1.md');
    expect(await files(b)).toEqual(['Plan 1.md', 'Plan.md']);
    await expectBack(b, 'Plan 1.md', 'the plan\n');
    expect(heard.filter((change) => change.name === 'Plan 1.md')).toEqual([
      expect.objectContaining({ trashed: false, cameBack: false, by: 'Laptop' }),
    ]);
    expect(heard.some((change) => change.cameBack)).toBe(false);
  });

  it.each([
    ['without a name taken', false],
    ['with its name taken on both (AF-01)', true],
  ])(
    'given a note restored on two devices at once %s, when both sync, then both hold it once, at the same path, with no copy',
    async (_case, taken) => {
      // Arrange
      const shared = await sharedVault();
      const a = await device(shared, 'Laptop');
      const b = await device(shared, 'Phone');
      await write(a, 'Plan.md', 'the plan\n');
      await a.notes.trash('Plan.md');
      if (taken) {
        await write(a, 'plan.md', 'a new plan\n');
      }
      await a.engine.sync();
      await b.engine.sync();

      // Act
      const onA = await a.notes.restore('Plan.md');
      const onB = await b.notes.restore('Plan.md');
      for (const on of [a, b, a]) {
        await on.engine.sync();
      }

      // Assert
      const expected = taken ? ['Plan 1.md', 'plan.md'] : ['Plan.md'];
      expect(onA.path).toBe(onB.path);
      for (const on of [a, b]) {
        expect(await files(on)).toEqual(expected);
        await expectBack(on, onA.path, 'the plan\n');
        expect((await on.items.all()).filter((item) => item.kind === 'note').length).toBe(expected.length);
        expect(await on.items.countPending()).toBe(0);
        expect(await on.notes.trashEntries()).toEqual([]);
      }
    },
  );
});

function never(): never {
  throw new Error('No entry.');
}

describe('Notes.deletePermanently and emptyTrash (UC-52, FR-TR-04)', () => {
  it('given a note in the Trash on two devices, when deleted permanently by its path and both sync, then nothing of it is left on the remote or on either device', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    const plan = await write(a, 'Plan.md', 'the plan\n');
    await a.notes.trash('Plan.md');
    await a.engine.sync();
    await b.engine.sync();

    // Act
    const deleted = await a.notes.deletePermanently('plan.md');
    const listed = await a.notes.trashEntries();
    await a.engine.sync();
    await b.engine.sync();

    // Assert
    expect(deleted).toMatchObject({ entry: { id: plan, path: 'Plan.md' }, waiting: 1 });
    expect(listed).toEqual([]);
    expect(await shared.remote.getItem(plan)).toBeNull();
    for (const on of [a, b]) {
      expect(await on.items.get(plan)).toBeNull();
      expect(await on.trash.list()).toEqual([]);
      expect(await on.notes.trashEntries()).toEqual([]);
      expect(await files(on)).toEqual([]);
    }
  });

  it('given a folder deleted with its contents, when its entry is deleted permanently, then the whole group goes: the folder, its folders and its files', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Work/Idea.md', 'an idea\n');
    await write(on, 'Work/Sub/Deep.md', 'deep\n');
    await on.notes.createFolder('Work/Empty');
    await on.notes.trash('Work');
    await on.engine.sync();
    const group = (await on.notes.trashEntries())[0]?.items.map((item) => item.itemId) ?? [];

    // Act
    const deleted = await on.notes.deletePermanently('Work');
    await on.engine.sync();

    // Assert
    expect(group.length).toBeGreaterThanOrEqual(4);
    expect(deleted.waiting).toBe(group.length);
    for (const itemId of group) {
      expect(await on.items.get(itemId)).toBeNull();
      expect(await on.remote.getItem(itemId)).toBeNull();
    }
    expect(await on.trash.list()).toEqual([]);
    expect(await on.notes.trashEntries()).toEqual([]);
  });

  it('given a pinned note in the Trash, when deleted permanently, then its released pin goes with it', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Plan.md', 'the plan\n');
    await on.notes.togglePin('Plan.md');
    await on.notes.trash('Plan.md');
    await on.engine.sync();

    // Act
    await on.notes.deletePermanently('Plan.md');
    await on.engine.sync();

    // Assert
    expect(await on.items.ofKind(PIN_KIND)).toEqual([]);
  });

  it('given a note deleted and never synced, when deleted permanently, then it is gone at once, nothing waiting', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Draft.md', 'x\n');
    await on.notes.trash('Draft.md');

    // Act
    const deleted = await on.notes.deletePermanently('Draft.md');

    // Assert
    expect(deleted.waiting).toBe(0);
    expect(await on.trash.list()).toEqual([]);
    expect(on.engine.state.pending).toBe(0);
  });

  it('given a file deleted with its folder, or nothing at a path, when deleted permanently, then it is refused and nothing changes', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Work/Idea.md', 'an idea\n');
    await on.notes.trash('Work');

    // Act
    const inFolder = on.notes.deletePermanently('Work/Idea.md');
    const nothing = on.notes.deletePermanently('Nothing.md');

    // Assert
    await expect(inFolder).rejects.toThrow(TrashEntryInFolderError);
    await expect(inFolder).rejects.toThrow('delete the folder');
    await expect(nothing).rejects.toThrow(TrashEntryNotFoundError);
    expect((await on.notes.trashEntries()).map((entry) => entry.path)).toEqual(['Work']);
  });

  it('given several entries in the Trash, when the Trash is emptied, then every one is deleted permanently and the Trash is empty on every device', async () => {
    // Arrange
    const shared = await sharedVault();
    const a = await device(shared, 'Laptop');
    const b = await device(shared, 'Phone');
    await write(a, 'Plan.md', 'the plan\n');
    await write(a, 'Work/Idea.md', 'an idea\n');
    await write(a, 'Kept.md', 'kept\n');
    await a.notes.trash('Plan.md');
    await a.notes.trash('Work');
    await a.engine.sync();
    await b.engine.sync();

    // Act
    const emptied = await a.notes.emptyTrash();
    await a.engine.sync();
    await b.engine.sync();

    // Assert
    expect(emptied.map((each) => each.entry.path).sort()).toEqual(['Plan.md', 'Work']);
    for (const on of [a, b]) {
      expect(await on.notes.trashEntries()).toEqual([]);
      expect(await on.trash.list()).toEqual([]);
      expect(await files(on)).toEqual(['Kept.md']);
    }
    expect((await shared.remote.listChanges(null)).changes.filter((change) => change.deleted !== true)).toHaveLength(1);
  });
});
