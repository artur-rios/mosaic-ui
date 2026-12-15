import {
  AgentDeviceRefusedError,
  DEVICE_KEYS_SECRET,
  DEVICE_SESSION_SECRET,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  RecordStoreAccountCache,
  RemoteUnavailableError,
  SessionEndedError,
  type AccountDetails,
  type DeviceSession,
  type RecordStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataFolderUnusableError } from '../platform/errors';
import type { SessionTokens, SignedInAccounts } from '../services';
import { createFakeServices } from '../testing';
import { account, formatAccount, type AccountReport } from './account';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

const DETAILS: AccountDetails = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  createdAt: '2026-12-01T09:30:00+00:00',
  plan: null,
  storage: { storedBytes: 1536, quotaBytes: 5368709120, itemBytes: null },
};

interface Setup {
  stored?: DeviceSession | null;
  read?: () => Promise<AccountDetails>;
  readWith?: (session: SessionTokens) => Promise<AccountDetails>;
  server?: boolean;
  keychain?: boolean;
  dataFolder?: boolean;
}

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function setup({
  stored = STORED,
  read = () => Promise.resolve(DETAILS),
  readWith,
  server = true,
  keychain = true,
  dataFolder = true,
}: Setup = {}) {
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  const records = await createMemoryRecordStore();
  closers.push(records.close);
  const tokens: (string | null)[] = [];
  const readFake = vi.fn<(session: SessionTokens) => Promise<AccountDetails>>(async (session) => {
    if (readWith !== undefined) {
      return readWith(session);
    }
    tokens.push(await session.accessToken());
    return read();
  });
  const signedIn = (session: SessionTokens): SignedInAccounts => ({
    signOut: () => Promise.reject(new Error('Not expected.')),
    account: () => readFake(session),
    closeAccount: () => Promise.reject(new Error('Not expected.')),
  });
  const services = createFakeServices({
    signedIn: server ? signedIn : null,
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    chooseSecureStorage: () =>
      Promise.resolve(
        keychain
          ? { keychain: 'available', backend: 'keychain', storage }
          : { keychain: 'unavailable', backend: 'none', storage: null },
      ),
    openDataFolder: () =>
      dataFolder
        ? Promise.resolve({
            dataDir: '/home/user/.local/share/mosaic-cli',
            store: records.store,
            vault: new MemoryVaultStore(),
            trash: new MemoryVaultStore(),
            migration: { applied: 0, schemaVersion: 1 },
            close: () => undefined,
          })
        : Promise.reject(new DataFolderUnusableError('/home/user/.local/share/mosaic-cli')),
  });
  return { services, readFake, tokens, records: records.store, storage };
}

function cacheOf(records: RecordStore) {
  return new RecordStoreAccountCache(records);
}

