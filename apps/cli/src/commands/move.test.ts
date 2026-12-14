import {
  AgentKeyStore,
  createDeviceVault,
  DeviceSessionStore,
  LocalDeviceStore,
  loadOrCreateDeviceKeys,
  MovedVaultRecord,
  RecordStoreSyncItems,
  SyncEngine,
  VaultKeyStore,
  storedKeyRing,
  storedSigningDevice,
  type AccountDevice,
  type DeviceSession,
  type Keeping,
  type RecordStore,
  type SecureStorage,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemoryRemote,
  MemorySecureStorage,
  MemoryVaultStore,
  sampleVault,
  unlockedVault,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, EXIT_CODES } from '../output';
import type { OtherServer, Services } from '../services';
import { createFakeServices } from '../testing';
import { cancelMove, followMove, formatCancelMove, move, MOVE_SESSION_SECRET } from './move';
import { syncNow } from './sync';

const OLD_SERVER = 'https://mosaic-api.example.net';
const NEW_SERVER = 'https://mosaic.example.org';
const TEXT = new TextEncoder();
const closers: (() => void)[] = [];
const warn = () => undefined;

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, name: string, signingPublicKey: Uint8Array): AccountDevice {
  return {
    id,
    name,
    platform: 'Linux',
    client: 'Cli',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-13T10:00:00Z'),
    lastActiveAt: new Date('2026-12-13T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

function sessionOf(deviceId: string): DeviceSession {
  return {
    accountId: 'account',
    deviceId,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
}

async function openStore(): Promise<RecordStore> {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  return store;
}

/** The new server: its remote, and a sign-in that answers a session for a new device there. */
function newServer(remote: MemoryRemote) {
  const signIn = vi.fn((request: { device: { signingPublicKey: Uint8Array } }) => {
    const id = crypto.randomUUID();
    remote.addDevice(listed(id, 'Mosaic CLI on Linux', request.device.signingPublicKey));
    return Promise.resolve({ kind: 'signed-in' as const, session: sessionOf(id), hasVault: remote.hasVault });
  });
  const signOut = vi.fn(() => Promise.resolve());
  const server: OtherServer = {
    accounts: () =>
      ({
        signIn,
        renewSession: () => Promise.reject(new Error('Renewed.')),
      }) as unknown as ReturnType<OtherServer['accounts']>,
    signedIn: () => ({ signOut }) as unknown as ReturnType<OtherServer['signedIn']>,
    vaultRemote: () => remote,
  };
  return { server, signIn, signOut };
}

/** A CLI of a vault on the old server, holding its keys, with a note synced; and the new server. */
async function cliOnServer(options: { stdin?: string; keeping?: Keeping } = {}) {
  const { keys, remote: old } = await unlockedVault();
  const storage = new MemorySecureStorage();
  const own = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  await new DeviceSessionStore(storage).save(sessionOf(id));
  await new VaultKeyStore(storage).save(keys);
  old.addDevice(listed(id, 'Mosaic CLI on Linux', own.signingPublicKey));
  const store = await openStore();
  const vault = new MemoryVaultStore();
  const engine = new SyncEngine({
    remote: () => old,
    items: () => Promise.resolve(new RecordStoreSyncItems(store, { vault })),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
  });
  await engine.save({ kind: 'note', name: 'Plans.md', body: TEXT.encode('# Plans\n') });
  await engine.sync();
  const target = new MemoryRemote();
  const there = newServer(target);
  const kept: Keeping[] = [];
  const oldSignOut = vi.fn(() => Promise.resolve());
  const services = servicesOver(storage, store, vault, {
    keeping: options.keeping ?? { kind: 'server', url: OLD_SERVER },
    keepKeeping: (keeping) => {
      kept.push(keeping);
      return Promise.resolve();
    },
    sessions: () => ({ renewSession: () => Promise.reject(new Error('Renewed.')) }),
    signedIn: () => ({ signOut: oldSignOut }) as unknown as ReturnType<NonNullable<Services['signedIn']>>,
    vaultRemote: () => old,
    checkServer: (address) =>
      Promise.resolve({ outcome: 'mosaic', url: address.replace(/\/+$/u, ''), version: '1.0.0' }),
    serverAt: () => there.server,
    terminal: {
      interactive: false,
      ask: () => Promise.reject(new Error('Asked.')),
      readStdin: () => Promise.resolve(options.stdin ?? 'password\n'),
    },
  });
  return { id, keys, old, storage, store, vault, target, there, kept, services, oldSignOut };
}

function servicesOver(
  storage: SecureStorage,
  store: RecordStore,
  vault: MemoryVaultStore,
  overrides: Partial<Services>,
): Services {
  return createFakeServices({
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault,
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 14 },
        close: () => undefined,
      }),
    ...overrides,
  });
}

const toServer = { keep: 'server', server: NEW_SERVER, email: 'me@example.org', passwordStdin: true, yes: true };

describe('mosaic move (UC-55)', () => {
  it('given a vault on a server, when it is moved to another server, then its items are there, the move recorded and this CLI keeps it there', async () => {
    // Arrange
    const { old, storage, target, kept, services, oldSignOut } = await cliOnServer();

    // Act
    const report = await move(services, { ...toServer, input: false }, warn);

    // Assert
    expect(report).toEqual({ keeping: { kind: 'server', url: NEW_SERVER }, items: 1 });
    expect(target.itemCount).toBe(1);
    expect(old.moved).toMatchObject({ kind: 'Server', address: NEW_SERVER });
    expect(kept).toEqual([{ kind: 'server', url: NEW_SERVER }]);
    expect(oldSignOut).toHaveBeenCalledOnce();
    const session = await new DeviceSessionStore(storage).load();
    expect(target.calls.some((call) => call.method === 'putItem')).toBe(true);
    expect((await target.listDevices()).devices.map((device) => device.id)).toContain(session?.deviceId);
    expect(await new DeviceSessionStore(storage, MOVE_SESSION_SECRET).load()).toBeNull();
  });

  it('given a vault kept on this computer, when it is moved to a server, then it gets a passphrase there and the recovery key is answered once', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await createDeviceVault(storage);
    const store = await openStore();
    const vault = new MemoryVaultStore();
    const target = new MemoryRemote();
    const there = newServer(target);
    const services = servicesOver(storage, store, vault, {
      keeping: { kind: 'device' },
      checkServer: (address) => Promise.resolve({ outcome: 'mosaic', url: address, version: '1.0.0' }),
      serverAt: () => there.server,
      terminal: {
        interactive: false,
        ask: () => Promise.reject(new Error('Asked.')),
        readStdin: () => Promise.resolve('password\ncorrect horse battery staple\n'),
      },
    });

    // Act
    const report = await move(services, { ...toServer, passphraseStdin: true, input: false }, warn);

    // Assert
    expect(report.keeping).toEqual({ kind: 'server', url: NEW_SERVER });
    expect(report.recoveryKey).toMatch(/\S/);
    expect(await target.getEnvelopes()).not.toBeNull();
    expect(await new LocalDeviceStore(storage).load()).toBeNull();
  });

  it('given an agent device, when it moves the vault, then it is refused', async () => {
    // Arrange
    const { storage, services } = await cliOnServer();
    await new VaultKeyStore(storage).clear();
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['project-key', new Uint8Array(32)]]) });

    // Act
    const moving = move(services, { ...toServer, input: false }, warn);

    // Assert
    await expect(moving).rejects.toMatchObject({ code: 'agent-device-refused' });
  });

  it('given no terminal and no --yes, when the vault is moved, then nothing is sent and it asks for --yes', async () => {
    // Arrange
    const { target, services } = await cliOnServer();

    // Act
    const moving = move(services, { ...toServer, yes: undefined, input: false }, warn);

    // Assert
    await expect(moving).rejects.toMatchObject({ code: 'usage' });
    expect(target.hasVault).toBe(false);
  });

  it('given the account there holds a vault, when the vault is moved, then nothing is uploaded and it exits 8 (AF-01)', async () => {
    // Arrange
    const { target, services } = await cliOnServer();
    await target.createVault(sampleVault(7));

    // Act
    const failure = await move(services, { ...toServer, input: false }, warn).catch((error: unknown) => error);

    // Assert
    expect(failure).toMatchObject({ code: 'vault-exists-there' });
    expect(exitCodeFor((failure as { code: string }).code)).toBe(EXIT_CODES.remoteRefused);
    expect(target.itemCount).toBe(0);
  });

  it('given a vault on a server, when it is moved to this computer, then the server records it and the CLI keeps it here, signed out there', async () => {
    // Arrange
    const { id, old, storage, kept, services } = await cliOnServer();

    // Act
    const report = await move(services, { keep: 'device', yes: true, input: false }, warn);

    // Assert
    expect(report.keeping).toEqual({ kind: 'device' });
    expect(old.moved).toMatchObject({ kind: 'Device' });
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(await new LocalDeviceStore(storage).load()).toBe(id);
    expect(await new DeviceSessionStore(storage).load()).toBeNull();
    expect(await new VaultKeyStore(storage).load()).not.toBeNull();
  });

  it('given a build without the Dropbox app key, when the vault is moved to Dropbox, then Dropbox is not configured', async () => {
    // Arrange
    const { services } = await cliOnServer();

    // Act
    const moving = move(services, { keep: 'dropbox', input: false }, warn);

    // Assert
    await expect(moving).rejects.toMatchObject({ code: 'dropbox-not-configured' });
  });

  it('given OneDrive, when the vault is moved there, then it comes later', async () => {
    // Arrange
    const { services } = await cliOnServer();

    // Act
    const moving = move(services, { keep: 'onedrive', input: false }, warn);

    // Assert
    await expect(moving).rejects.toMatchObject({ code: 'not-available-yet' });
  });

  it('given a move stopped midway, when it is cancelled, then it says what stays there and that moving there again goes on', async () => {
    // Arrange
    const { target, services, there } = await cliOnServer();
    vi.spyOn(target, 'putItem').mockRejectedValueOnce(new Error('Connection lost.'));
    await move(services, { ...toServer, input: false }, warn).catch(() => undefined);

    // Act
    const report = await cancelMove(services, { yes: true, input: false }, warn);

    // Assert
    expect(formatCancelMove(report)).toBe(
      `The move was cancelled. The vault's keys and 0 items stay in that account on ${NEW_SERVER}. Moving there again goes on from them.`,
    );
    expect(there.signOut).toHaveBeenCalledOnce();
  });
});

