import {
  AgentDeviceRefusedError,
  formatRecoveryKey,
  generateRecoveryKey,
  NotSignedInError,
  PersonalKeyUnknownError,
  RemoteEnvelopeChangedError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  TooManyAttemptsError,
  VaultCreation,
  VaultKeyStore,
  VaultNotFoundError,
  VaultRecovery,
  VaultUnlock,
  WrappedKeyUnreadableError,
  VaultDeletedError,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createVaultRecoveryStore, type VaultRecoveryProblem } from './vault-recovery-store';

const FORGOTTEN = 'a long and quiet river';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';
const LIGHT = { opsLimit: 1, memLimit: 8192 };

class RefusingStorage extends MemorySecureStorage {
  override set(): Promise<void> {
    return Promise.reject(new Error('The keyring is locked.'));
  }
}

/** A vault created on another device, as UC-09 makes it, and this device, which holds none of its keys. */
async function setup(options: { storage?: MemorySecureStorage } = {}) {
  const remote = new MemoryRemote();
  const creator = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(creator), limits: LIGHT });
  const prepared = await creation.prepare(FORGOTTEN, FORGOTTEN);
  const recoveryKey = prepared.recoveryKey;
  await prepared.store();
  remote.calls.length = 0;
  const keys = new VaultKeyStore(options.storage ?? new MemorySecureStorage());
  const recovery = new VaultRecovery({ remote: () => remote, keys: () => Promise.resolve(keys), limits: LIGHT });
  const yields: string[] = [];
  const store = createVaultRecoveryStore({
    recover: () => recovery,
    yieldToRenderer: () => {
      yields.push(store.getState().status.state);
      return Promise.resolve();
    },
  });
  return { store, remote, keys, recoveryKey, yields };
}

/** Whether `passphrase` unlocks the remote's vault on a new device (UC-10). */
async function unlocks(remote: MemoryRemote, passphrase: string): Promise<boolean> {
  const unlock = new VaultUnlock({
    remote: () => remote,
    keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
  });
  try {
    await unlock.unlock(passphrase);
    return true;
  } catch {
    return false;
  }
}

function offline() {
  return new RemoteUnavailableError({ cause: new TypeError('Failed to fetch') });
}

