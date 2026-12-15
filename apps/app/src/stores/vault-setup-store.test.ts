import {
  AgentDeviceRefusedError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  VaultCreation,
  VaultKeyStore,
  type DeviceProjects,
  VaultDeletedError,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage, sampleVault } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createVaultSetupStore } from './vault-setup-store';

const PASSPHRASE = 'a long and quiet river';

class FailingStorage extends MemorySecureStorage {
  override set(): Promise<void> {
    return Promise.reject(new Error('The keyring is locked.'));
  }
}

function setup(options: { storage?: MemorySecureStorage; projects?: DeviceProjects } = {}) {
  const remote = new MemoryRemote();
  const storage = options.storage ?? new MemorySecureStorage();
  const keys = new VaultKeyStore(storage);
  const creation = new VaultCreation({
    remote: () => remote,
    keys: () => Promise.resolve(keys),
    projects: options.projects,
    limits: { opsLimit: 1, memLimit: 8192 },
  });
  const store = createVaultSetupStore({ creation: () => creation, yieldToRenderer: () => Promise.resolve() });
  return { store, remote, keys };
}

async function chosen() {
  const context = setup();
  await context.store.getState().choose(PASSPHRASE, PASSPHRASE);
  return context;
}

function offline() {
  return new RemoteUnavailableError({ cause: new TypeError('Failed to fetch') });
}

describe('createVaultSetupStore', () => {
  it('given a new store, when read, then it asks for the passphrase (step 1)', () => {
    // Act
    const { store } = setup();

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', problem: null });
  });

  it('given a passphrase typed twice, when chosen, then the recovery key is shown and nothing is sent yet (steps 2-3)', async () => {
    // Act
    const { store, remote } = await chosen();

    // Assert
    const { status } = store.getState();
    expect(status.state).toBe('confirming');
    if (status.state !== 'confirming') return;
    expect(status.recoveryKey).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){7}$/u);
    expect(status.problem).toBeNull();
    expect(remote.calls).toEqual([]);
  });

  it('given the recovery key shown, when the User confirms, then the keys are stored on the server and the device (main flow)', async () => {
    // Arrange
    const { store, remote, keys } = await chosen();

    // Act
    await store.getState().confirm();

    // Assert
    expect(store.getState().status).toEqual({ state: 'created' });
    expect(await remote.getEnvelopes()).not.toBeNull();
    expect(await keys.load()).not.toBeNull();
  });

  it.each([
    ['empty', '', '', 'passphrase-empty'],
    ['blank', '  ', '  ', 'passphrase-empty'],
    ['typed differently', PASSPHRASE, 'another river', 'passphrase-mismatch'],
  ])('given a passphrase %s, when chosen, then the app asks again (AF-01)', async (_case, first, second, kind) => {
    // Arrange
    const { store, remote } = setup();

    // Act
    await store.getState().choose(first, second);

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', problem: { kind } });
    expect(remote.calls).toEqual([]);
  });

  it('given the recovery key shown, when the User does not confirm, then nothing is sent and the app asks for a passphrase again (AF-02)', async () => {
    // Arrange
    const { store, remote, keys } = await chosen();

    // Act
    await store.getState().cancel();

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', problem: null });
    expect(remote.calls).toEqual([]);
    expect(await keys.load()).toBeNull();
  });

  it('given another device created the vault meanwhile, when the User confirms, then the app goes on to unlock it (AF-03)', async () => {
    // Arrange
    const { store, remote, keys } = await chosen();
    await remote.createVault(sampleVault());

    // Act
    await store.getState().confirm();

    // Assert
    expect(store.getState().status).toEqual({ state: 'unlock', reason: 'exists' });
    expect(await keys.load()).toBeNull();
  });

  it.each<[string, Error]>([
    ['unreachable', offline()],
    ['too slow', new RemoteTimeoutError()],
  ])(
    'given the server %s, when the User confirms, then it says sync needs a connection and keeps the same recovery key (AF-05)',
    async (_case, error) => {
      // Arrange
      const { store, remote, keys } = await chosen();
      const shown = store.getState().status;
      remote.failNext('createVault', error);

      // Act
      await store.getState().confirm();

      // Assert
      expect(store.getState().status).toEqual({ ...shown, problem: { kind: 'offline' } });
      await store.getState().confirm();
      expect(store.getState().status).toEqual({ state: 'created' });
      expect(await keys.load()).not.toBeNull();
    },
  );

  it.each<[string, Error, string]>([
    [
      'an agent device',
      new AgentDeviceRefusedError('An agent device cannot create the vault. Use a full device.'),
      'agent-device',
    ],
    ['a vault the server deleted (UC-76)', new VaultDeletedError(null), 'vault-deleted'],
    ['a session that ended', new RemoteUnauthorizedError(), 'not-signed-in'],
    ['a server failing', new RemoteUnavailableError(), 'unavailable'],
    ['a refusal', new RemoteRefusedError(400, ['An envelope is not one Mosaic makes.']), 'unavailable'],
  ])('given %s, when the User confirms, then says why and stays on the recovery key', async (_case, error, kind) => {
    // Arrange
    const { store, remote } = await chosen();
    remote.failNext('createVault', error);

    // Act
    await store.getState().confirm();

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'confirming', problem: { kind } });
  });

  it('given secure storage refuses the keys, when the User confirms, then the app goes on to unlock the vault it created', async () => {
    // Arrange
    const { store } = setup({ storage: new FailingStorage() });
    await store.getState().choose(PASSPHRASE, PASSPHRASE);

    // Act
    await store.getState().confirm();

    // Assert
    expect(store.getState().status).toEqual({ state: 'unlock', reason: 'not-kept' });
  });

  it('given the projects cannot be read, when chosen, then says it is unavailable and asks again', async () => {
    // Arrange
    const projects: DeviceProjects = { list: () => Promise.reject(new Error('closed')) };
    const { store } = setup({ projects });

    // Act
    await store.getState().choose(PASSPHRASE, PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', problem: { kind: 'unavailable' } });
  });

  it('given no server, when a passphrase is chosen, then says there is none', async () => {
    // Arrange
    const store = createVaultSetupStore({ creation: null });

    // Act
    await store.getState().choose(PASSPHRASE, PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', problem: { kind: 'no-server' } });
  });

  it('given the keys being made, when chosen again or confirmed, then nothing more happens', async () => {
    // Arrange
    let release: () => void = () => undefined;
    const { remote, keys } = setup();
    const store = createVaultSetupStore({
      creation: () =>
        new VaultCreation({
          remote: () => remote,
          keys: () => Promise.resolve(keys),
          limits: { opsLimit: 1, memLimit: 8192 },
        }),
      yieldToRenderer: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    const first = store.getState().choose(PASSPHRASE, PASSPHRASE);

    // Act
    await store.getState().choose(PASSPHRASE, PASSPHRASE);
    await store.getState().confirm();
    await store.getState().cancel();

    // Assert
    expect(store.getState().status).toEqual({ state: 'preparing' });
    release();
    await first;
    expect(store.getState().status.state).toBe('confirming');
    expect(remote.calls).toEqual([]);
  });

  it('given the vault created, when the device signs out and the store is cancelled, then it asks for a passphrase again', async () => {
    // Arrange
    const { store } = await chosen();
    await store.getState().confirm();

    // Act
    await store.getState().cancel();

    // Assert
    expect(store.getState().status).toEqual({ state: 'choosing', problem: null });
  });
});
