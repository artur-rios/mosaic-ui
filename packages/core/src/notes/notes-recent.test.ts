import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import type { RecordStore } from '../storage/record-store';
import { syncItem } from '../storage/schema';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { SyncEngine, type ContentKeyRing } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { randomKey } from '../vault/vault-crypto';
import { Notes } from './notes';
import { RECENT_NOTES } from './recent-notes';

// UC-38, FR-TD-07: the notes changed most recently on any device, newest first, the same on every device, the pinned
// ones left out.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Vault {
  remote: MemoryRemote;
  ring: ContentKeyRing;
  clock: FakeClock;
}

interface Device {
  remote: MemoryRemote;
  notes: Notes;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  store: RecordStore;
  vault: MemoryVaultStore;
  clock: FakeClock;
}

async function sharedVault(): Promise<Vault> {
  return {
    remote: new MemoryRemote(),
    ring: { keys: new Map([[PERSONAL, await randomKey()]]), personalKeyId: PERSONAL },
    clock: new FakeClock(new Date('2026-12-05T10:00:00.000Z')),
  };
}

/** A device of `shared`, with a clock of its own that starts at the vault's. */
async function device(shared: Vault, name: string, options: { locked?: boolean } = {}): Promise<Device> {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const clock = new FakeClock(shared.clock.now());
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
  const vault = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault, clock });
  const engine = new SyncEngine({
    remote: () => shared.remote,
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve(options.locked === true ? null : shared.ring),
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
    clock,
  });
  return { remote: shared.remote, notes, engine, items, store, vault, clock };
}

async function laptopAndPhone(): Promise<[Device, Device]> {
  const shared = await sharedVault();
  return [await device(shared, 'Laptop'), await device(shared, 'Phone')];
}

const MINUTE = 60_000;

/** Writes `text` into the note at `path` on `on` at `minute` minutes past the vault's start, creating it when missing. */
async function write(on: Device, path: string, text: string, minute: number): Promise<void> {
  on.clock.set(new Date(Date.parse('2026-12-05T10:00:00.000Z') + minute * MINUTE));
  if ((await on.vault.stat(path)) === null) {
    const slash = path.lastIndexOf('/');
    await on.notes.create({ name: path.slice(slash + 1, -3), folder: slash === -1 ? '' : path.slice(0, slash) });
  }
  const { document } = await on.notes.open(path);
  await on.notes.save({ path, base: document, next: document.withText(text) });
}

async function recentPaths(on: Device): Promise<string[]> {
  return (await on.notes.recentNotes()).map((note) => note.path);
}

