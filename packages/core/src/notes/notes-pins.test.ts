import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import { VaultLockedError } from '../pairing/errors';
import type { RecordStore } from '../storage/record-store';
import { syncItem } from '../storage/schema';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { SyncEngine, type ContentKeyRing } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { randomKey } from '../vault/vault-crypto';
import { EntryNotFoundError } from './organize';
import { Notes } from './notes';
import { NotANoteError, PIN_KIND, readPinRecord } from './pins';

// UC-24, FR-NO-18: a note's pin is a record of its own that follows the note and syncs to every device.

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

async function pins(on: Device) {
  return (await on.items.ofKind(PIN_KIND)).map((item) => ({
    itemId: item.itemId,
    trashed: item.trashedAt !== null,
    pending: item.pending,
    ...readPinRecord(item.body),
  }));
}

async function pinnedPaths(on: Device): Promise<string[]> {
  return (await on.notes.pinnedNotes()).map((note) => note.path);
}

/** Puts the note at `path` in the Trash, as deleting it does (UC-50). */
async function trash(on: Device, path: string): Promise<void> {
  const itemId = (await on.items.itemAt(path)) ?? '';
  const item = await on.items.get(itemId);
  await on.engine.save({
    itemId,
    kind: 'note',
    name: path,
    body: item?.body ?? new Uint8Array(),
    trashedAt: on.clock.now(),
  });
}