describe('account', () => {
  it('given a signed-in CLI, when it reads the account, then reports the details with its access token and keeps them (UC-07)', async () => {
    // Arrange
    const { services, tokens, records } = await setup();
    const warnings: string[] = [];

    // Act
    const report = await account(services, (code) => warnings.push(code));

    // Assert
    expect(report).toEqual({ ...DETAILS, current: true, receivedAt: expect.any(String) as string });
    expect(tokens).toEqual(['access-1']);
    expect(warnings).toEqual([]);
    expect(await cacheOf(records).load()).toMatchObject({ accountId: 'account', details: DETAILS });
  });

  it('given details kept and the server unreachable, when the account is read, then reports them and warns they may be out of date (AF-01)', async () => {
    // Arrange
    const { services, records } = await setup({ read: () => Promise.reject(new RemoteUnavailableError()) });
    await cacheOf(records).save({ accountId: 'account', details: DETAILS, fetchedAt: '2026-12-03T08:00:00.000Z' });
    const warnings: { code: string; message: string }[] = [];

    // Act
    const report = await account(services, (code, message) => warnings.push({ code, message }));

    // Assert
    expect(report).toEqual({ ...DETAILS, current: false, receivedAt: '2026-12-03T08:00:00.000Z' });
    expect(warnings).toEqual([
      {
        code: 'account-out-of-date',
        message:
          'The server cannot be reached: these details were received at 2026-12-03T08:00:00.000Z and may be out of date.',
      },
    ]);
  });

  it('given nothing kept and the server unreachable, when the account is read, then fails as unreachable', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.reject(new RemoteUnavailableError()) });

    // Act
    const act = account(services, () => undefined);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('given the account closed from another device, when the account is read, then the CLI removes its session, keys and kept details (UC-08 step 5)', async () => {
    // Arrange
    const { services, storage, records } = await setup({
      // The server refuses the access token, and the renewal finds the session gone.
      readWith: async (session) => {
        await session.refused((await session.accessToken()) ?? '');
        return DETAILS;
      },
    });
    await loadOrCreateDeviceKeys(storage);
    await cacheOf(records).save({ accountId: 'account', details: DETAILS, fetchedAt: '2026-12-03T08:00:00.000Z' });

    // Act
    const act = account(services, () => undefined);

    // Assert
    await expect(act).rejects.toBeInstanceOf(SessionEndedError);
    expect(await storage.get(DEVICE_SESSION_SECRET)).toBeNull();
    expect(await storage.get(DEVICE_KEYS_SECRET)).toBeNull();
    expect(await cacheOf(records).load()).toBeNull();
  });

  it('given an agent device, when it reads the account, then it is refused', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.reject(new AgentDeviceRefusedError()) });

    // Act
    const act = account(services, () => undefined);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it('given a CLI that is not signed in, when it reads the account, then fails asking to sign in without reaching the server', async () => {
    // Arrange
    const { services, readFake } = await setup({ stored: null });

    // Act
    const act = account(services, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'not-signed-in' });
    expect(readFake).not.toHaveBeenCalled();
  });

  it('given no server, when the account is read, then fails naming the setting', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = account(services, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given no keychain and no key file, when the account is read, then fails as secure storage unavailable', async () => {
    // Arrange
    const { services } = await setup({ keychain: false });

    // Act
    const act = account(services, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
  });

  it('given a data folder that cannot be used, when the account is read, then reports the details all the same', async () => {
    // Arrange
    const { services } = await setup({ dataFolder: false });

    // Act
    const report = await account(services, () => undefined);

    // Assert
    expect(report).toMatchObject({ ...DETAILS, current: true });
  });
});

describe('formatAccount', () => {
  const report: AccountReport = { ...DETAILS, current: true, receivedAt: '2026-12-04T12:00:00.000Z' };

  it('given a self-hosted account with a quota, when formatted, then shows the details and the storage against it', () => {
    // Act
    const text = formatAccount(report);

    // Assert
    expect(text).toBe(
      [
        'Name:     Ada Lovelace',
        'Email:    ada@example.com',
        'Created:  2026-12-01',
        'Storage:  1.5 KB of 5 GB stored',
      ].join('\n'),
    );
  });

  it('given no quota, when formatted, then says there is no limit', () => {
    // Act
    const text = formatAccount({ ...report, storage: { storedBytes: 0, quotaBytes: null, itemBytes: null } });

    // Assert
    expect(text).toContain('Storage:  0 B stored, no limit');
  });

  it('given a name and email not known yet, when formatted, then says they come with the next sign-in', () => {
    // Act
    const text = formatAccount({ ...report, name: null, email: null });

    // Assert
    expect(text).toContain('Name:     not known yet: it shows after the next sign-in');
    expect(text).toContain('Email:    not known yet: it shows after the next sign-in');
  });

  it("given a plan the server's owner granted, when formatted, then it says it ends, or has no end, and never renews", () => {
    // Act
    const until = formatAccount({
      ...report,
      plan: { plan: 'SyncPlus', renewsAt: '2099-12-31T23:59:59+00:00', granted: true },
    });
    const forever = formatAccount({ ...report, plan: { plan: 'Sync', renewsAt: null, granted: true } });

    // Assert
    expect(until).toContain("Plan:     Sync Plus, granted by the server's owner, ends 2099-12-31");
    expect(forever).toContain("Plan:     Sync, granted by the server's owner, no end");
    expect(until).not.toContain('renews');
  });

  it('given a plan that renews, when formatted, then shows the plan and its renewal date', () => {
    // Act
    const text = formatAccount({ ...report, plan: { plan: 'SyncPro', renewsAt: '2027-01-01T00:00:00+00:00' } });

    // Assert
    expect(text).toContain('Plan:     Sync Pro, renews 2027-01-01');
  });

  it('given a server with payments and no subscription, when formatted, then says there is no plan yet', () => {
    // Act
    const text = formatAccount({ ...report, plan: { plan: null, renewsAt: null } });

    // Assert
    expect(text).toContain('Plan:     no plan yet');
  });
});