describe('another CLI of a moved vault (UC-55 step 5)', () => {
  async function otherCli(old: MemoryRemote, keys: Awaited<ReturnType<typeof unlockedVault>>['keys']) {
    const storage = new MemorySecureStorage();
    const own = await loadOrCreateDeviceKeys(storage);
    const id = crypto.randomUUID();
    await new DeviceSessionStore(storage).save(sessionOf(id));
    await new VaultKeyStore(storage).save(keys);
    old.addDevice(listed(id, 'Laptop CLI', own.signingPublicKey));
    const store = await openStore();
    const vault = new MemoryVaultStore();
    return { id, storage, store, vault };
  }

  it('given the vault moved to another server, when this CLI syncs, then it exits 10 saying where, and keeps its data', async () => {
    // Arrange
    const { old, keys, services: mover } = await cliOnServer();
    const other = await otherCli(old, keys);
    const services = servicesOver(other.storage, other.store, other.vault, {
      sessions: () => ({ renewSession: () => Promise.reject(new Error('Renewed.')) }),
      vaultRemote: () => old,
    });
    await syncNow(services, warn);
    await move(mover, { ...toServer, input: false }, warn);

    // Act
    const failure = await syncNow(services, warn).catch((error: unknown) => error);

    // Assert
    expect(failure).toMatchObject({ code: 'vault-moved' });
    expect((failure as Error).message).toContain(NEW_SERVER);
    expect(exitCodeFor((failure as { code: string }).code)).toBe(EXIT_CODES.vaultMoved);
    expect(await new MovedVaultRecord(other.store).load()).toMatchObject({ address: NEW_SERVER });
    expect(await new RecordStoreSyncItems(other.store, { vault: other.vault }).all()).toHaveLength(1);
  });

  it('given that CLI, when it follows the move, then it signs in there and joins with the keys it holds', async () => {
    // Arrange
    const { old, keys, target, services: mover, there } = await cliOnServer();
    const other = await otherCli(old, keys);
    const kept: Keeping[] = [];
    const services = servicesOver(other.storage, other.store, other.vault, {
      sessions: () => ({ renewSession: () => Promise.reject(new Error('Renewed.')) }),
      signedIn: () =>
        ({ signOut: () => Promise.resolve() }) as unknown as ReturnType<NonNullable<Services['signedIn']>>,
      vaultRemote: () => old,
      keepKeeping: (keeping) => {
        kept.push(keeping);
        return Promise.resolve();
      },
      serverAt: () => there.server,
      terminal: {
        interactive: false,
        ask: () => Promise.reject(new Error('Asked.')),
        readStdin: () => Promise.resolve('password\n'),
      },
    });
    await syncNow(services, warn);
    await move(mover, { ...toServer, input: false }, warn);
    await syncNow(services, warn).catch(() => undefined);

    // Act
    const report = await followMove(services, { email: 'me@example.org', passwordStdin: true, input: false }, warn);

    // Assert
    expect(report).toEqual({ keeping: { kind: 'server', url: NEW_SERVER }, outcome: 'joined' });
    expect(kept).toEqual([{ kind: 'server', url: NEW_SERVER }]);
    expect(await new MovedVaultRecord(other.store).load()).toBeNull();
    const session = await new DeviceSessionStore(other.storage).load();
    expect((await target.listDevices()).devices.map((device) => device.id)).toContain(session?.deviceId);
  });

  it('given the vault moved to another device, when this CLI keeps a copy, then it keeps the vault on this computer only', async () => {
    // Arrange
    const { old, keys, services: mover } = await cliOnServer();
    const other = await otherCli(old, keys);
    const kept: Keeping[] = [];
    const services = servicesOver(other.storage, other.store, other.vault, {
      sessions: () => ({ renewSession: () => Promise.reject(new Error('Renewed.')) }),
      vaultRemote: () => old,
      keepKeeping: (keeping) => {
        kept.push(keeping);
        return Promise.resolve();
      },
    });
    await syncNow(services, warn);
    await move(mover, { keep: 'device', yes: true, input: false }, warn);
    const failure = await syncNow(services, warn).catch((error: unknown) => error);

    // Act
    const report = await followMove(services, { keepCopy: true, input: false }, warn);

    // Assert
    expect((failure as Error).message).toBe(
      'The vault was moved to This device and no longer syncs. Keep a copy here with `mosaic move follow --keep-copy`, or remove it with `mosaic move follow --remove --yes`.',
    );
    expect(report).toEqual({ keeping: { kind: 'device' }, outcome: 'kept-copy' });
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(await new LocalDeviceStore(other.storage).load()).toBe(other.id);
    expect(await new RecordStoreSyncItems(other.store, { vault: other.vault }).all()).toHaveLength(1);
  });

  it('given the vault moved to another device, when this CLI removes it without --yes, then nothing is removed', async () => {
    // Arrange
    const { old, keys, services: mover } = await cliOnServer();
    const other = await otherCli(old, keys);
    const services = servicesOver(other.storage, other.store, other.vault, {
      sessions: () => ({ renewSession: () => Promise.reject(new Error('Renewed.')) }),
      vaultRemote: () => old,
    });
    await syncNow(services, warn);
    await move(mover, { keep: 'device', yes: true, input: false }, warn);
    await syncNow(services, warn).catch(() => undefined);

    // Act
    const removing = followMove(services, { remove: true, input: false }, warn);

    // Assert
    await expect(removing).rejects.toMatchObject({ code: 'usage' });
    expect(await new VaultKeyStore(other.storage).load()).not.toBeNull();
  });

  it('given the vault moved to another device, when this CLI removes it, confirmed, then its keys and items are gone', async () => {
    // Arrange
    const { old, keys, services: mover } = await cliOnServer();
    const other = await otherCli(old, keys);
    const services = servicesOver(other.storage, other.store, other.vault, {
      sessions: () => ({ renewSession: () => Promise.reject(new Error('Renewed.')) }),
      vaultRemote: () => old,
    });
    await syncNow(services, warn);
    await move(mover, { keep: 'device', yes: true, input: false }, warn);
    await syncNow(services, warn).catch(() => undefined);

    // Act
    const report = await followMove(services, { remove: true, yes: true, input: false }, warn);

    // Assert
    expect(report.outcome).toBe('removed');
    expect(await new VaultKeyStore(other.storage).load()).toBeNull();
    expect(await new RecordStoreSyncItems(other.store, { vault: other.vault }).all()).toHaveLength(0);
  });
});
