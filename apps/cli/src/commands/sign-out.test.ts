import {
  DEVICE_KEYS_SECRET,
  DEVICE_SESSION_SECRET,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  RecordStoreAccountCache,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SessionEndedError,
  type DeviceSession,
  type PendingUploads,
} from '@mosaic/core';
import { createMemoryRecordStore, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import type { SessionTokens, SignedInAccounts } from '../services';
import { createFakeServices } from '../testing';
import { formatSignOut, signOut, SignOutCancelledError } from './sign-out';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

interface Setup {
  stored?: DeviceSession | null;
  endSession?: (session: SessionTokens) => Promise<void>;
  server?: boolean;
  keychain?: boolean;
  pending?: number;
  terminal?: Terminal;
}

async function setup({
  stored = STORED,
  endSession = () => Promise.resolve(),
  server = true,
  keychain = true,
  pending = 0,
  terminal,
}: Setup = {}) {
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  await loadOrCreateDeviceKeys(storage);
  const tokens: (string | null)[] = [];
  const signOutFake = vi.fn<(session: SessionTokens) => Promise<void>>(async (session) => {
    tokens.push(await session.accessToken());
    await endSession(session);
  });
  const signedIn = (session: SessionTokens): SignedInAccounts => ({
    signOut: () => signOutFake(session),
    account: () => Promise.reject(new Error('Not expected.')),
    closeAccount: () => Promise.reject(new Error('Not expected.')),
  });
  const renewSession = vi.fn<(token: string) => Promise<DeviceSession>>(() => Promise.reject(new SessionEndedError()));
  const pendingUploads: PendingUploads = { count: () => Promise.resolve(pending) };
  const services = createFakeServices({
    signedIn: server ? signedIn : null,
    sessions: server ? () => ({ renewSession }) : null,
    pendingUploads,
    ...(terminal === undefined ? {} : { terminal }),
    chooseSecureStorage: () =>
      Promise.resolve(
        keychain
          ? { keychain: 'available', backend: 'keychain', storage }
          : { keychain: 'unavailable', backend: 'none', storage: null },
      ),
  });
  return { services, storage, signOutFake, tokens, renewSession };
}

function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

async function holdsNoSignInSecrets(storage: MemorySecureStorage) {
  expect(await storage.get(DEVICE_SESSION_SECRET)).toBeNull();
  expect(await storage.get(DEVICE_KEYS_SECRET)).toBeNull();
}

const warn = () => undefined;

describe('signOut', () => {
  it('given a signed-in CLI, when it signs out, then the server ends its session with its access token and its secrets are removed (main flow)', async () => {
    // Arrange
    const { services, storage, signOutFake, tokens } = await setup();

    // Act
    const report = await signOut(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'ended' });
    expect(signOutFake).toHaveBeenCalledOnce();
    expect(tokens).toEqual(['access-1']);
    await holdsNoSignInSecrets(storage);
  });

  it('given a session the server already ended, when the CLI signs out, then it counts as ended and the secrets are removed', async () => {
    // Arrange
    const { services, storage } = await setup({ endSession: () => Promise.reject(new RemoteUnauthorizedError()) });

    // Act
    const report = await signOut(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'ended' });
    await holdsNoSignInSecrets(storage);
  });

  it('given an expired access token whose session has ended, when the CLI signs out, then the renewal finds it ended and the secrets are removed', async () => {
    // Arrange
    const { services, storage, renewSession } = await setup({
      stored: { ...STORED, accessTokenExpiresAt: '2000-01-01T00:00:00Z' },
    });

    // Act
    const report = await signOut(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'ended' });
    expect(renewSession).toHaveBeenCalledExactlyOnceWith('renewal-1');
    await holdsNoSignInSecrets(storage);
  });

  it('given the server unreachable, when the CLI signs out, then its secrets are removed and the session is left to expire (AF-02)', async () => {
    // Arrange
    const { services, storage } = await setup({ endSession: () => Promise.reject(new RemoteUnavailableError()) });

    // Act
    const report = await signOut(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'not-ended' });
    await holdsNoSignInSecrets(storage);
  });

  it('given no server configured, when a signed-in CLI signs out, then its secrets are removed and its session is not ended', async () => {
    // Arrange
    const { services, storage } = await setup({ server: false });

    // Act
    const report = await signOut(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'not-ended' });
    await holdsNoSignInSecrets(storage);
  });

  it('given a CLI that is not signed in, when it signs out, then the server is not asked and it answers there was no session', async () => {
    // Arrange
    const { services, storage, signOutFake } = await setup({ stored: null });

    // Act
    const report = await signOut(services, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'none' });
    expect(signOutFake).not.toHaveBeenCalled();
    await holdsNoSignInSecrets(storage);
  });

  it('given no keychain and no key file, when the CLI signs out, then it fails saying how to opt in', async () => {
    // Arrange
    const { services } = await setup({ keychain: false });

    // Act
    const act = signOut(services, { input: false }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
  });

  it.each([
    ['--no-input', { input: false }, true],
    ['input that is not a terminal', { input: true }, false],
  ])(
    'given changes waiting and %s, when the CLI signs out without --yes, then it fails naming --yes and nothing is signed out (FR-CL-10, AF-01)',
    async (_case, options, interactive) => {
      // Arrange
      const { terminal, ask } = terminalAnswering('y');
      const { services, storage, signOutFake } = await setup({
        pending: 3,
        terminal: { ...terminal, interactive },
      });

      // Act
      const error = await signOut(services, options, warn).catch((caught: unknown) => caught);

      // Assert
      expect(error).toBeInstanceOf(UsageError);
      expect((error as UsageError).message).toBe(
        '3 changes have not been uploaded yet. Pass --yes to sign out anyway.',
      );
      expect(ask).not.toHaveBeenCalled();
      expect(signOutFake).not.toHaveBeenCalled();
      expect(await new DeviceSessionStore(storage).load()).toEqual(STORED);
    },
  );

  it('given changes waiting and --yes, when the CLI signs out, then it signs out without asking', async () => {
    // Arrange
    const { terminal, ask } = terminalAnswering('n');
    const { services, storage } = await setup({ pending: 3, terminal });

    // Act
    const report = await signOut(services, { input: true, yes: true }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'ended' });
    expect(ask).not.toHaveBeenCalled();
    await holdsNoSignInSecrets(storage);
  });

  it.each(['y', 'Y', 'yes', ' YES '])(
    'given changes waiting at a terminal, when the person answers %j, then the CLI signs out',
    async (answer) => {
      // Arrange
      const { terminal, ask } = terminalAnswering(answer);
      const { services, storage } = await setup({ pending: 1, terminal });

      // Act
      const report = await signOut(services, { input: true }, warn);

      // Assert
      expect(report.serverSession).toBe('ended');
      expect(ask).toHaveBeenCalledExactlyOnceWith('1 change has not been uploaded yet. Sign out anyway? [y/N] ');
      await holdsNoSignInSecrets(storage);
    },
  );

  it.each(['', 'n', 'no', 'later'])(
    'given changes waiting at a terminal, when the person answers %j, then nothing is signed out (AF-01)',
    async (answer) => {
      // Arrange
      const { terminal } = terminalAnswering(answer);
      const { services, storage, signOutFake } = await setup({ pending: 2, terminal });

      // Act
      const act = signOut(services, { input: true }, warn);

      // Assert
      await expect(act).rejects.toBeInstanceOf(SignOutCancelledError);
      await expect(act).rejects.toThrow('Nothing was signed out.');
      expect(signOutFake).not.toHaveBeenCalled();
      expect(await new DeviceSessionStore(storage).load()).toEqual(STORED);
      expect(await storage.get(DEVICE_KEYS_SECRET)).not.toBeNull();
    },
  );
});

