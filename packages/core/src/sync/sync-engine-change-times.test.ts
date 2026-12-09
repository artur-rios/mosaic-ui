import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { decryptItem, encryptItem } from './item-envelope';
import { signRevision } from './revision-signature';
import { SyncEngine, type ContentKeyRing } from './sync-engine';
import { RecordStoreSyncItems } from './sync-items';

// UC-38: each revision carries, encrypted, when its item's content or name last changed, so the notes changed most
// recently read the same on every device. Applying, merging and re-encrypting keep it; only a change made here takes
// this device's clock.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const PROJECT = 'a1111111-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();
const T0 = new Date('2026-12-05T10:00:00.000Z');
const MINUTE = 60_000;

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

async function vault(): Promise<Vault> {
  return {
    remote: new MemoryRemote(),
    ring: {
      keys: new Map([
        [PERSONAL, await randomKey()],
        [PROJECT, await randomKey()],
      ]),
      personalKeyId: PERSONAL,
    },
  };
}

interface Device {
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  clock: FakeClock;
  listed: AccountDevice;
  privateKey: Uint8Array;
}

/** A device of the vault with a clock of its own, as two computers have. */
async function device({ remote, ring }: Vault, name: string): Promise<Device> {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const clock = new FakeClock(T0);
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
  remote.addDevice(listed);
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve(ring),
    device: () => Promise.resolve({ id: listed.id, signingPrivateKey: keys.privateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 0,
  });
  return { engine, items, clock, listed, privateKey: keys.privateKey };
}

const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE);

async function changeTimeOnRemote({ remote, ring }: Vault, itemId: string): Promise<number | undefined> {
  const revision = await remote.getItem(itemId);
  if (revision === null) {
    throw new Error('Not on the remote.');
  }
  const key = ring.keys.get(revision.contentKeyId) ?? new Uint8Array();
  return (await decryptItem(key, itemId, revision.contentKeyId, revision.content)).changedAt;
}