describe('Notes recent notes (UC-38)', () => {
  it('given more notes than the dashboard lists, when the recent notes are read, then the 8 changed last come, newest first, with their titles and change times', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    for (let n = 1; n <= 10; n += 1) {
      await write(laptop, `Note ${String(n)}.md`, `text ${String(n)}`, n);
    }
    await write(laptop, 'Work/Note 3.md', 'again', 20);

    // Act
    const recent = await laptop.notes.recentNotes();

    // Assert
    expect(RECENT_NOTES).toBe(8);
    expect(recent.map((note) => note.path)).toEqual([
      'Work/Note 3.md',
      'Note 10.md',
      'Note 9.md',
      'Note 8.md',
      'Note 7.md',
      'Note 6.md',
      'Note 5.md',
      'Note 4.md',
    ]);
    expect(recent[0]).toEqual({
      itemId: await laptop.items.itemAt('Work/Note 3.md'),
      path: 'Work/Note 3.md',
      title: 'Note 3',
      changedAt: new Date('2026-12-05T10:20:00.000Z'),
    });
  });

  it('given pinned notes, when the recent notes are read, then they are left out and the next ones take their place', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    for (let n = 1; n <= 9; n += 1) {
      await write(laptop, `Note ${String(n)}.md`, `text ${String(n)}`, n);
    }
    await laptop.notes.togglePin('Note 9.md');

    // Act
    const recent = await recentPaths(laptop);

    // Assert
    expect(recent).toEqual([
      'Note 8.md',
      'Note 7.md',
      'Note 6.md',
      'Note 5.md',
      'Note 4.md',
      'Note 3.md',
      'Note 2.md',
      'Note 1.md',
    ]);
  });

  it('given notes in the Trash, drawings, attachments and hidden files, when the recent notes are read, then only the notes in the vault folder come', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await write(laptop, 'Kept.md', 'kept', 1);
    await write(laptop, 'Deleted.md', 'gone', 2);
    await laptop.notes.trash('Deleted.md');
    laptop.clock.set(new Date('2026-12-05T10:03:00.000Z'));
    await laptop.notes.createDrawing({ name: 'Plan', folder: '' });
    await laptop.engine.save({ kind: 'attachment', name: 'photo.png', body: new Uint8Array([1, 2]) });
    await laptop.engine.save({ kind: 'note', name: '.hidden/Secret.md', body: encoder.encode('x') });

    // Act
    const recent = await recentPaths(laptop);

    // Assert
    expect(recent).toEqual(['Kept.md']);
  });

  it('given a note another app removed from the vault folder, when the recent notes are read, then it is not among them', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await write(laptop, 'Kept.md', 'kept', 1);
    await write(laptop, 'Removed.md', 'removed', 2);
    await laptop.vault.delete('Removed.md');

    // Act
    const recent = await recentPaths(laptop);

    // Assert
    expect(recent).toEqual(['Kept.md']);
  });

  it('given notes changed on two devices, when each syncs at its own time, then both list them in the order they were changed', async () => {
    // Arrange
    const [laptop, phone] = await laptopAndPhone();
    await write(laptop, 'Early.md', 'early', 1);
    await write(laptop, 'Late.md', 'late', 5);
    await laptop.engine.sync();
    await phone.engine.sync();
    await write(phone, 'Middle.md', 'middle', 3);
    await phone.engine.sync();
    laptop.clock.set(new Date('2026-12-05T11:00:00.000Z'));

    // Act
    await laptop.engine.sync();

    // Assert
    expect(await recentPaths(laptop)).toEqual(['Late.md', 'Middle.md', 'Early.md']);
    expect(await recentPaths(phone)).toEqual(['Late.md', 'Middle.md', 'Early.md']);
  });

  it('given a note whose revision carried no change time, when the recent notes are read, then it is placed by when it last changed on this device', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await write(laptop, 'Older.md', 'a', 1);
    await write(laptop, 'Newer.md', 'b', 5);
    const older = (await laptop.items.itemAt('Older.md')) ?? '';
    await laptop.store.db
      .update(syncItem)
      .set({ revisedAt: null, changedAt: Date.parse('2026-12-05T10:09:00.000Z') })
      .where(eq(syncItem.itemId, older));

    // Act
    const recent = await recentPaths(laptop);

    // Assert
    expect(recent).toEqual(['Older.md', 'Newer.md']);
  });

  it('given notes changed at the same time, when the recent notes are read, then they come by path', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await write(laptop, 'b.md', 'b', 1);
    await write(laptop, 'a.md', 'a', 1);

    // Act
    const recent = await recentPaths(laptop);

    // Assert
    expect(recent).toEqual(['a.md', 'b.md']);
  });

  it('given a limit, when the recent notes are read, then no more than it come', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await write(laptop, 'a.md', 'a', 1);
    await write(laptop, 'b.md', 'b', 2);

    // Act
    const recent = await laptop.notes.recentNotes(1);

    // Assert
    expect(recent.map((note) => note.path)).toEqual(['b.md']);
  });
});

describe('Notes listed (FR-CL-02, UC-70)', () => {
  it('given notes in folders, one in the Trash, a drawing, an attachment and a hidden note, when the notes are listed, then the notes in the vault folder come by path, each with its item and title', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await write(laptop, 'Work/Plan.md', 'plan', 1);
    await write(laptop, 'Index.md', 'index', 2);
    await write(laptop, 'Deleted.md', 'gone', 3);
    await laptop.notes.trash('Deleted.md');
    await laptop.notes.createDrawing({ name: 'Plan', folder: '' });
    await laptop.engine.save({ kind: 'attachment', name: 'photo.png', body: new Uint8Array([1, 2]) });
    await laptop.engine.save({ kind: 'note', name: '.hidden/Secret.md', body: encoder.encode('x') });

    // Act
    const listed = await laptop.notes.notes();

    // Assert
    expect(listed).toEqual([
      { path: 'Index.md', itemId: await laptop.items.itemAt('Index.md'), title: 'Index' },
      { path: 'Work/Plan.md', itemId: await laptop.items.itemAt('Work/Plan.md'), title: 'Plan' },
    ]);
  });
});