describe('formatSignOut', () => {
  it.each([
    ['ended', "Signed out: this device's session has ended, and its session and keys were removed from this computer."],
    [
      'not-ended',
      'Signed out on this computer: its session and keys were removed. The server could not be reached, so the session ends when its renewal token expires, or when you remove this device from another one.',
    ],
    ['none', 'This CLI was not signed in: nothing of an account is left on this computer.'],
  ] as const)('given the server session %s, when formatted, then says so', (serverSession, text) => {
    // Act
    const formatted = formatSignOut({ signedOut: true, serverSession });

    // Assert
    expect(formatted).toBe(text);
  });

  it('given account details kept in the data folder, when the CLI signs out, then they are removed (UC-07)', async () => {
    // Arrange
    const records = await createMemoryRecordStore();
    const cache = new RecordStoreAccountCache(records.store);
    await cache.save({
      accountId: 'account',
      details: {
        name: 'Ada Lovelace',
        email: 'ada@example.com',
        createdAt: '2026-12-01T09:30:00+00:00',
        plan: null,
        storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
      },
      fetchedAt: '2026-12-03T08:00:00.000Z',
    });
    const { services } = await setup();
    const closed = vi.fn();
    const withFolder = {
      ...services,
      openDataFolder: () =>
        Promise.resolve({
          dataDir: '/home/user/.local/share/mosaic-cli',
          store: records.store,
          vault: new MemoryVaultStore(),
          trash: new MemoryVaultStore(),
          migration: { applied: 0, schemaVersion: 1 },
          close: closed,
        }),
    };

    // Act
    await signOut(withFolder, { input: false }, warn);

    // Assert
    expect(await cache.load()).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
    records.close();
  });

  it('given a data folder that cannot be used, when the CLI signs out, then it signs out all the same', async () => {
    // Arrange
    const { services, storage } = await setup();
    const withoutFolder = { ...services, openDataFolder: () => Promise.reject(new Error('locked')) };

    // Act
    const report = await signOut(withoutFolder, { input: false }, warn);

    // Assert
    expect(report).toEqual({ signedOut: true, serverSession: 'ended' });
    await holdsNoSignInSecrets(storage);
  });
});
