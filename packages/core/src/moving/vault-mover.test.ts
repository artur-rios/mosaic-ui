import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import type { AccountDevice } from '../devices/devices';
import { createDeviceVault, LocalDeviceStore } from '../keeping/device-vault';
import { PaymentOverdueError, QuotaExceededError, RemoteVaultExistsError } from '../remotes/errors';
import { DropboxRemote } from '../remotes/dropbox/dropbox-remote';
import { FolderRemote } from '../remotes/folder/folder-remote';
import { verifyRevision } from '../sync/revision-signature';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { storedKeyRing, storedSigningDevice } from '../sync/sync-sources';
import { FakeClock } from '../testing/fake-clock';
import { FakeDropbox } from '../testing/fake-dropbox';
import { fakeDropboxClient } from '../testing/fake-dropbox-client';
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
  MoveNotPossibleError,
  MoveOverQuotaError,
  MoveSubscriptionRequiredError,
  MovePassphraseRequiredError,
  UploadAgainSubscriptionRequiredError,
  VaultExistsThereError,
  VaultNotDeletedError,
  VaultUploadedElsewhereError,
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
  const to: Exclude<MoveTarget, { kind: 'device' }> = {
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

  it('given keys due after a device was removed, when the vault is moved, then it asks to replace the keys first and sends nothing (UC-59)', async () => {
    // Arrange
    const { old, laptop, target, source, to } = await serverVault();
    const phone = crypto.randomUUID();
    old.addDevice(listed(phone, 'Phone', new Uint8Array(32)));
    await old.removeDevice(phone);

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(MoveNotPossibleError);
    await expect(moving).rejects.toThrow(/^Replace the keys first/);
    expect(target.hasVault).toBe(false);
    expect(old.moved).toBeNull();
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

  it('given a new server that takes payments and an account there without a plan, when the move is checked, then it is refused before anything is sent', async () => {
    // Arrange
    const { old, laptop, target, source, to } = await serverVault();
    target.quota = { quotaBytes: null, itemBytes: null, subscriptionRequired: true };

    // Act
    const checking = laptop.mover.check(source, to);

    // Assert
    await expect(checking).rejects.toBeInstanceOf(MoveSubscriptionRequiredError);
    await expect(checking).rejects.toThrow(/needs a plan/);
    expect(target.calls.map((call) => call.method)).not.toContain('putItem');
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

describe('VaultMover, to and from a folder on the computer (UC-55, UC-56)', () => {
  const FOLDER = '/home/ada/Sync/Mosaic';

  /** A folder remote whose device is `laptop`, under `id`, holding the vault key. */
  function folderOf(laptop: Awaited<ReturnType<typeof device>>, id: string, files = new MemoryVaultStore()) {
    const remote = new FolderRemote(files, {
      self: async () => ({
        id,
        name: 'Laptop',
        platform: 'Linux',
        client: 'App',
        kind: 'Full',
        projects: null,
        encryptionPublicKey: laptop.own.encryptionPublicKey,
        signingPublicKey: laptop.own.signingPublicKey,
        signingPrivateKey: laptop.own.signingPrivateKey,
        vaultKey: (await new VaultKeyStore(laptop.storage).load())?.vaultKey ?? null,
      }),
    });
    const adopt = vi.fn(() => new LocalDeviceStore(laptop.storage).keep(id));
    const to: MoveTarget = {
      kind: 'folder',
      address: FOLDER,
      remote,
      device: { id, signingPrivateKey: laptop.own.signingPrivateKey },
      adopt,
      forget: () => Promise.resolve(),
    };
    return { files, remote, to, adopt };
  }

  it('given a vault kept on the device, when it is moved to a folder, then the folder holds it, lists this device under its identifier and keeps it', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const { deviceId } = await createDeviceVault(storage);
    const laptop = await device(null, 'Laptop', storage);
    await laptop.engine.save({ kind: 'note', name: 'Plans.md', body: TEXT.encode('# Plans\n') });
    const { files, remote, to } = folderOf(laptop, deviceId);
    const source: MoveSource = { kind: 'device', deviceId, deviceName: 'Laptop' };

    // Act
    await laptop.mover.prepareKeys(source, 'correct horse battery', 'correct horse battery');
    const done = await laptop.mover.move(source, to);

    // Assert
    expect(done).toEqual({ keeping: { kind: 'folder', path: FOLDER }, items: 1 });
    expect(await new LocalDeviceStore(storage).load()).toBe(deviceId);
    const list = await remote.listDevices();
    expect(list.devices.map((each) => [each.id, each.current])).toEqual([[deviceId, true]]);
    expect(list.removedSigners).toEqual([]);
    expect((await files.list('items')).length).toBe(1);
    expect((await laptop.items.all()).every((item) => item.revision !== null)).toBe(true);
  });

  it('given a vault on a server, when it is moved to a folder, then the server records the folder, its devices come as former devices, and this device goes on under its identifier', async () => {
    // Arrange
    const { old, laptop, source, end } = await serverVault();
    const other = await loadOrCreateDeviceKeys(new MemorySecureStorage());
    old.addDevice(listed('phone', 'Phone', other.signingPublicKey));
    const { remote, to, adopt } = folderOf(laptop, laptop.id);

    // Act
    const done = await laptop.mover.move(source, to);

    // Assert
    expect(done.keeping).toEqual({ kind: 'folder', path: FOLDER });
    expect(old.moved).toMatchObject({ kind: 'Folder', address: FOLDER });
    expect(end).toHaveBeenCalledOnce();
    expect(adopt).toHaveBeenCalledOnce();
    expect(await new LocalDeviceStore(laptop.storage).load()).toBe(laptop.id);
    const list = await remote.listDevices();
    expect(list.devices.map((each) => each.id)).toEqual([laptop.id]);
    expect(list.removedSigners.map((signer) => [signer.id, signer.former])).toEqual([['phone', true]]);
  });

  it('given a vault in a folder, when it is moved to a server, then the folder records it and every program finds it', async () => {
    // Arrange
    const { laptop, source: serverSource, keys } = await serverVault();
    const { files, remote, to: toFolder } = folderOf(laptop, laptop.id);
    await laptop.mover.move(serverSource, toFolder);
    const target = new MemoryRemote();
    const newId = crypto.randomUUID();
    target.addDevice(listed(newId, 'Laptop', laptop.own.signingPublicKey, true));
    const source: MoveSource = { kind: 'folder', address: FOLDER, remote, end: () => Promise.resolve() };
    const toServer: MoveTarget = {
      kind: 'server',
      address: NEW_SERVER,
      remote: target,
      device: { id: newId, signingPrivateKey: laptop.own.signingPrivateKey },
      adopt: () => Promise.resolve(),
      forget: () => Promise.resolve(),
    };

    // Act
    const done = await laptop.mover.move(source, toServer);

    // Assert
    expect(done).toEqual({ keeping: { kind: 'server', url: NEW_SERVER }, items: 2 });
    expect(await new FolderRemote(files).getMove()).toMatchObject({ kind: 'Server', address: NEW_SERVER });
    expect(await new LocalDeviceStore(laptop.storage).load()).toBeNull();
    expect((await target.listContentKeys()).map((key) => key.keyId).sort()).toEqual(
      [...keys.contentKeys.keys()].sort(),
    );
    expect(target.itemCount).toBe(2);
  });

  it('given a vault in a folder, when it is moved to this device, then the folder records it and the device keeps its identifier', async () => {
    // Arrange
    const { laptop, source: serverSource } = await serverVault();
    const { files, remote, to } = folderOf(laptop, laptop.id);
    await laptop.mover.move(serverSource, to);
    const source: MoveSource = { kind: 'folder', address: FOLDER, remote, end: () => Promise.resolve() };

    // Act
    const done = await laptop.mover.move(source, { kind: 'device' });

    // Assert
    expect(done.keeping).toEqual({ kind: 'device' });
    expect(await new FolderRemote(files).getMove()).toMatchObject({ kind: 'Device', address: null });
    expect(await new LocalDeviceStore(laptop.storage).load()).toBe(laptop.id);
  });

  it('given a folder holding another vault, when a vault is moved there, then it is refused before anything is sent', async () => {
    // Arrange
    const { laptop, source } = await serverVault();
    const files = new MemoryVaultStore();
    await new FolderRemote(files).createVault(sampleVault(2));
    const { to } = folderOf(laptop, laptop.id, files);

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(VaultExistsThereError);
  });
});

describe('VaultMover, to and from Dropbox (UC-55, UC-57)', () => {
  /** A Dropbox remote, in a new account of `fake`, whose device is `laptop`, under `id`, holding the vault key. */
  async function dropboxOf(laptop: Awaited<ReturnType<typeof device>>, id: string, fake = new FakeDropbox()) {
    const { client, accountId } = await fakeDropboxClient(fake);
    const remote = new DropboxRemote(client, {
      self: async () => ({
        id,
        name: 'Laptop',
        platform: 'Linux',
        client: 'App',
        kind: 'Full',
        projects: null,
        encryptionPublicKey: laptop.own.encryptionPublicKey,
        signingPublicKey: laptop.own.signingPublicKey,
        signingPrivateKey: laptop.own.signingPrivateKey,
        vaultKey: (await new VaultKeyStore(laptop.storage).load())?.vaultKey ?? null,
      }),
    });
    const to: MoveTarget = {
      kind: 'dropbox',
      address: null,
      remote,
      device: { id, signingPrivateKey: laptop.own.signingPrivateKey },
      adopt: () => new LocalDeviceStore(laptop.storage).keep(id),
      forget: () => Promise.resolve(),
    };
    return { fake, accountId, remote, to };
  }

  it('given a vault on a server, when it is moved to Dropbox, then the server records Dropbox and the app folder holds the vault', async () => {
    // Arrange
    const { old, laptop, source } = await serverVault();
    const { fake, accountId, remote, to } = await dropboxOf(laptop, laptop.id);

    // Act
    const done = await laptop.mover.move(source, to);

    // Assert
    expect(done).toEqual({ keeping: { kind: 'dropbox' }, items: 2 });
    expect(old.moved).toMatchObject({ kind: 'Dropbox', address: null });
    expect(await new LocalDeviceStore(laptop.storage).load()).toBe(laptop.id);
    expect((await remote.listDevices()).devices.map((each) => each.id)).toEqual([laptop.id]);
    expect(fake.paths(accountId).filter((path) => path.startsWith('/items/')).length).toBe(2);
  });

  it('given a vault kept on the device, when it is moved to Dropbox, then Dropbox holds it under new envelopes', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const { deviceId } = await createDeviceVault(storage);
    const laptop = await device(null, 'Laptop', storage);
    await laptop.engine.save({ kind: 'note', name: 'Plans.md', body: TEXT.encode('# Plans\n') });
    const { remote, to } = await dropboxOf(laptop, deviceId);
    const source: MoveSource = { kind: 'device', deviceId, deviceName: 'Laptop' };

    // Act
    await laptop.mover.prepareKeys(source, 'correct horse battery', 'correct horse battery');
    const done = await laptop.mover.move(source, to);

    // Assert
    expect(done).toEqual({ keeping: { kind: 'dropbox' }, items: 1 });
    expect(await remote.getEnvelopes()).not.toBeNull();
  });

  it('given a vault in Dropbox, when it is moved to a server, then the app folder records the move for the other devices', async () => {
    // Arrange
    const { laptop, source: serverSource } = await serverVault();
    const { remote, to } = await dropboxOf(laptop, laptop.id);
    await laptop.mover.move(serverSource, to);
    const target = new MemoryRemote();
    const newId = crypto.randomUUID();
    target.addDevice(listed(newId, 'Laptop', laptop.own.signingPublicKey, true));
    const source: MoveSource = { kind: 'dropbox', address: null, remote, end: () => Promise.resolve() };

    // Act
    const done = await laptop.mover.move(source, {
      kind: 'server',
      address: NEW_SERVER,
      remote: target,
      device: { id: newId, signingPrivateKey: laptop.own.signingPrivateKey },
      adopt: () => Promise.resolve(),
      forget: () => Promise.resolve(),
    });

    // Assert
    expect(done.keeping).toEqual({ kind: 'server', url: NEW_SERVER });
    expect(await remote.getMove()).toMatchObject({ kind: 'Server', address: NEW_SERVER });
    expect(target.itemCount).toBe(2);
  });

  it('given a vault in Dropbox, when it is moved to a folder, then Dropbox records the folder', async () => {
    // Arrange
    const { laptop, source: serverSource } = await serverVault();
    const { remote, to } = await dropboxOf(laptop, laptop.id);
    await laptop.mover.move(serverSource, to);
    const files = new MemoryVaultStore();
    const folder = new FolderRemote(files, { self: () => remote.self() });
    const source: MoveSource = { kind: 'dropbox', address: null, remote, end: () => Promise.resolve() };

    // Act
    const done = await laptop.mover.move(source, {
      kind: 'folder',
      address: '/home/ada/Sync/Mosaic',
      remote: folder,
      device: { id: laptop.id, signingPrivateKey: laptop.own.signingPrivateKey },
      adopt: () => Promise.resolve(),
      forget: () => Promise.resolve(),
    });

    // Assert
    expect(done.keeping).toEqual({ kind: 'folder', path: '/home/ada/Sync/Mosaic' });
    expect(await remote.getMove()).toMatchObject({ kind: 'Folder', address: '/home/ada/Sync/Mosaic' });
    expect((await files.list('items')).length).toBe(2);
  });

  it('given a vault in Dropbox, when it is moved to this device, then the app folder records it', async () => {
    // Arrange
    const { laptop, source: serverSource } = await serverVault();
    const { remote, to } = await dropboxOf(laptop, laptop.id);
    await laptop.mover.move(serverSource, to);
    const source: MoveSource = { kind: 'dropbox', address: null, remote, end: () => Promise.resolve() };

    // Act
    const done = await laptop.mover.move(source, { kind: 'device' });

    // Assert
    expect(done.keeping).toEqual({ kind: 'device' });
    expect(await remote.getMove()).toMatchObject({ kind: 'Device', address: null });
  });

  it('given a Dropbox account too full for the vault, when it is moved there, then it is refused saying how much is over (AF-03)', async () => {
    // Arrange
    const { laptop, source } = await serverVault();
    const { fake, accountId, to } = await dropboxOf(laptop, laptop.id);
    fake.setAllocation(accountId, 10);

    // Act
    const moving = laptop.mover.move(source, to);

    // Assert
    await expect(moving).rejects.toBeInstanceOf(MoveOverQuotaError);
  });
});

describe('VaultMover, uploading a deleted vault again (UC-76)', () => {
  const PASSPHRASE = 'a long enough passphrase';

  /** A vault the laptop synced with two notes, which the server then deleted, and the laptop found deleted. */
  async function deletedVault(vaultKeyVersion?: number) {
    const { keys, remote } = await unlockedVault();
    const laptop = await device(remote, 'Laptop');
    await new VaultKeyStore(laptop.storage).save(vaultKeyVersion === undefined ? keys : { ...keys, vaultKeyVersion });
    await laptop.engine.save({ kind: 'note', name: 'Plans.md', body: TEXT.encode('# Plans\n') });
    await laptop.engine.save({ kind: 'note', name: 'Ideas.md', body: TEXT.encode('# Ideas\n') });
    await laptop.engine.sync();
    remote.deleteVault(new Date('2027-01-14T03:00:00Z'));
    await laptop.engine.sync();
    const target = { remote, device: { id: laptop.id, signingPrivateKey: laptop.own.signingPrivateKey } };
    return { remote, laptop, target };
  }

  it('given a vault the server deleted, when the laptop uploads it again, then the server holds it at the version the laptop holds, with a new recovery key, and it syncs', async () => {
    // Arrange
    const { remote, laptop, target } = await deletedVault(3);
    expect(laptop.engine.state.status).toBe('deleted');
    const progress: number[] = [];

    // Act
    const recoveryKey = await laptop.mover.prepareUploadAgain(PASSPHRASE, PASSPHRASE);
    const done = await laptop.mover.uploadAgain(target, ({ done: count }) => progress.push(count));

    // Assert
    expect(recoveryKey).toMatch(/\S/u);
    expect(done).toEqual({ items: 2 });
    expect(remote.hasVault).toBe(true);
    expect(remote.itemCount).toBe(2);
    expect(await remote.vaultKeyVersion()).toBe(3);
    expect(progress).toContain(2);
    const synced = await laptop.engine.sync();
    expect(synced).toMatchObject({ pulled: 0, pushed: 0, state: { status: 'synced' } });
    expect(synced.uploadedAgain).toBeUndefined();
  });

  it('given no subscription that accepts uploads, when the vault is uploaded again, then nothing is sent', async () => {
    // Arrange
    const { remote, laptop, target } = await deletedVault();
    remote.quota = { ...remote.quota, subscriptionRequired: true };
    await laptop.mover.prepareUploadAgain(PASSPHRASE, PASSPHRASE);

    // Act
    const uploading = laptop.mover.uploadAgain(target);

    // Assert
    await expect(uploading).rejects.toBeInstanceOf(UploadAgainSubscriptionRequiredError);
    expect(remote.hasVault).toBe(false);
  });

  it('given a payment overdue, when the vault is uploaded again, then it says the payment is overdue and sends no item (FR-BL-15)', async () => {
    // Arrange
    const { remote, laptop, target } = await deletedVault();
    await laptop.mover.prepareUploadAgain(PASSPHRASE, PASSPHRASE);
    remote.failNext('createVault', new PaymentOverdueError());
    const before = remote.calls.length;

    // Act
    const uploading = laptop.mover.uploadAgain(target);

    // Assert
    await expect(uploading).rejects.toBeInstanceOf(PaymentOverdueError);
    expect(remote.calls.slice(before).filter((call) => call.method === 'putItem')).toEqual([]);
  });

  it('given another device uploaded it first, when the laptop uploads it again, then nothing more is sent and it is told so', async () => {
    // Arrange
    const { remote, laptop, target } = await deletedVault();
    await laptop.mover.prepareUploadAgain(PASSPHRASE, PASSPHRASE);
    remote.failNext('createVault', new RemoteVaultExistsError());
    const before = remote.calls.length;

    // Act
    const uploading = laptop.mover.uploadAgain(target);

    // Assert
    await expect(uploading).rejects.toBeInstanceOf(VaultUploadedElsewhereError);
    expect(remote.calls.slice(before).filter((call) => call.method === 'putItem')).toEqual([]);
  });

  it('given the server holds the vault, when it is checked for an upload again, then there is nothing to upload', async () => {
    // Arrange
    const { remote, laptop, target } = await deletedVault();
    await remote.createVault(sampleVault());

    // Act
    const checking = laptop.mover.checkUploadAgain(target);

    // Assert
    await expect(checking).rejects.toBeInstanceOf(VaultNotDeletedError);
  });
});