describe('Notes pins (UC-24)', () => {
  it('given a note, when pinned, then a pin record of its item waits to upload and the note is among the pinned notes (main flow)', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    const { itemId } = await laptop.notes.create({ name: 'Plan', folder: 'Work' });

    // Act
    const change = await laptop.notes.togglePin('Work/Plan.md');

    // Assert
    expect(change).toEqual({ itemId, path: 'Work/Plan.md', pinned: true, changed: true });
    expect(await laptop.notes.isPinned('Work/Plan.md')).toBe(true);
    expect(await laptop.notes.pinnedNotes()).toEqual([{ itemId, path: 'Work/Plan.md', title: 'Plan' }]);
    const [record] = await laptop.items.ofKind(PIN_KIND);
    expect(record).toMatchObject({ kind: PIN_KIND, name: 'pin', contentKeyId: PERSONAL, pending: true });
    expect(readPinRecord(record?.body ?? new Uint8Array())).toEqual({
      note: itemId,
      pinned: true,
      at: laptop.clock.now().getTime(),
    });
  });

  it('given a pinned note, when the pin action runs again, then it unpins it on the same record (AF-01)', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.togglePin('Plan.md');
    laptop.clock.advance(1_000);

    // Act
    const change = await laptop.notes.togglePin('Plan.md');

    // Assert
    expect(change).toMatchObject({ pinned: false, changed: true });
    expect(await laptop.notes.isPinned('Plan.md')).toBe(false);
    expect(await laptop.notes.pinnedNotes()).toEqual([]);
    expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, trashed: false })]);
  });

  it('given a pinned note and one not pinned, when each is set to what it already is, then nothing is saved', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.create({ name: 'Idea', folder: '' });
    await laptop.notes.setPinned('Plan.md', true);
    const before = await pins(laptop);

    // Act
    const pinnedAgain = await laptop.notes.setPinned('Plan.md', true);
    const unpinnedAgain = await laptop.notes.setPinned('Idea.md', false);

    // Assert
    expect(pinnedAgain).toMatchObject({ pinned: true, changed: false });
    expect(unpinnedAgain).toMatchObject({ pinned: false, changed: false });
    expect(await pins(laptop)).toEqual(before);
  });

  it('given a note pinned on one device, when both sync, then the other lists it at its path and the remote holds no note identifier in the clear', async () => {
    // Arrange
    const [laptop, phone] = await laptopAndPhone();
    const { itemId } = await laptop.notes.create({ name: 'Plan', folder: 'Work' });
    await laptop.notes.togglePin('Work/Plan.md');

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(await phone.notes.pinnedNotes()).toEqual([{ itemId, path: 'Work/Plan.md', title: 'Plan' }]);
    expect(await pins(laptop)).toEqual([expect.objectContaining({ pending: false })]);
    const [record] = await laptop.items.ofKind(PIN_KIND);
    expect((await phone.items.ofKind(PIN_KIND)).map((item) => item.itemId)).toEqual([record?.itemId]);
    for (const change of (await laptop.remote.listChanges(null)).changes) {
      const revision = await laptop.remote.getItem(change.itemId);
      expect(new TextDecoder('latin1').decode(revision?.content)).not.toContain(itemId);
    }
  });

  it('given a pinned note, when it is renamed and moved, then it stays pinned at its new path on both devices', async () => {
    // Arrange
    const [laptop, phone] = await laptopAndPhone();
    const { itemId } = await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.togglePin('Plan.md');
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    await laptop.notes.rename('Plan.md', 'Roadmap');
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.notes.move('Roadmap.md', 'Work');
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await laptop.notes.pinnedNotes()).toEqual([{ itemId, path: 'Work/Roadmap.md', title: 'Roadmap' }]);
    expect(await phone.notes.pinnedNotes()).toEqual([{ itemId, path: 'Work/Roadmap.md', title: 'Roadmap' }]);
    expect(await phone.notes.isPinned('Work/Roadmap.md')).toBe(true);
    expect(await pins(laptop)).toHaveLength(1);
  });

  it('given a pinned note, when another device edits it, then it stays pinned and its pin is not uploaded again', async () => {
    // Arrange
    const [laptop, phone] = await laptopAndPhone();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.togglePin('Plan.md');
    await laptop.engine.sync();
    await phone.engine.sync();
    const opened = await phone.notes.open('Plan.md');

    // Act
    await phone.notes.save({ path: 'Plan.md', base: opened.document, next: opened.document.withText('# Plan\n') });
    await phone.engine.sync();
    const pulled = await laptop.engine.sync();

    // Assert
    expect(pulled.pulled).toBe(1);
    expect(await laptop.notes.read('Plan.md')).toBe('# Plan\n');
    expect(await laptop.notes.isPinned('Plan.md')).toBe(true);
    expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: true, pending: false })]);
  });

  it('given two devices that pin a note before either syncs, when both sync, then it is pinned on both, and an unpin on one unpins it on both', async () => {
    // Arrange
    const [laptop, phone] = await laptopAndPhone();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.notes.togglePin('Plan.md');
    phone.clock.advance(1_000);
    await phone.notes.togglePin('Plan.md');

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();
    const bothPinned = [await laptop.notes.isPinned('Plan.md'), await phone.notes.isPinned('Plan.md')];
    laptop.clock.advance(5_000);
    await laptop.notes.togglePin('Plan.md');
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(bothPinned).toEqual([true, true]);
    expect(await pins(laptop)).toHaveLength(2);
    expect(await laptop.notes.isPinned('Plan.md')).toBe(false);
    expect(await phone.notes.isPinned('Plan.md')).toBe(false);
  });

  it.each([
    ['the pin made later', 2_000, true],
    ['the unpin made later', 500, false],
  ])(
    'given one device unpinning a note while another pins it anew, when both sync, then %s wins on both',
    async (_case, phoneDelay, pinned) => {
      // Arrange: both pinned the note at once, so it has two records; the laptop sees only its own when it unpins.
      const [laptop, phone] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.engine.sync();
      await phone.engine.sync();
      await laptop.notes.togglePin('Plan.md');
      laptop.clock.advance(1_000);
      await laptop.notes.togglePin('Plan.md');
      phone.clock.advance(phoneDelay);
      await phone.notes.togglePin('Plan.md');

      // Act
      await phone.engine.sync();
      await laptop.engine.sync();
      await phone.engine.sync();

      // Assert
      expect(await laptop.notes.isPinned('Plan.md')).toBe(pinned);
      expect(await phone.notes.isPinned('Plan.md')).toBe(pinned);
    },
  );

  it('given a pinned note both devices unpin before either syncs, when both sync, then the record merges field by field and stays unpinned', async () => {
    // Arrange
    const [laptop, phone] = await laptopAndPhone();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.togglePin('Plan.md');
    await laptop.engine.sync();
    await phone.engine.sync();
    laptop.clock.advance(1_000);
    phone.clock.advance(2_000);
    await laptop.notes.togglePin('Plan.md');
    await phone.notes.togglePin('Plan.md');

    // Act
    await laptop.engine.sync();
    const phoneSync = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(phoneSync.merged).toBe(1);
    expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, pending: false })]);
    expect(await pins(phone)).toEqual(await pins(laptop));
  });

  it('given a pinned record changed on a device whose clock is behind, when unpinned there, then the unpin still counts as the later change', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.togglePin('Plan.md');
    const pinnedAt = laptop.clock.now().getTime();
    laptop.clock.advance(-60_000);

    // Act
    await laptop.notes.togglePin('Plan.md');

    // Assert
    expect(await laptop.notes.isPinned('Plan.md')).toBe(false);
    expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, at: pinnedAt + 1 })]);
  });

  it('given pinned notes in folders, when listed, then they come by title without case, then by path', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    for (const [name, folder] of [
      ['zebra', ''],
      ['Plan', 'Work'],
      ['apple', ''],
      ['Plan', ''],
      ['Not pinned', ''],
    ] as const) {
      await laptop.notes.create({ name, folder });
    }
    for (const path of ['zebra.md', 'Work/Plan.md', 'apple.md', 'Plan.md']) {
      await laptop.notes.togglePin(path);
    }

    // Act
    const listed = await pinnedPaths(laptop);

    // Assert
    expect(listed).toEqual(['apple.md', 'Plan.md', 'Work/Plan.md', 'zebra.md']);
  });

  it('given a note another app wrote, when pinned, then it becomes an item where it is and is pinned', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await laptop.vault.write('From elsewhere.md', encoder.encode('text\n'));

    // Act
    const change = await laptop.notes.togglePin('From elsewhere.md');

    // Assert
    expect(change.itemId).toBe(await laptop.items.itemAt('From elsewhere.md'));
    expect(await laptop.notes.read('From elsewhere.md')).toBe('text\n');
    expect(await pinnedPaths(laptop)).toEqual(['From elsewhere.md']);
  });

  it('given a file that is not a note, or nothing at a path, when pinned, then it is refused', async () => {
    // Arrange
    const [laptop] = await laptopAndPhone();
    await laptop.vault.write('photo.png', new Uint8Array([1]));

    // Act
    const notANote = laptop.notes.togglePin('photo.png');
    const missing = laptop.notes.togglePin('Gone.md');

    // Assert
    await expect(notANote).rejects.toBeInstanceOf(NotANoteError);
    await expect(missing).rejects.toBeInstanceOf(EntryNotFoundError);
    expect(await pins(laptop)).toEqual([]);
  });

  it('given a locked vault, when a note is pinned, then it is refused and nothing is saved', async () => {
    // Arrange
    const shared = await sharedVault();
    const locked = await device(shared, 'Locked', { locked: true });
    await locked.vault.write('Plan.md', encoder.encode(''));

    // Act
    const pinning = locked.notes.togglePin('Plan.md');

    // Assert
    await expect(pinning).rejects.toBeInstanceOf(VaultLockedError);
    expect(await pins(locked)).toEqual([]);
  });

  describe('AF-02: a pinned note deleted', () => {
    it('given a pinned note put in the Trash, when the pins are listed and reconciled, then it is gone from them and its record unpinned and trashed', async () => {
      // Arrange
      const [laptop] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      await trash(laptop, 'Plan.md');

      // Act
      const listed = await pinnedPaths(laptop);
      const released = await laptop.notes.reconcilePins();

      // Assert
      expect(listed).toEqual([]);
      expect(released).toBe(1);
      expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, trashed: true, pending: true })]);
    });

    it('given a pinned note another device put in the Trash, when the deletion arrives by sync, then it leaves the pins of every device', async () => {
      // Arrange
      const [laptop, phone] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      await laptop.engine.sync();
      await phone.engine.sync();
      await trash(phone, 'Plan.md');
      await phone.notes.reconcilePins();

      // Act
      await phone.engine.sync();
      await laptop.engine.sync();
      const listed = await pinnedPaths(laptop);
      const released = await laptop.notes.reconcilePins();

      // Assert
      expect(listed).toEqual([]);
      expect(released).toBe(0);
      expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, trashed: true, pending: false })]);
    });

    it('given a pinned note whose deletion arrived before its pin was released, when reconciled there, then this device releases it', async () => {
      // Arrange
      const [laptop, phone] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      await laptop.engine.sync();
      await phone.engine.sync();
      await trash(phone, 'Plan.md');
      await phone.engine.sync();
      await laptop.engine.sync();

      // Act
      const released = await laptop.notes.reconcilePins();
      await laptop.engine.sync();
      await phone.engine.sync();

      // Assert
      expect(released).toBe(1);
      expect(await pins(phone)).toEqual([expect.objectContaining({ pinned: false, trashed: true })]);
    });

    it('given a pinned note another app deleted from the vault folder, when the pins are listed and reconciled, then its pin is removed', async () => {
      // Arrange
      const [laptop] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: 'Work' });
      await laptop.notes.togglePin('Work/Plan.md');
      await laptop.vault.delete('Work/Plan.md');

      // Act
      const listed = await pinnedPaths(laptop);
      const released = await laptop.notes.reconcilePins();

      // Assert
      expect(listed).toEqual([]);
      expect(released).toBe(1);
      expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, trashed: true })]);
    });

    it('given a pinned note in the middle of a rename in case only, its file under a name of passage, when reconciled, then the pin is kept', async () => {
      // Arrange: the record took the new name and the file went by a temporary one, the index not following yet.
      const [laptop] = await laptopAndPhone();
      const { itemId } = await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      await laptop.store.db.update(syncItem).set({ name: 'plan.md' }).where(eq(syncItem.itemId, itemId));
      await laptop.vault.move('Plan.md', '.mosaic-tmp-0123456789abcdef');

      // Act
      const released = await laptop.notes.reconcilePins();

      // Assert
      expect(released).toBe(0);
      expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: true, trashed: false })]);
    });

    it('given a pin whose note has not arrived yet, or is still in the vault folder, when reconciled, then the pin is kept', async () => {
      // Arrange
      const [laptop, phone] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      await laptop.engine.sync();
      // The phone holds only the pin, as when a change feed brings it before its note.
      for (const record of await laptop.items.ofKind(PIN_KIND)) {
        await phone.items.put(record);
      }

      // Act
      const releasedThere = await phone.notes.reconcilePins();
      const releasedHere = await laptop.notes.reconcilePins();

      // Assert
      expect(releasedThere).toBe(0);
      expect(releasedHere).toBe(0);
      expect(await pins(phone)).toEqual([expect.objectContaining({ pinned: true, trashed: false })]);
      expect(await laptop.notes.isPinned('Plan.md')).toBe(true);
    });

    it('given a note unpinned and then put in the Trash, when reconciled, then its record goes to the Trash with nothing counted', async () => {
      // Arrange
      const [laptop] = await laptopAndPhone();
      await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      laptop.clock.advance(1_000);
      await laptop.notes.togglePin('Plan.md');
      await trash(laptop, 'Plan.md');

      // Act
      const released = await laptop.notes.reconcilePins();

      // Assert
      expect(released).toBe(0);
      expect(await pins(laptop)).toEqual([expect.objectContaining({ pinned: false, trashed: true })]);
    });

    it('given a pinned note released after its deletion, when the note comes back from the Trash, then it is not pinned', async () => {
      // Arrange
      const [laptop] = await laptopAndPhone();
      const { itemId } = await laptop.notes.create({ name: 'Plan', folder: '' });
      await laptop.notes.togglePin('Plan.md');
      await trash(laptop, 'Plan.md');
      await laptop.notes.reconcilePins();
      const trashed = await laptop.items.get(itemId);

      // Act
      await laptop.engine.save({
        itemId,
        kind: 'note',
        name: 'Plan.md',
        body: trashed?.body ?? new Uint8Array(),
        trashedAt: null,
      });

      // Assert
      expect(await laptop.notes.isPinned('Plan.md')).toBe(false);
      expect(await pinnedPaths(laptop)).toEqual([]);
      const change = await laptop.notes.togglePin('Plan.md');
      expect(change.pinned).toBe(true);
      expect((await pins(laptop)).filter((pin) => !pin.trashed)).toHaveLength(1);
    });
  });
});
