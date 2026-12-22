import {
  AgentDeviceRefusedError,
  NotSignedInError,
  PersonalKeyUnknownError,
  RemoteRefusedError,
  RemoteTimeoutError,
  FolderUnreachableError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultCreation,
  VaultKeyStore,
  VaultUnlock,
  WrappedKeyUnreadableError,
  VaultDeletedError,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createVaultUnlockStore, type VaultUnlockProblem } from './vault-unlock-store';

const PASSPHRASE = 'a long and quiet river';
const LIGHT = { opsLimit: 1, memLimit: 8192 };

class UnreadableStorage extends MemorySecureStorage {
  override get(): Promise<string | null> {
    return Promise.reject(new Error('The keyring is locked.'));
  }
}

/** A vault created on another device on `remote`, as UC-09 makes it. */
async function createdElsewhere(remote: MemoryRemote): Promise<void> {
  const creation = new VaultCreation({
    remote: () => remote,
    keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
    limits: LIGHT,
  });
  await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();
  remote.calls.length = 0;
}

function setup(options: { storage?: MemorySecureStorage } = {}) {
  const remote = new MemoryRemote();
  const keys = new VaultKeyStore(options.storage ?? new MemorySecureStorage());
  const unlock = new VaultUnlock({ remote: () => remote, keys: () => Promise.resolve(keys) });
  const yields: string[] = [];
  const store = createVaultUnlockStore({
    unlock: () => unlock,
    yieldToRenderer: () => {
      yields.push(store.getState().status.state);
      return Promise.resolve();
    },
  });
  return { store, remote, keys, yields, unlock };
}

function offline() {
  return new RemoteUnavailableError({ cause: new TypeError('Failed to fetch') });
}

describe('createVaultUnlockStore', () => {
  it('given a new store, when read, then it is checking whether the device holds the keys', () => {
    // Act
    const { store } = setup();

    // Assert
    expect(store.getState().status).toEqual({ state: 'checking' });
  });

  it('given a device without the keys, when checked, then asks for the passphrase (step 2)', async () => {
    // Arrange
    const { store } = setup();

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it("given a device that holds the keys, when checked, then it is unlocked and goes on to the vault's home", async () => {
    // Arrange
    const { store, remote, unlock } = setup();
    await createdElsewhere(remote);
    await unlock.unlock(PASSPHRASE);

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'unlocked' });
  });

  it('given secure storage that cannot be read, when checked, then asks for the passphrase', async () => {
    // Arrange
    const { store } = setup({ storage: new UnreadableStorage() });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given the right passphrase, when unlocking, then shows the progress before Argon2id runs, and the device holds the keys (main flow)', async () => {
    // Arrange
    const { store, remote, keys, yields } = setup();
    await createdElsewhere(remote);
    await store.getState().check();

    // Act
    await store.getState().unlock(PASSPHRASE);

    // Assert
    expect(yields).toEqual(['unlocking']);
    expect(store.getState().status).toEqual({ state: 'unlocked' });
    expect(await keys.load()).not.toBeNull();
  });

  it('given a wrong passphrase, when unlocking, then says so and offers the recovery key, keeping nothing (AF-01)', async () => {
    // Arrange
    const { store, remote, keys } = setup();
    await createdElsewhere(remote);
    await store.getState().check();

    // Act
    await store.getState().unlock('a long and quiet rivers');

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'passphrase-wrong' } });
    expect(await keys.load()).toBeNull();
  });

  it('given no passphrase, when unlocking, then asks again without reaching the server', async () => {
    // Arrange
    const { store, remote } = setup();
    await store.getState().check();

    // Act
    await store.getState().unlock('');

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'passphrase-empty' } });
    expect(remote.calls).toEqual([]);
  });

  it('given the account has no vault, when unlocking, then says so', async () => {
    // Arrange
    const { store } = setup();
    await store.getState().check();

    // Act
    await store.getState().unlock(PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-vault' } });
  });

  it.each<[string, Error, VaultUnlockProblem['kind']]>([
    ['an unreachable server', offline(), 'offline'],
    ['a server that does not answer in time', new RemoteTimeoutError(), 'offline'],
    ['a server error', new RemoteUnavailableError(), 'unavailable'],
    ['an agent device', new AgentDeviceRefusedError('An agent device cannot read the envelopes.'), 'agent-device'],
    ['a vault the server deleted (UC-76)', new VaultDeletedError(null), 'vault-deleted'],
    ['an ended session', new SessionEndedError(), 'not-signed-in'],
    ['a refused session', new RemoteUnauthorizedError(), 'not-signed-in'],
    ['no session', new NotSignedInError(), 'not-signed-in'],
    ['an envelope it cannot read', new WrappedKeyUnreadableError(), 'unreadable'],
    ['no single personal key', new PersonalKeyUnknownError(), 'personal-key-unknown'],
    ['another refusal', new RemoteRefusedError(404, ['This account no longer exists.']), 'unavailable'],
  ])('given %s, when unlocking, then the problem is %s (AF-04 offline)', async (_, error, kind) => {
    // Arrange
    const { store, remote } = setup();
    await createdElsewhere(remote);
    await store.getState().check();
    remote.failNext('getEnvelopes', error);

    // Act
    await store.getState().unlock(PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind } });
  });

  it('given the folder the vault syncs through unmounted, when unlocking, then the problem says why (UC-56 AF-03)', async () => {
    // Arrange
    const { store, remote } = setup();
    await createdElsewhere(remote);
    await store.getState().check();
    remote.failNext('getEnvelopes', new FolderUnreachableError('missing'));

    // Act
    await store.getState().unlock(PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({
      state: 'entering',
      problem: { kind: 'folder-unreachable', reason: 'missing' },
    });
  });

  it('given no server, when unlocking, then says there is none', async () => {
    // Arrange
    const store = createVaultUnlockStore({ unlock: null });
    await store.getState().check();

    // Act
    await store.getState().unlock(PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-server' } });
  });

  it('given an unlock under way, when unlocking again, then the second is ignored', async () => {
    // Arrange
    const { store, remote } = setup();
    await createdElsewhere(remote);
    await store.getState().check();

    // Act
    const first = store.getState().unlock(PASSPHRASE);
    const second = store.getState().unlock(PASSPHRASE);
    await Promise.all([first, second]);

    // Assert
    expect(remote.calls.filter((call) => call.method === 'getEnvelopes')).toHaveLength(1);
  });

  it('given an unlocked device, when the store is reset, then it checks again', async () => {
    // Arrange
    const { store, remote } = setup();
    await createdElsewhere(remote);
    await store.getState().check();
    await store.getState().unlock(PASSPHRASE);

    // Act
    store.getState().reset();

    // Assert
    expect(store.getState().status).toEqual({ state: 'checking' });
  });
});
