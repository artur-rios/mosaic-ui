import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import { RemoteUnavailableError } from '../remotes/errors';
import type { RecordStore } from '../storage/record-store';
import type { VaultStore } from '../storage/vault-store';
import { SyncEngine, type ContentKeyRing, type RemoteChange } from '../sync/sync-engine';
import { contentHash, FOLDER_KIND, RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { NoteIndex, watchedVault } from './note-index';
import { Notes } from './notes';
import { PIN_KIND } from './pins';
import { ANOTHER_APP, fileHash, fileKindOf, VaultScan, type ScanReport } from './vault-scan';

// UC-17: files changed, added, moved or deleted in the vault folder by other apps are found when the app starts or comes
// back, indexed and synced as Mosaic's own changes are; a folder that went as a whole is never read as every file
// deleted, and a file that cannot be read is listed.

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
  vault: VaultStore;
  trash: MemoryVaultStore;
  index: NoteIndex;
  clock: FakeClock;
  scan: VaultScan;
  /** What the scans told their listeners. */
  heard: RemoteChange[];
  locked: { value: boolean };
}

async function sharedVault(): Promise<Vault> {
  return {
    remote: new MemoryRemote(),
    ring: { keys: new Map([[PERSONAL, await randomKey()]]), personalKeyId: PERSONAL },
  };
}