describe('SyncEngine change times (UC-38)', () => {
  it('given a note saved on one device, when another device syncs later, then both hold the time it was saved, which the remote holds only encrypted', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    laptop.clock.set(at(1));
    const saved = await laptop.engine.save({ kind: 'note', name: 'Groceries.md', body: TEXT.encode('milk\n') });
    await laptop.engine.sync();
    phone.clock.set(at(30));

    // Act
    await phone.engine.sync();

    // Assert
    expect(saved.revisedAt).toEqual(at(1));
    expect((await laptop.items.get(saved.itemId))?.revisedAt).toEqual(at(1));
    expect((await phone.items.get(saved.itemId))?.revisedAt).toEqual(at(1));
    expect((await phone.items.get(saved.itemId))?.changedAt).toEqual(at(30));
    expect(await changeTimeOnRemote(shared, saved.itemId)).toBe(at(1).getTime());
  });

  it('given a note, when its text or its name changes, then it takes the time of that change', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const saved = await laptop.engine.save({ kind: 'note', name: 'a.md', body: TEXT.encode('x') });
    laptop.clock.set(at(5));

    // Act
    const edited = await laptop.engine.save({ ...saved, body: TEXT.encode('y') });
    laptop.clock.set(at(9));
    const renamed = await laptop.engine.rename(saved.itemId, 'b.md');

    // Assert
    expect(saved.revisedAt).toEqual(at(0));
    expect(edited.revisedAt).toEqual(at(5));
    expect(renamed?.revisedAt).toEqual(at(9));
  });

  it('given a note, when it is saved again as it is, put in the Trash, taken out or saved under another key, then its change time stays', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const saved = await laptop.engine.save({ kind: 'note', name: 'a.md', body: TEXT.encode('x') });
    laptop.clock.set(at(5));

    // Act
    const same = await laptop.engine.save({ ...saved, body: TEXT.encode('x') });
    const trashed = await laptop.engine.setTrashed(saved.itemId, at(5));
    const restored = await laptop.engine.setTrashed(saved.itemId, null);
    const rekeyed = await laptop.engine.save({ ...saved, body: TEXT.encode('x'), contentKeyId: PROJECT });
    await laptop.engine.sync();

    // Assert
    for (const item of [same, trashed, restored, rekeyed]) {
      expect(item?.revisedAt).toEqual(at(0));
    }
    expect(await changeTimeOnRemote(shared, saved.itemId)).toBe(at(0).getTime());
  });

  it('given two devices that changed other lines of a note, when they sync, then the merge keeps the later change time on both', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const saved = await laptop.engine.save({ kind: 'note', name: 'a.md', body: TEXT.encode('one\ntwo\nthree\n') });
    await laptop.engine.sync();
    await phone.engine.sync();
    phone.clock.set(at(10));
    await phone.engine.save({ ...saved, body: TEXT.encode('one\ntwo\nTHREE\n') });
    laptop.clock.set(at(3));
    await laptop.engine.save({ ...saved, body: TEXT.encode('ONE\ntwo\nthree\n') });
    await laptop.engine.sync();

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report.merged).toBe(1);
    for (const each of [phone, laptop]) {
      const item = await each.items.get(saved.itemId);
      expect(new TextDecoder().decode(item?.body)).toBe('ONE\ntwo\nTHREE\n');
      expect(item?.revisedAt).toEqual(at(10));
    }
  });

  it("given a device whose own change came out as the other device's text, when it merges, then it takes that revision's change time, as every device does", async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const saved = await laptop.engine.save({ kind: 'note', name: 'a.md', body: TEXT.encode('one\n') });
    await laptop.engine.sync();
    await phone.engine.sync();
    laptop.clock.set(at(3));
    await laptop.engine.save({ ...saved, body: TEXT.encode('two\n') });
    await laptop.engine.sync();
    phone.clock.set(at(10));
    await phone.engine.save({ ...saved, body: TEXT.encode('two\n') });

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.items.get(saved.itemId)).toMatchObject({ pending: false, revisedAt: at(3) });
  });

  it('given two devices that changed the same line, when they sync, then the item keeps its own change time and the conflict copy the other side’s', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const saved = await laptop.engine.save({ kind: 'note', name: 'a.md', body: TEXT.encode('one\n') });
    await laptop.engine.sync();
    await phone.engine.sync();
    laptop.clock.set(at(3));
    await laptop.engine.save({ ...saved, body: TEXT.encode('laptop\n') });
    await laptop.engine.sync();
    phone.clock.set(at(10));
    await phone.engine.save({ ...saved, body: TEXT.encode('phone\n') });

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report.conflictCopies).toBe(1);
    for (const each of [phone, laptop]) {
      const all = await each.items.all();
      const item = all.find(({ itemId }) => itemId === saved.itemId);
      const copy = all.find(({ itemId, kind }) => kind === 'note' && itemId !== saved.itemId);
      expect(new TextDecoder().decode(item?.body)).toBe('phone\n');
      expect(item?.revisedAt).toEqual(at(10));
      expect(new TextDecoder().decode(copy?.body)).toBe('laptop\n');
      expect(copy?.revisedAt).toEqual(at(3));
    }
  });

  it('given a revision from a version that wrote no change time, when downloaded, then the item has none, and its own change on this device gives it one', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const itemId = crypto.randomUUID();
    const content = await encryptItem(shared.ring.keys.get(PERSONAL) ?? new Uint8Array(), itemId, PERSONAL, {
      kind: 'note',
      name: 'old.md',
      body: TEXT.encode('x'),
    });
    const signed = { itemId, baseRevision: null, contentKeyId: PERSONAL, trashedAt: null, content };
    await shared.remote.putItem({
      ...signed,
      deviceId: laptop.listed.id,
      signature: await signRevision(laptop.privateKey, signed),
    });

    // Act
    await phone.engine.sync();
    const received = await phone.items.get(itemId);
    phone.clock.set(at(7));
    const edited = await phone.engine.save({ itemId, kind: 'note', name: 'old.md', body: TEXT.encode('y') });

    // Assert
    expect(received).not.toBeNull();
    expect(received?.revisedAt).toBeUndefined();
    expect(edited.revisedAt).toEqual(at(7));
  });

  it('given a conflict copy saved for a version made elsewhere, when given its change time, then the copy keeps it', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    laptop.clock.set(at(20));

    // Act
    const copy = await laptop.engine.saveConflictCopy({
      of: 'a.md',
      kind: 'note',
      body: TEXT.encode('other\n'),
      by: 'another app',
      revisedAt: at(2),
    });
    const now = await laptop.engine.saveConflictCopy({ of: 'b.md', kind: 'note', body: TEXT.encode('x'), by: 'Phone' });

    // Assert
    expect(copy.revisedAt).toEqual(at(2));
    expect(now.revisedAt).toEqual(at(20));
  });
});
