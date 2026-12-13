import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import type { AccountDevice } from '../devices/devices';
import { createDeviceVault, LocalDeviceStore } from '../keeping/device-vault';
import { QuotaExceededError } from '../remotes/errors';
import { verifyRevision } from '../sync/revision-signature';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { storedKeyRing, storedSigningDevice } from '../sync/sync-sources';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { sampleVault } from '../testing/sample-vault';
import { unlockedVault } from '../testing/unlocked-vault';
import { randomKey } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import {
  MoveItemTooLargeError,
  MoveOverQuotaError,
  MovePassphraseRequiredError,
  VaultExistsThereError,
} from './errors';
import { joinMovedVault, joinsWithHeldKeys, keepMovedVaultCopy } from './follow-move';
import { MovedVaultRecord, MoveRecords } from './move-records';
import { VaultMover, type MoveSource, type MoveTarget } from './vault-mover';

const TEXT = new TextEncoder();
const NEW_SERVER = 'https://mosaic.example.org';
const OLD_SERVER = 'https://old.example.org';
const LIMITS = { opsLimit: 1, memLimit: 8192 };

const closers: (() => void)[] = [];

function defined<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new Error('Expected a value.');
  }
  return value;
}

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, name: string, signingPublicKey: Uint8Array, current = false): AccountDevice {
  return {
    id,
    name,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: new Date(0),
    lastActiveAt: new Date(0),
    current,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A full device of a vault on `remote` (null: kept on the device), with its own records and secure storage. */
async function device(remote: MemoryRemote | null, name: string, storage = new MemorySecureStorage()) {
  const clock = new FakeClock(new Date('2026-12-13T10:00:00.000Z'));
  const own = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  if (remote !== null) {
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: id,
      accessToken: 'a',
      accessTokenExpiresAt: '2030-01-01T00:00:00Z',
      renewalToken: 'r',
      renewalTokenExpiresAt: '2030-01-01T00:00:00Z',
    });
    remote.addDevice(listed(id, name, own.signingPublicKey, true));
  }
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const moved = vi.fn();
  const engine = new SyncEngine({
    remote: () => {
      if (remote === null) {
        throw new Error('Kept on the device.');
      }
      return remote;
    },
    keptOnDevice: remote === null,
    onMoved: moved,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const mover = new VaultMover({
    engine,
    items: () => Promise.resolve(items),
    store: () => Promise.resolve(store),
    storage: () => Promise.resolve(storage),
    limits: LIMITS,
  });
  return { id, own, storage, store, items, engine, mover, moved, clock };
}

/** A vault on a server, synced by `laptop` with two notes, and a new server signed in to under a new identifier. */
async function serverVault() {
  const { keys, remote: old } = await unlockedVault();
  const laptop = await device(old, 'Laptop');
  await new VaultKeyStore(laptop.storage).save(keys);
  await laptop.engine.save({ kind: 'note', name: 'Plans.md', body: TEXT.encode('# Plans\n') });
  await laptop.engine.save({ kind: 'note', name: 'Ideas.md', body: TEXT.encode('# Ideas\n') });
  await laptop.engine.sync();
  const target = new MemoryRemote();
  const newId = crypto.randomUUID();
  const adopt = vi.fn(() => Promise.resolve());
  const forget = vi.fn(() => Promise.resolve());
  const end = vi.fn(() => Promise.resolve());
  const source: MoveSource = { kind: 'server', address: OLD_SERVER, remote: old, end };
  const to: Extract<MoveTarget, { kind: 'server' }> = {
    kind: 'server',
    address: NEW_SERVER,
    remote: target,
    device: { id: newId, signingPrivateKey: laptop.own.signingPrivateKey },
    adopt,
    forget,
  };
  target.addDevice(listed(newId, 'Laptop', laptop.own.signingPublicKey, true));
  return { keys, old, laptop, target, newId, source, to, adopt, forget, end };
}

/** The new server refuses the second item sent, as a full quota would: the move stops midway. */
function failSecondUpload(target: MemoryRemote): void {
  const put = target.putItem.bind(target);
  let sent = 0;
  vi.spyOn(target, 'putItem').mockImplementation((upload) => {
    sent += 1;
    return sent === 2 ? Promise.reject(new QuotaExceededError(0, 0, false)) : put(upload);
  });
}

describe('VaultMover, from a server to another server (UC-55)', () => {
  it('given a synced vault, when it is moved, then every item is on the new server signed again, the move is recorded and this device switched over', async () => {
    // Arrange
    const { old, laptop, target, newId, source, to, adopt, end } = await serverVault();
    const progress: string[] = [];

    // Act
    const done = await laptop.mover.move(source, to, ({ done: n, total }) =>
      progress.push(`${String(n)} of ${String(total)}`),
    );

    // Assert
    expect(done).toEqual({ keeping: { kind: 'server', url: NEW_SERVER }, items: 2 });
    expect(target.itemCount).toBe(2);
    expect(old.moved).toMatchObject({ kind: 'Server', address: NEW_SERVER });
    const uploaded = target.calls.filter((call) => call.method === 'putItem').map((call) => call.args[0]);
    for (const upload of uploaded as { deviceId: string; baseRevision: string | null }[]) {
      expect(upload.deviceId).toBe(newId);
      expect(upload.baseRevision).toBeNull();
    }
    const first = defined(await target.getItem((uploaded[0] as { itemId: string }).itemId));
    expect(await verifyRevision(laptop.own.signingPublicKey, first, first.signature)).toBe(true);
    const held = await laptop.items.all();
    expect(held.every((item) => !item.pending && item.revision !== null)).toBe(true);
    expect(await laptop.items.cursor()).toBeNull();
    expect(progress).toContain('2 of 2');
    expect(adopt).toHaveBeenCalledOnce();
    expect(end).toHaveBeenCalledOnce();
    expect(await new MoveRecords(laptop.store).load()).toBeNull();
  });

  it("given the old server's devices, when the vault is moved, then the new server carries them as former devices, by their names there", async () => {
    // Arrange
    const { laptop, target, source, to } = await serverVault();

    // Act
    await laptop.mover.move(source, to);

    // Assert
    const former = (await target.listDevices()).removedSigners.filter((signer) => signer.former === true);
    expect(former).toEqual([expect.objectContaining({ id: laptop.id, name: 'Laptop', removedAtRevision: 0 })]);
    expect(await target.getEnvelopes()).toEqual(await source.remote.getEnvelopes());
  });

  it('given the old server, when the move is recorded, then its feed answers the move, which another device finds, keeps and stops at', async () => {
    // Arrange
    const { old, laptop, keys, source, to } = await serverVault();
    const phone = await device(old, 'Phone');
    await new VaultKeyStore(phone.storage).save(keys);
    await phone.engine.sync();

    // Act
    await laptop.mover.move(source, to);
    const report = await phone.engine.sync();
    const again = await phone.engine.sync();

    // Assert
    expect(report.state.status).toBe('moved');
    expect(report.state.moved).toMatchObject({ kind: 'Server', address: NEW_SERVER });
    expect(phone.moved).toHaveBeenCalledOnce();
    expect(again.state.status).toBe('moved');
    expect((await phone.items.all()).map((item) => item.name).sort()).toEqual(['Ideas.md', 'Plans.md']);
  });

  it('given the new account holds a vault already, when the vault is moved, then it is refused before anything is sent (AF-01)', async () => {
    // Arrange
    const { laptop, target, source, to } = await serverVault();
    await target.createVault(sampleVault(7));

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(VaultExistsThereError);
    expect(target.itemCount).toBe(0);
  });

  it("given a vault over the new account's quota, when it is moved, then it says by how much and stops before recording (AF-03)", async () => {
    // Arrange
    const { old, laptop, target, source, to } = await serverVault();
    target.quota = { quotaBytes: 100, itemBytes: null };

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(MoveOverQuotaError);
    await expect(moving).rejects.toThrow(/more than that account has room for/);
    expect(target.hasVault).toBe(false);
    expect(old.moved).toBeNull();
  });

  it("given an item over the new server's item limit, when the vault is moved, then the item is named (AF-03)", async () => {
    // Arrange
    const { laptop, target, source, to } = await serverVault();
    target.quota = { quotaBytes: null, itemBytes: 10 };

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(MoveItemTooLargeError);
  });

  it('given a move interrupted midway, when it is started again, then it goes on from where it stopped, sending no item twice (AF-02)', async () => {
    // Arrange
    const { old, laptop, target, source, to } = await serverVault();
    failSecondUpload(target);
    const first = laptop.mover.move(source, to).catch((error: unknown) => error);
    expect(await first).toBeInstanceOf(QuotaExceededError);
    expect(old.moved).toBeNull();
    expect(await laptop.mover.underWay()).toMatchObject({ destination: { kind: 'server', address: NEW_SERVER } });
    target.calls.splice(0);

    // Act
    await laptop.mover.move(source, to);

    // Assert
    expect(target.calls.filter((call) => call.method === 'createVault')).toHaveLength(0);
    expect(target.calls.filter((call) => call.method === 'putItem')).toHaveLength(1);
    expect(target.itemCount).toBe(2);
  });

  it('given a move under way, when it is cancelled, then it says what stays there and the vault stays where it was', async () => {
    // Arrange
    const { old, laptop, target, source, to, forget } = await serverVault();
    failSecondUpload(target);
    await laptop.mover.move(source, to).catch(() => undefined);

    // Act
    const cancelled = await laptop.mover.cancel(to);

    // Assert
    expect(cancelled).toEqual({ address: NEW_SERVER, items: 1, resumable: true });
    expect(forget).toHaveBeenCalledOnce();
    expect(old.moved).toBeNull();
    expect(await laptop.mover.underWay()).toBeNull();
    expect((await laptop.engine.sync()).state.status).toBe('synced');
  });

  it('given a change saved while the items went up, when the move ends, then it waits to upload to the new server', async () => {
    // Arrange
    const { laptop, source, to } = await serverVault();
    const [plans] = (await laptop.items.all()).filter((item) => item.name === 'Plans.md');
    let saved = false;

    // Act
    await laptop.mover.move(source, to, ({ done }) => {
      if (done === 1 && !saved) {
        saved = true;
        void laptop.engine.save({
          itemId: defined(plans).itemId,
          kind: 'note',
          name: 'Plans.md',
          body: TEXT.encode('# Later\n'),
        });
      }
    });

    // Assert
    const now = defined(await laptop.items.get(defined(plans).itemId));
    expect(new TextDecoder().decode(now.body)).toBe('# Later\n');
  });
});

describe('VaultMover, from a vault kept on the device to a server (UC-55)', () => {
  async function deviceOnly() {
    const storage = new MemorySecureStorage();
    const { deviceId } = await createDeviceVault(storage);
    const laptop = await device(null, 'Laptop', storage);
    await laptop.engine.save({ kind: 'note', name: 'Plans.md', body: TEXT.encode('# Plans\n') });
    const target = new MemoryRemote();
    const newId = crypto.randomUUID();
    const source: MoveSource = { kind: 'device', deviceId, deviceName: 'Laptop' };
    const to: MoveTarget = {
      kind: 'server',
      address: NEW_SERVER,
      remote: target,
      device: { id: newId, signingPrivateKey: laptop.own.signingPrivateKey },
      adopt: () => Promise.resolve(),
      forget: () => Promise.resolve(),
    };
    return { storage, deviceId, laptop, target, source, to };
  }

  it('given no passphrase chosen, when the vault is moved, then it asks for one', async () => {
    // Arrange
    const { laptop, source, to } = await deviceOnly();

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(MovePassphraseRequiredError);
  });

  it('given a passphrase, when the vault is moved, then its own keys are wrapped there, nothing re-encrypted, and this device carried as a former device', async () => {
    // Arrange
    const { storage, deviceId, laptop, target, source, to } = await deviceOnly();
    const keys = defined(await new VaultKeyStore(storage).load());

    // Act
    const recoveryKey = await laptop.mover.prepareKeys(source, 'correct horse battery', 'correct horse battery');
    await laptop.mover.move(source, to);

    // Assert
    expect(recoveryKey).toMatch(/\S/);
    expect((await target.listContentKeys()).map((key) => key.keyId)).toEqual([keys.personalKeyId]);
    const former = (await target.listDevices()).removedSigners;
    expect(former).toEqual([expect.objectContaining({ id: deviceId, name: 'Laptop', former: true })]);
    expect(target.itemCount).toBe(1);
    expect(await new LocalDeviceStore(storage).load()).toBeNull();
  });
});

describe('VaultMover, from a server to this device (UC-55 AF-05)', () => {
  it('given a vault on a server, when it is moved to this device, then the server keeps the record and the device keeps the vault under its identifier', async () => {
    // Arrange
    const { old, laptop, source, end } = await serverVault();

    // Act
    const done = await laptop.mover.move(source, { kind: 'device' });

    // Assert
    expect(done.keeping).toEqual({ kind: 'device' });
    expect(old.moved).toMatchObject({ kind: 'Device', address: null });
    expect(await new LocalDeviceStore(laptop.storage).load()).toBe(laptop.id);
    expect((await laptop.items.all()).every((item) => item.revision === null)).toBe(true);
    expect(end).toHaveBeenCalledOnce();
  });
});

describe('the other devices of a moved vault (UC-55 step 5)', () => {
  it('given a device of the old server holding the vault key, when it signs in to the new one, then it joins without the passphrase', async () => {
    // Arrange
    const { old, laptop, keys, target, source, to } = await serverVault();
    const phone = await device(old, 'Phone');
    await new VaultKeyStore(phone.storage).save(keys);
    await phone.engine.sync();
    await laptop.mover.move(source, to);

    // Act
    const joins = await joinsWithHeldKeys(target, phone.storage, phone.id);

    // Assert
    expect(joins).toBe(true);
  });

  it('given a device removed earlier whose key was replaced, when it signs in to the new server, then it does not join with the key it holds', async () => {
    // Arrange
    const { old, laptop, keys, target, source, to } = await serverVault();
    const removed = await device(old, 'Old phone');
    await new VaultKeyStore(removed.storage).save({ ...keys, vaultKey: await randomKey() });
    await laptop.mover.move(source, to);

    // Act
    const joins = await joinsWithHeldKeys(target, removed.storage, removed.id);

    // Assert
    expect(joins).toBe(false);
  });

  it('given a device the new server never knew, when it signs in there, then it does not join with the key it holds', async () => {
    // Arrange
    const { laptop, keys, target, source, to } = await serverVault();
    const stranger = await device(new MemoryRemote(), 'Tablet');
    await new VaultKeyStore(stranger.storage).save(keys);
    await laptop.mover.move(source, to);

    // Act
    const joins = await joinsWithHeldKeys(target, stranger.storage, stranger.id);

    // Assert
    expect(joins).toBe(false);
  });

  it("given a device that joins the new server, when it syncs there, then it holds the vault's items and its change made meanwhile is merged up", async () => {
    // Arrange
    const { old, laptop, keys, target, source, to } = await serverVault();
    const phone = await device(old, 'Phone');
    await new VaultKeyStore(phone.storage).save(keys);
    await phone.engine.sync();
    const [ideas] = (await phone.items.all()).filter((item) => item.name === 'Ideas.md');
    await laptop.mover.move(source, to);
    await phone.engine.sync();
    await phone.engine.save({
      itemId: defined(ideas).itemId,
      kind: 'note',
      name: 'Ideas.md',
      body: TEXT.encode('# Ideas, on the phone\n'),
    });
    const record = new MovedVaultRecord(phone.store);
    await record.save(defined(await old.getMove()));
    const joined = new SyncEngine({
      remote: () => target,
      items: () => Promise.resolve(phone.items),
      keys: () => storedKeyRing(phone.storage),
      device: () => Promise.resolve({ id: 'phone-there', signingPrivateKey: phone.own.signingPrivateKey }),
      clock: phone.clock,
      retryMs: 60_000,
      pushDelayMs: 60_000,
    });
    target.addDevice({ ...listed('phone-there', 'Phone', phone.own.signingPublicKey) });

    // Act
    await joinMovedVault(joined, record);
    const report = await joined.sync();

    // Assert
    expect(report.state.status).toBe('synced');
    expect(await record.load()).toBeNull();
    const there = defined(await target.getItem(defined(ideas).itemId));
    expect(there.deviceId).toBe('phone-there');
    expect(await phone.items.cursor()).not.toBeNull();
  });

  it('given a vault moved to another device, when this device keeps a copy, then the vault is its own, kept on it alone, its items readable', async () => {
    // Arrange
    const { old, laptop, keys, source } = await serverVault();
    const phone = await device(old, 'Phone');
    await new VaultKeyStore(phone.storage).save(keys);
    await phone.engine.sync();
    await laptop.mover.move(source, { kind: 'device' });
    await phone.engine.sync();
    const record = new MovedVaultRecord(phone.store);
    await record.save(defined(phone.engine.movedAway));

    // Act
    const keeping = await keepMovedVaultCopy(phone.engine, phone.storage, record);

    // Assert
    expect(keeping).toEqual({ kind: 'device' });
    expect(await new LocalDeviceStore(phone.storage).load()).toBe(phone.id);
    expect(await new DeviceSessionStore(phone.storage).load()).toBeNull();
    expect((await phone.items.all()).map((item) => item.name).sort()).toEqual(['Ideas.md', 'Plans.md']);
    expect(await record.load()).toBeNull();
  });

  it('given a device of the old server, when the new server names it, then it is named as before the move, not as a removed device', async () => {
    // Arrange
    const { laptop, target, source, to } = await serverVault();
    await laptop.mover.move(source, to);
    const there = new SyncEngine({
      remote: () => target,
      items: () => Promise.resolve(laptop.items),
      keys: () => storedKeyRing(laptop.storage),
      device: () => storedSigningDevice(laptop.storage),
    });

    // Act
    const named = await there.deviceOf(laptop.id);

    // Assert
    expect(named).toEqual({ name: 'Laptop (before the move)', kind: 'Full' });
  });
});