async function device(shared: Vault, name: string, keptOnDevice = false): Promise<Device> {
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
  const raw = new MemoryVaultStore(clock, 4);
  const trash = new MemoryVaultStore(clock);
  const index = new NoteIndex({ vault: raw, store });
  const vault = watchedVault(raw, (paths) => {
    index.changed(paths);
  });
  const items = new RecordStoreSyncItems(store, { vault, trash, clock });
  const engine = new SyncEngine({
    remote: () => shared.remote,
    keptOnDevice,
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
  const locked = { value: false };
  const scan = new VaultScan({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    notes: () => notes,
    index: () => Promise.resolve(index),
    store: () => Promise.resolve(store),
    holdsNotes: () => Promise.resolve(!locked.value),
    clock,
  });
  const heard: RemoteChange[] = [];
  scan.onScanned((changes) => heard.push(...changes));
  return { notes, engine, items, store, raw, vault, trash, index, clock, scan, heard, locked };
}

/** A device that synced once, so it has read the remote. */
async function laptop(shared?: Vault): Promise<Device> {
  const on = await device(shared ?? (await sharedVault()), 'Laptop');
  await on.engine.sync();
  return on;
}

async function write(on: Device, path: string, text: string): Promise<string> {
  return (await on.engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

/** Another app writes the file, a second later than anything before. */
function outside(on: Device, path: string, bytes: string | Uint8Array): void {
  on.clock.advance(1000);
  on.raw.writeOutside(path, typeof bytes === 'string' ? encoder.encode(bytes) : bytes);
}

async function itemsOf(on: Device) {
  return (await on.items.all())
    .filter((item) => item.kind !== PIN_KIND)
    .map((item) => ({ kind: item.kind, name: item.name, trashed: item.trashedAt !== null, pending: item.pending }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

function done(report: Partial<ScanReport>): ScanReport {
  return {
    status: 'done',
    folder: 'ready',
    files: 0,
    added: [],
    changed: [],
    moved: [],
    trashed: [],
    forgotten: [],
    folders: [],
    waiting: [],
    unreadable: [],
    ...report,
  };
}

describe('fileHash and fileKindOf (UC-17 step 2)', () => {
  it('given a file read in pieces, when hashed, then its hash is the one of its whole bytes', async () => {
    // Arrange
    const store = new MemoryVaultStore(new FakeClock(NOW), 3);
    const bytes = encoder.encode('# A note longer than one piece\n');
    await store.write('A.md', bytes);

    // Act
    const hash = await fileHash(store, 'A.md');

    // Assert
    expect(hash).toBe(await contentHash(bytes));
  });

  it('given a store that cannot read in pieces, when hashed, then its whole bytes are', async () => {
    // Arrange
    const store = new MemoryVaultStore(new FakeClock(NOW));
    await store.write('A.md', encoder.encode('a'));
    const whole: VaultStore = {
      read: (path) => store.read(path),
      write: (path, content) => store.write(path, content),
      list: (folder) => store.list(folder),
      stat: (path) => store.stat(path),
      delete: (path) => store.delete(path),
      move: (from, to) => store.move(from, to),
      makeFolder: (path) => store.makeFolder(path),
      removeFolder: (path) => store.removeFolder(path),
    };

    // Act
    const hash = await fileHash(whole, 'A.md');

    // Assert
    expect(hash).toBe(await contentHash(encoder.encode('a')));
  });

  it('given files, when their kind is asked, then a Markdown file is a note, an .excalidraw a drawing, any other an attachment', () => {
    // Arrange, Act, Assert
    expect([fileKindOf('a/B.md'), fileKindOf('C.excalidraw'), fileKindOf('d.png')]).toEqual([
      'note',
      'drawing',
      'attachment',
    ]);
  });
});

describe('VaultScan (UC-17)', () => {
  it('given a note another app added, when scanned, then it is a new note item, indexed, found by search and synced (main flow)', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await laptop(shared);
    outside(on, 'Inbox/From Obsidian.md', '# From Obsidian\nthe harbour plan #trip\n');

    // Act
    const report = await on.scan.scan();
    await on.engine.sync();

    // Assert
    expect(report).toEqual(done({ files: 1, added: ['Inbox/From Obsidian.md'] }));
    expect(await itemsOf(on)).toEqual([
      { kind: 'note', name: 'Inbox/From Obsidian.md', trashed: false, pending: false },
    ]);
    expect((await on.notes.search('harbour')).results.map((result) => result.path)).toEqual(['Inbox/From Obsidian.md']);
    const phone = await device(shared, 'Phone');
    await phone.engine.sync();
    expect(decoder.decode(await phone.raw.read('Inbox/From Obsidian.md'))).toBe(
      '# From Obsidian\nthe harbour plan #trip\n',
    );
  });

  it('given an image another app added, when scanned, then it is an attachment item; a drawing a drawing item', async () => {
    // Arrange
    const on = await laptop();
    outside(on, 'attachments/photo.png', new Uint8Array([137, 80, 78, 71]));
    outside(on, 'Sketch.excalidraw', '{"type":"excalidraw","elements":[]}');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report.added).toEqual(['Sketch.excalidraw', 'attachments/photo.png']);
    expect(await itemsOf(on)).toEqual([
      { kind: 'drawing', name: 'Sketch.excalidraw', trashed: false, pending: true },
      { kind: 'attachment', name: 'attachments/photo.png', trashed: false, pending: true },
    ]);
  });

  it('given a new file, when it becomes an item, then the file is left as the other app wrote it', async () => {
    // Arrange
    const on = await laptop();
    outside(on, 'A.md', 'a\r\n');
    const before = await on.raw.stat('A.md');

    // Act
    await on.scan.scan();

    // Assert
    expect(await on.raw.stat('A.md')).toEqual(before);
  });

  it('given a folder another app made with a note in it, and an empty one, when scanned, then the note is an item in its folder and the empty folder a folder item', async () => {
    // Arrange
    const on = await laptop();
    outside(on, 'Trips/Lisbon.md', '# Lisbon\n');
    await on.raw.makeFolder('Trips/Empty');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ added: ['Trips/Lisbon.md'], folders: ['Trips/Empty'] });
    expect(await itemsOf(on)).toEqual([
      { kind: 'folder', name: 'Trips/Empty', trashed: false, pending: true },
      { kind: 'note', name: 'Trips/Lisbon.md', trashed: false, pending: true },
    ]);
    expect((await on.notes.tree()).folders.map((folder) => folder.name)).toEqual(['Trips']);
  });

  it('given a note another app changed, when scanned, then it is a new revision of the same item at the file time, re-indexed and synced', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await laptop(shared);
    const itemId = await write(on, 'Plan.md', '# Plan\nold words\n');
    await on.engine.sync();
    outside(on, 'Plan.md', '# Plan\nnew harbour words\n');
    const changedAt = on.clock.now();

    const announced: RemoteChange[] = [];
    on.engine.onRemoteChange((change) => announced.push(change));

    // Act
    const report = await on.scan.scan();
    await on.engine.sync();

    // Assert
    expect(report).toEqual(done({ files: 1, changed: ['Plan.md'] }));
    expect(announced).toEqual([expect.objectContaining({ itemId, by: ANOTHER_APP, trashed: false })]);
    expect(await on.items.get(itemId)).toMatchObject({ pending: false, revisedAt: changedAt });
    expect((await on.notes.search('harbour')).total).toBe(1);
    expect(on.heard).toEqual([
      { itemId, kind: 'note', name: 'Plan.md', by: ANOTHER_APP, trashed: false, cameBack: false },
    ]);
    const phone = await device(shared, 'Phone');
    await phone.engine.sync();
    expect(decoder.decode(await phone.raw.read('Plan.md'))).toBe('# Plan\nnew harbour words\n');
  });

  it('given a note touched by another app with the same bytes, when scanned, then no revision is made and only its time is kept', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'Plan.md', '# Plan\n');
    await on.engine.sync();
    on.clock.advance(5000);
    on.raw.touch('Plan.md', on.clock.now());

    // Act
    const first = await on.scan.scan();
    const entries = await on.items.indexEntries();

    // Assert
    expect(first).toEqual(done({ files: 1 }));
    expect(await on.items.get(itemId)).toMatchObject({ pending: false });
    expect(entries).toEqual([
      expect.objectContaining({ path: 'Plan.md', modifiedAt: on.clock.now().getTime(), size: 7 }),
    ]);
  });

  it("given Mosaic's own writes, when scanned, then nothing is taken as an outside change", async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'A.md', 'a');
    await on.notes.createFolder('Empty');
    await on.notes.addAttachment({ name: 'p.png', content: new Uint8Array([1, 2]), note: 'A.md' });
    await on.engine.sync();

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toEqual(done({ files: 2 }));
    expect(on.heard).toEqual([]);
  });

  it('given a note another app deleted, when scanned, then it goes to the Trash with the text Mosaic last indexed, restorable, and its pin goes', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Keep.md', 'k');
    const itemId = await write(on, 'Plan.md', '# Plan\nsynced\n');
    await on.engine.sync();
    await on.notes.save({
      path: 'Plan.md',
      itemId,
      base: (await on.notes.open('Plan.md')).document,
      next: (await on.notes.open('Plan.md')).document.withText('# Plan\nnot synced yet\n'),
    });
    await on.index.idle();
    await on.notes.togglePin('Plan.md');
    await on.raw.delete('Plan.md');

    // Act
    const report = await on.scan.scan();
    const restored = await on.notes.restore('Plan.md');

    // Assert
    expect(report).toEqual(done({ files: 1, trashed: ['Plan.md'] }));
    expect(restored.path).toBe('Plan.md');
    expect(decoder.decode(await on.raw.read('Plan.md'))).toBe('# Plan\nnot synced yet\n');
    expect(await on.notes.pinnedNotes()).toEqual([]);
  });

  it('given a note neither indexed nor synced, deleted by another app, when scanned, then it is forgotten: no Trash entry, gone from the tree and the links to it unresolved', async () => {
    // Arrange
    const on = await device(await sharedVault(), 'Laptop', true);
    await write(on, 'Index.md', 'see [[Plan]]\n');
    await on.index.idle();
    const itemId = await write(on, 'Plan.md', '# Plan\n');
    await on.raw.delete('Plan.md');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ trashed: [], forgotten: ['Plan.md'] });
    expect(await on.items.get(itemId)).toBeNull();
    expect(await on.notes.trashEntries()).toEqual([]);
    expect((await on.notes.links('Index.md')).map((link) => link.target)).toEqual([null]);
  });

  it('given a folder another app deleted with its notes, when scanned, then the Trash holds it as one entry with them', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Keep.md', 'k');
    await write(on, 'Trips/Lisbon.md', 'l');
    await write(on, 'Trips/Days/One.md', 'o');
    await on.notes.createFolder('Trips/Empty');
    await on.engine.sync();
    await on.index.idle();
    await on.raw.delete('Trips/Lisbon.md');
    await on.raw.delete('Trips/Days/One.md');
    await on.raw.removeFolder('Trips/Empty');
    await on.raw.removeFolder('Trips/Days');
    await on.raw.removeFolder('Trips');

    // Act
    const report = await on.scan.scan();
    const entries = await on.notes.trashEntries();

    // Assert
    expect(report.trashed).toEqual(['Trips']);
    expect(entries.map((entry) => ({ kind: entry.kind, path: entry.path, files: entry.files }))).toEqual([
      { kind: 'folder', path: 'Trips', files: ['Trips/Days/One.md', 'Trips/Lisbon.md'] },
    ]);
  });

  it('given a synced attachment another app deleted, when scanned, then the Trash keeps the bytes the remote holds and nothing new is uploaded over them', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await laptop(shared);
    await write(on, 'A.md', 'a');
    const { itemId } = await on.notes.addAttachment({
      name: 'p.png',
      content: new Uint8Array([1, 2, 3]),
      note: 'A.md',
    });
    await on.engine.sync();
    await on.raw.delete('attachments/p.png');

    // Act
    const report = await on.scan.scan();
    await on.engine.sync();
    const restored = await on.notes.restore('attachments/p.png');

    // Assert
    expect(report.trashed).toEqual(['attachments/p.png']);
    expect(restored.files).toEqual(['attachments/p.png']);
    expect([...(await on.raw.read('attachments/p.png'))]).toEqual([1, 2, 3]);
    const phone = await device(shared, 'Phone');
    await phone.engine.sync();
    expect([...((await phone.items.get(itemId))?.body ?? [])]).toEqual([1, 2, 3]);
  });

  it('given a synced attachment deleted outside while another device changed it, when scanned, then the change wins and the next sync brings it back (FR-SY-27)', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await laptop(shared);
    const phone = await device(shared, 'Phone');
    await write(on, 'A.md', 'a');
    const { itemId } = await on.notes.addAttachment({ name: 'p.png', content: new Uint8Array([1]), note: 'A.md' });
    await on.engine.sync();
    await phone.engine.sync();
    await phone.engine.save({ itemId, kind: 'attachment', name: 'attachments/p.png', body: new Uint8Array([9]) });
    await phone.engine.sync();
    await on.raw.delete('attachments/p.png');

    // Act
    const report = await on.scan.scan();
    await on.engine.sync();

    // Assert
    expect(report.trashed).toEqual([]);
    expect([...(await on.raw.read('attachments/p.png'))]).toEqual([9]);
    expect((await on.items.get(itemId))?.trashedAt).toBeNull();
  });

  it('given a synced attachment deleted outside while offline, when scanned, then it is left for a later scan and nothing uploads', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await laptop(shared);
    await write(on, 'A.md', 'a');
    const { itemId } = await on.notes.addAttachment({ name: 'p.png', content: new Uint8Array([1]), note: 'A.md' });
    await on.engine.sync();
    await on.raw.delete('attachments/p.png');
    shared.remote.failNext('getItem', new RemoteUnavailableError());

    // Act
    const first = await on.scan.scan();
    const second = await on.scan.scan();

    // Assert
    expect(first.trashed).toEqual([]);
    expect(second.trashed).toEqual(['attachments/p.png']);
    expect((await on.items.get(itemId))?.trashedAt).not.toBeNull();
  });

  it('given an attachment never uploaded that another app deleted, when scanned, then it is forgotten: no Trash entry, gone from the tree', async () => {
    // Arrange
    const on = await device(await sharedVault(), 'Laptop', true);
    await write(on, 'A.md', 'a');
    const { itemId } = await on.notes.addAttachment({ name: 'p.png', content: new Uint8Array([1]), note: 'A.md' });
    await on.raw.delete('attachments/p.png');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ forgotten: ['attachments/p.png'], trashed: [] });
    expect(await on.items.get(itemId)).toBeNull();
    expect(await on.notes.trashEntries()).toEqual([]);
    expect(await on.notes.links('A.md')).toEqual([]);
  });

  it('given a note another app moved and renamed, when scanned, then it is the same item at its new path and the links to it follow (UC-20)', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'Plan.md', '# Plan\nunique words\n');
    await write(on, 'Index.md', 'see [[Plan]]\n');
    await on.engine.sync();
    await on.index.idle();
    const bytes = await on.raw.read('Plan.md');
    await on.raw.delete('Plan.md');
    outside(on, 'Projects/Roadmap.md', bytes);

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report.moved).toEqual([{ from: 'Plan.md', to: 'Projects/Roadmap.md' }]);
    expect(report.added).toEqual([]);
    expect(report.trashed).toEqual([]);
    expect((await on.items.get(itemId))?.name).toBe('Projects/Roadmap.md');
    expect(decoder.decode(await on.raw.read('Index.md'))).toBe('see [[Roadmap]]\n');
    expect(await on.notes.trashEntries()).toEqual([]);
  });

  it('given a note moved and another deleted by another app, when scanned, then the deleted one still goes to the Trash with its text', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Moved.md', '# Moved\n');
    await write(on, 'Deleted.md', '# Deleted\n');
    await on.index.idle();
    await on.raw.delete('Moved.md');
    outside(on, 'Projects/Moved.md', '# Moved\n');
    await on.raw.delete('Deleted.md');

    // Act
    const report = await on.scan.scan();
    await on.notes.restore('Deleted.md');

    // Assert
    expect(report).toMatchObject({ moved: [{ from: 'Moved.md', to: 'Projects/Moved.md' }], trashed: ['Deleted.md'] });
    expect(decoder.decode(await on.raw.read('Deleted.md'))).toBe('# Deleted\n');
  });

  it('given two files gone with the same bytes and one come with them, when scanned, then it is not taken as a move: delete and new', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'A.md', 'same');
    await write(on, 'B.md', 'same');
    await on.engine.sync();
    await on.index.idle();
    await on.raw.delete('A.md');
    await on.raw.delete('B.md');
    outside(on, 'C.md', 'same');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ moved: [], added: ['C.md'], trashed: ['A.md', 'B.md'] });
  });

  it('given hidden files and folders, when scanned, then they are left out', async () => {
    // Arrange
    const on = await laptop();
    outside(on, '.obsidian/app.json', '{}');
    outside(on, '.git/HEAD', 'ref');
    outside(on, 'Notes/.draft.md', 'x');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toEqual(done({}));
    expect(await itemsOf(on)).toEqual([]);
  });

  it('given a vault kept on the device, when a file is added, then it is indexed and never uploaded', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await device(shared, 'Laptop', true);
    outside(on, 'A.md', '# A\n');

    // Act
    const report = await on.scan.scan();
    await on.engine.sync();

    // Assert
    expect(report.added).toEqual(['A.md']);
    expect(await itemsOf(on)).toEqual([{ kind: 'note', name: 'A.md', trashed: false, pending: true }]);
    expect(shared.remote.calls.filter((call) => call.method === 'putItem')).toEqual([]);
  });

  it('given a device that never synced, when files are there, then they wait for the scan after its first sync rather than become items twice (AF-01)', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await device(shared, 'Laptop');
    outside(on, 'A.md', 'a');

    // Act
    const first = await on.scan.scan();
    const reached = [...shared.remote.calls];
    await on.engine.sync();
    const second = await on.scan.scan();

    // Assert
    expect(first).toMatchObject({ waiting: ['A.md'], added: [] });
    expect(reached).toEqual([]);
    expect(second).toMatchObject({ waiting: [], added: ['A.md'] });
  });

  it('given a lost index and the remote holding the vault, when the device syncs and scans, then each file is its item again: none twice, nothing uploaded again (AF-01)', async () => {
    // Arrange
    const shared = await sharedVault();
    const first = await laptop(shared);
    await write(first, 'A.md', '# A\n');
    await write(first, 'B/C.md', '# C\n');
    await first.engine.sync();
    const again = await device(shared, 'Laptop again');
    for (const entry of await first.raw.list()) {
      again.raw.writeOutside(entry.path, await first.raw.read(entry.path));
    }
    const putsBefore = shared.remote.calls.filter((call) => call.method === 'putItem').length;

    // Act
    const before = await again.scan.scan();
    await again.engine.sync();
    const after = await again.scan.scan();
    await again.engine.sync();

    // Assert
    expect(before).toMatchObject({ added: [], waiting: ['A.md', 'B/C.md'] });
    expect(after).toMatchObject({ added: [], waiting: [] });
    expect((await again.items.all()).map((item) => item.name).sort()).toEqual(['A.md', 'B/C.md']);
    expect(shared.remote.calls.filter((call) => call.method === 'putItem').length).toBe(putsBefore);
  });

  it('given the user asks for a rebuild, when it runs, then every file is read again, the note index is rebuilt and nothing is duplicated or uploaded (AF-01, FR-NO-19)', async () => {
    // Arrange
    const shared = await sharedVault();
    const on = await laptop(shared);
    await write(on, 'A.md', '# A\nalpha\n');
    await write(on, 'B.md', '# B\nbeta\n');
    await on.engine.sync();
    await on.index.idle();
    const progress: [number, number][] = [];
    const putsBefore = shared.remote.calls.filter((call) => call.method === 'putItem').length;

    // Act
    const report = await on.scan.rebuild((count, total) => progress.push([count, total]));
    await on.engine.sync();

    // Assert
    expect(report).toEqual(done({ files: 2 }));
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect((await on.notes.search('beta')).total).toBe(1);
    expect(await itemsOf(on)).toHaveLength(2);
    expect(shared.remote.calls.filter((call) => call.method === 'putItem').length).toBe(putsBefore);
  });

  it('given an item kept in the database whose file appears at its name, when scanned, then the file is its own, not a new item (AF-01)', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'A.md', 'held');
    await on.engine.sync();
    await on.store.db.delete((await import('../storage/schema')).vaultFile);
    const unplaced = await on.items.unplaced();

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(unplaced.map((item) => item.itemId)).toEqual([itemId]);
    expect(report.added).toEqual([]);
    expect(await on.items.indexEntries()).toEqual([expect.objectContaining({ itemId, path: 'A.md' })]);
  });

  it('given a lost index and a file changed at its item name meanwhile, when scanned, then it is the same item, revised', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'A.md', 'held');
    await on.engine.sync();
    await on.store.db.delete((await import('../storage/schema')).vaultFile);
    outside(on, 'A.md', 'changed by another app');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ added: [], changed: ['A.md'] });
    expect(await itemsOf(on)).toEqual([{ kind: 'note', name: 'A.md', trashed: false, pending: true }]);
    expect((await on.items.indexEntries()).map((entry) => entry.itemId)).toEqual([itemId]);
  });

  it('given a lost index and an item whose file another app renamed meanwhile, when scanned, then the file is matched by its bytes: the same item, renamed', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'Plan.md', '# Plan\nonly here\n');
    await on.engine.sync();
    await on.store.db.delete((await import('../storage/schema')).vaultFile);
    const bytes = await on.raw.read('Plan.md');
    await on.raw.delete('Plan.md');
    outside(on, 'Roadmap.md', bytes);

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ added: [], moved: [{ from: 'Plan.md', to: 'Roadmap.md' }] });
    expect((await on.items.get(itemId))?.name).toBe('Roadmap.md');
    expect(await itemsOf(on)).toHaveLength(1);
  });

  it('given a file that cannot be read, when scanned, then it is skipped and listed with why, and leaves the list once read (AF-02)', async () => {
    // Arrange
    const on = await laptop();
    outside(on, 'Locked.md', 'secret');
    on.raw.makeUnreadable('Locked.md');

    // Act
    const first = await on.scan.scan();
    on.raw.readable('Locked.md');
    const second = await on.scan.scan();

    // Assert
    expect(first.unreadable).toEqual([{ path: 'Locked.md', reason: 'permission', since: NOW_PLUS(1000) }]);
    expect(first.added).toEqual([]);
    expect(second).toMatchObject({ unreadable: [], added: ['Locked.md'] });
    expect(await on.scan.unreadable()).toEqual([]);
  });

  it('given a changed file that cannot be read, when scanned, then it is never taken as deleted', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'A.md', 'a');
    await on.engine.sync();
    outside(on, 'A.md', 'changed');
    on.raw.makeUnreadable('A.md', new Error('busy'));

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ trashed: [], changed: [], unreadable: [{ path: 'A.md', reason: 'unknown' }] });
    expect((await on.items.summary(itemId))?.trashedAt).toBeNull();
  });

  it.each(['missing', 'unreadable', 'no-permission'] as const)(
    'given the vault folder %s as a whole, when scanned, then nothing is compared or deleted and the scan says so (AF-03)',
    async (state) => {
      // Arrange
      const on = await laptop();
      const itemId = await write(on, 'A.md', 'a');
      await on.engine.sync();
      on.raw.setFolderState(state);

      // Act
      const report = await on.scan.scan();

      // Assert
      expect(report).toMatchObject({ status: 'unavailable', folder: state, trashed: [] });
      expect((await on.items.get(itemId))?.trashedAt).toBeNull();
    },
  );

  it('given a vault folder that lists nothing while the index holds files, when scanned, then it is taken as gone, never as every file deleted (AF-03)', async () => {
    // Arrange
    const on = await laptop();
    const itemId = await write(on, 'A.md', 'a');
    await on.engine.sync();
    await on.raw.delete('A.md');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toMatchObject({ status: 'unavailable', folder: 'missing' });
    expect((await on.items.get(itemId))?.trashedAt).toBeNull();
  });

  it('given a missing folder and an empty index, when scanned, then there is nothing to compare', async () => {
    // Arrange
    const on = await laptop();
    on.raw.setFolderState('missing');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report).toEqual(done({}));
  });

  it('given a vault that is locked, or an agent device, when scanned, then nothing is read', async () => {
    // Arrange
    const on = await laptop();
    on.locked.value = true;
    outside(on, 'A.md', 'a');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report.status).toBe('locked');
    expect(await itemsOf(on)).toEqual([]);
  });

  it('given a folder item another app removed while its parent stays, when scanned, then it alone goes to the Trash', async () => {
    // Arrange
    const on = await laptop();
    await write(on, 'Trips/Lisbon.md', 'l');
    await on.notes.createFolder('Trips/Empty');
    await on.engine.sync();
    await on.raw.removeFolder('Trips/Empty');

    // Act
    const report = await on.scan.scan();

    // Assert
    expect(report.trashed).toEqual(['Trips/Empty']);
    expect((await on.items.folders()).map((folder) => folder.path)).toEqual([]);
    expect((await on.items.all()).find((item) => item.kind === FOLDER_KIND)?.trashedAt).not.toBeNull();
  });

  it('given a scan asked for while a sync runs, when both go, then the scan waits for the sync and a sync asked meanwhile waits for the scan', async () => {
    // Arrange
    const on = await laptop();
    outside(on, 'A.md', 'a');
    const order: string[] = [];

    // Act
    const syncing = on.engine.sync().then(() => order.push('sync'));
    const scanning = on.scan.scan().then(() => order.push('scan'));
    await Promise.all([syncing, scanning]);

    // Assert
    expect(order).toEqual(['sync', 'scan']);
  });
});

function NOW_PLUS(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}
