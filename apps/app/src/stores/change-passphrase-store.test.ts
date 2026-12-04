import {
  AgentDeviceRefusedError,
  NotSignedInError,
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
  VaultPassphraseChange,
  VaultUnlock,
  WrappedKeyUnreadableError,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createChangePassphraseStore, type ChangePassphraseProblem } from './change-passphrase-store';

const PASSPHRASE = 'a long and quiet river';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';
const LIGHT = { opsLimit: 1, memLimit: 8192 };

/** An unlocked full device: it created the vault on `remote`, as UC-09 makes it, and holds its keys. */
async function setup(options: { locked?: boolean } = {}) {
  const remote = new MemoryRemote();
  const keys = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(keys), limits: LIGHT });
  await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();
  remote.calls.length = 0;
  const held = options.locked === true ? new VaultKeyStore(new MemorySecureStorage()) : keys;
  const change = new VaultPassphraseChange({ remote: () => remote, keys: () => Promise.resolve(held), limits: LIGHT });
  const yields: string[] = [];
  const store = createChangePassphraseStore({
    change: () => change,
    yieldToRenderer: () => {
      yields.push(store.getState().status.state);
      return Promise.resolve();
    },
  });
  return { store, remote, yields };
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

describe('createChangePassphraseStore', () => {
  it('given a new store, when read, then it asks for the current passphrase and the new one twice (step 1)', () => {
    // Act
    const store = createChangePassphraseStore({ change: null });

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given the passphrases, when changed, then says it takes a moment while the key is derived, and the new passphrase opens the vault (main flow)', async () => {
    // Arrange
    const { store, remote, yields } = await setup();

    // Act
    await store.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(yields).toEqual(['changing']);
    expect(store.getState().status).toEqual({ state: 'changed' });
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
    expect(await unlocks(remote, PASSPHRASE)).toBe(false);
  });

  it('given a wrong current passphrase, when changed, then says so and nothing changes (AF-01)', async () => {
    // Arrange
    const { store, remote } = await setup();

    // Act
    await store.getState().change('a long and quiet river at noon', NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'passphrase-wrong' } });
    expect(await unlocks(remote, PASSPHRASE)).toBe(true);
  });

  it.each<[string, string, string, string, ChangePassphraseProblem]>([
    ['the new entries differ', PASSPHRASE, NEW_PASSPHRASE, 'a bright and windy hill', { kind: 'passphrase-mismatch' }],
    ['the new entries are empty', PASSPHRASE, '', '', { kind: 'passphrase-empty' }],
    ['the current passphrase is empty', '', NEW_PASSPHRASE, NEW_PASSPHRASE, { kind: 'current-empty' }],
  ])(
    'given %s, when changed, then asks again and nothing reaches the remote (AF-02)',
    async (_case, current, next, repeated, problem) => {
      // Arrange
      const { store, remote } = await setup();

      // Act
      await store.getState().change(current, next, repeated);

      // Assert
      expect(store.getState().status).toEqual({ state: 'entering', problem });
      expect(remote.calls).toEqual([]);
    },
  );

  it('given a device that holds no vault key, when changed, then says to unlock the vault first', async () => {
    // Arrange
    const { store } = await setup({ locked: true });

    // Act
    await store.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'locked' } });
  });

  it.each<[string, Error, ChangePassphraseProblem]>([
    ['an unreachable server', offline(), { kind: 'offline' }],
    ['a server that does not answer in time', new RemoteTimeoutError(), { kind: 'offline' }],
    ['a change made meanwhile on another device', new RemoteEnvelopeChangedError(), { kind: 'changed-elsewhere' }],
    ['no vault', new VaultNotFoundError(), { kind: 'no-vault' }],
    ['an agent device', new AgentDeviceRefusedError(), { kind: 'agent-device' }],
    ['an ended session', new SessionEndedError(), { kind: 'not-signed-in' }],
    ['a refused session', new RemoteUnauthorizedError(), { kind: 'not-signed-in' }],
    ['no session', new NotSignedInError(), { kind: 'not-signed-in' }],
    ['an envelope this version cannot read', new WrappedKeyUnreadableError(), { kind: 'unreadable' }],
    ['too many changes', new TooManyAttemptsError(42), { kind: 'too-many-attempts', retryAfterSeconds: 42 }],
    ['a server error', new RemoteUnavailableError(), { kind: 'unavailable' }],
    ['another refusal', new RemoteRefusedError(400, ['An envelope is not one Mosaic makes.']), { kind: 'unavailable' }],
  ])('given %s, when changed, then says why (AF-03 offline)', async (_case, error, problem) => {
    // Arrange
    const { store, remote } = await setup();
    remote.failNext('replacePassphraseEnvelope', error);

    // Act
    await store.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem });
    expect(await unlocks(remote, PASSPHRASE)).toBe(true);
  });

  it('given no server, when changed, then says the app has none', async () => {
    // Arrange
    const store = createChangePassphraseStore({ change: null });

    // Act
    await store.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-server' } });
  });

  it('given a change under way, when asked to change again, then the second is ignored', async () => {
    // Arrange
    const remote = new MemoryRemote();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = createChangePassphraseStore({
      change: () =>
        new VaultPassphraseChange({
          remote: () => remote,
          keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
        }),
      yieldToRenderer: () => held,
    });

    // Act
    const first = store.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);
    await store.getState().change(PASSPHRASE, 'another', 'another');
    const during = store.getState().status;
    release();
    await first;

    // Assert
    expect(during).toEqual({ state: 'changing' });
    expect(store.getState().status).toEqual({ state: 'entering', problem: { kind: 'locked' } });
  });

  it('given a changed passphrase, when reset, then asks again from the start', async () => {
    // Arrange
    const { store } = await setup();
    await store.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Act
    store.getState().reset();

    // Assert
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given a change under way, when reset, then the change still says how it went', async () => {
    // Arrange
    const { store, remote } = await setup();
    const resetting = createChangePassphraseStore({
      change: () =>
        new VaultPassphraseChange({
          remote: () => remote,
          keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
        }),
      yieldToRenderer: () => {
        resetting.getState().reset();
        return Promise.resolve();
      },
    });

    // Act
    await resetting.getState().change(PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE);

    // Assert
    expect(resetting.getState().status).toEqual({ state: 'entering', problem: { kind: 'locked' } });
    expect(store.getState().status).toEqual({ state: 'entering', problem: null });
  });
});