describe('createVaultRecoveryStore', () => {
  it('given a new store, when read, then it asks for the recovery key and a new passphrase twice (step 1)', () => {
    // Act
    const store = createVaultRecoveryStore({ recover: null });

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given the recovery key and a new passphrase, when recovered, then says it takes a moment, the device holds the keys and the new passphrase opens the vault (main flow)', async () => {
    // Arrange
    const { store, remote, keys, recoveryKey, yields } = await setup();

    // Act
    await store.getState().recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(yields).toEqual(['recovering']);
    expect(store.getState().status).toEqual({ state: 'recovered' });
    expect(await keys.load()).not.toBeNull();
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
    expect(await unlocks(remote, FORGOTTEN)).toBe(false);
  });

  it('given a well-formed recovery key that is not this vault’s, when recovered, then says it is wrong and nothing changes (AF-01)', async () => {
    // Arrange
    const { store, remote, keys } = await setup();

    // Act
    await store.getState().recover(formatRecoveryKey(await generateRecoveryKey()), NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'recovery-key-wrong' } });
    expect(await keys.load()).toBeNull();
    expect(await unlocks(remote, FORGOTTEN)).toBe(true);
  });

  it.each<[string, string, string, string, VaultRecoveryProblem]>([
    [
      'text that is not a recovery key',
      'not a recovery key',
      NEW_PASSPHRASE,
      NEW_PASSPHRASE,
      { kind: 'recovery-key-invalid' },
    ],
    ['no recovery key', '', NEW_PASSPHRASE, NEW_PASSPHRASE, { kind: 'recovery-key-empty' }],
    ['new entries that differ', 'KEY', NEW_PASSPHRASE, 'a bright and windy hill', { kind: 'passphrase-mismatch' }],
    ['an empty new passphrase', 'KEY', '', '', { kind: 'passphrase-empty' }],
  ])(
    'given %s, when recovered, then asks again and nothing reaches the remote (AF-01, AF-02)',
    async (_case, typedKey, next, repeated, problem) => {
      // Arrange
      const { store, remote, recoveryKey } = await setup();

      // Act
      await store.getState().recover(typedKey === 'KEY' ? recoveryKey : typedKey, next, repeated);

      // Assert
      expect(store.getState().status).toEqual({ state: 'entering', problem });
      expect(remote.calls).toEqual([]);
    },
  );

  it.each<[string, Error, VaultRecoveryProblem]>([
    ['an unreachable server', offline(), { kind: 'offline' }],
    ['a server that does not answer in time', new RemoteTimeoutError(), { kind: 'offline' }],
    ['a change made meanwhile on another device', new RemoteEnvelopeChangedError(), { kind: 'changed-elsewhere' }],
    ['no vault', new VaultNotFoundError(), { kind: 'no-vault' }],
    ['a vault the server deleted (UC-76)', new VaultDeletedError(null), { kind: 'vault-deleted' }],
    ['an agent device', new AgentDeviceRefusedError(), { kind: 'agent-device' }],
    ['an ended session', new SessionEndedError(), { kind: 'not-signed-in' }],
    ['a refused session', new RemoteUnauthorizedError(), { kind: 'not-signed-in' }],
    ['no session', new NotSignedInError(), { kind: 'not-signed-in' }],
    ['an envelope this version cannot read', new WrappedKeyUnreadableError(), { kind: 'unreadable' }],
    ['keys without a single personal one', new PersonalKeyUnknownError(), { kind: 'personal-key-unknown' }],
    ['too many changes', new TooManyAttemptsError(42), { kind: 'too-many-attempts', retryAfterSeconds: 42 }],
    ['a server error', new RemoteUnavailableError(), { kind: 'unavailable' }],
    ['another refusal', new RemoteRefusedError(400, ['An envelope is not one Mosaic makes.']), { kind: 'unavailable' }],
  ])('given %s, when recovered, then says why and nothing changes (AF-03 offline)', async (_case, error, problem) => {
    // Arrange
    const { store, remote, keys, recoveryKey } = await setup();
    remote.failNext('replacePassphraseEnvelope', error);

    // Act
    await store.getState().recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem });
    expect(await keys.load()).toBeNull();
    expect(await unlocks(remote, FORGOTTEN)).toBe(true);
  });

  it('given secure storage that refuses the keys, when recovered, then says the new passphrase is set and to unlock with it', async () => {
    // Arrange
    const { store, remote, recoveryKey } = await setup({ storage: new RefusingStorage() });

    // Act
    await store.getState().recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'not-kept' } });
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given no server, when recovered, then says the app has none', async () => {
    // Arrange
    const store = createVaultRecoveryStore({ recover: null });

    // Act
    await store.getState().recover('0000-0000-0000-0000-0000-0000-0000-0000', NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-server' } });
  });

  it('given a recovery under way, when asked to recover again, then the second is ignored', async () => {
    // Arrange
    const { remote, recoveryKey } = await setup();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = createVaultRecoveryStore({
      recover: () =>
        new VaultRecovery({
          remote: () => remote,
          keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
          limits: LIGHT,
        }),
      yieldToRenderer: () => held,
    });

    // Act
    const first = store.getState().recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);
    await store.getState().recover(recoveryKey, 'another', 'another');
    const during = store.getState().status;
    release();
    await first;

    // Assert
    expect(during).toEqual({ state: 'recovering' });
    expect(store.getState().status).toEqual({ state: 'recovered' });
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given a recovered vault, when reset, then asks again from the start', async () => {
    // Arrange
    const { store, recoveryKey } = await setup();
    await store.getState().recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Act
    store.getState().reset();

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given a recovery under way, when reset, then the recovery still says how it went', async () => {
    // Arrange
    const { remote, recoveryKey } = await setup();
    const resetting = createVaultRecoveryStore({
      recover: () =>
        new VaultRecovery({
          remote: () => remote,
          keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
          limits: LIGHT,
        }),
      yieldToRenderer: () => {
        resetting.getState().reset();
        return Promise.resolve();
      },
    });

    // Act
    await resetting.getState().recover(recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(resetting.getState().status).toEqual({ state: 'recovered' });
  });
});
