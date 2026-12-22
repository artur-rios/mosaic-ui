import {
  DEVICE_SESSION_SECRET,
  DeviceSessionStore,
  RemoteUnavailableError,
  SessionEndedError,
  TooManyAttemptsError,
  type DeviceSession,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { SessionAccounts } from '../services';
import { createFakeServices } from '../testing';
import { formatRenewSession, openDeviceSessions, renewSession } from './session';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const RENEWED: DeviceSession = {
  ...STORED,
  accessToken: 'access-2',
  accessTokenExpiresAt: '2026-12-04T13:15:00Z',
  renewalToken: 'renewal-2',
  renewalTokenExpiresAt: '2027-01-03T13:00:00Z',
};

interface Setup {
  stored?: DeviceSession | null;
  renew?: (renewalToken: string) => Promise<DeviceSession>;
  server?: boolean;
  keychain?: boolean;
}

async function setup({
  stored = STORED,
  renew = () => Promise.resolve(RENEWED),
  server = true,
  keychain = true,
}: Setup = {}) {
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  const renewSessionFake = vi.fn<(renewalToken: string) => Promise<DeviceSession>>(renew);
  const accounts: SessionAccounts = { renewSession: renewSessionFake };
  const services = createFakeServices({
    sessions: server ? () => accounts : null,
    chooseSecureStorage: () =>
      Promise.resolve(
        keychain
          ? { keychain: 'available', backend: 'keychain', storage }
          : { keychain: 'unavailable', backend: 'none', storage: null },
      ),
  });
  return { services, storage, renewSessionFake };
}

const warn = () => undefined;

describe('renewSession', () => {
  it('given a stored session, when renewed, then the renewal token is spent, the new session stored and only its expiries reported', async () => {
    // Arrange
    const { services, storage, renewSessionFake } = await setup();

    // Act
    const report = await renewSession(services, warn);

    // Assert
    expect(renewSessionFake).toHaveBeenCalledExactlyOnceWith('renewal-1');
    expect(await new DeviceSessionStore(storage).load()).toEqual(RENEWED);
    expect(report).toEqual({
      accountId: 'account',
      deviceId: 'device',
      accessTokenExpiresAt: '2026-12-04T13:15:00Z',
      renewalTokenExpiresAt: '2027-01-03T13:00:00Z',
    });
    expect(JSON.stringify(report)).not.toContain('access-2');
    expect(JSON.stringify(report)).not.toContain('renewal-2');
  });

  it('given the session has ended, when renewed, then the stored session is removed and the error says to sign in again (AF-01)', async () => {
    // Arrange
    const { services, storage } = await setup({ renew: () => Promise.reject(new SessionEndedError()) });

    // Act
    const act = renewSession(services, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(SessionEndedError);
    expect(await storage.get(DEVICE_SESSION_SECRET)).toBeNull();
  });

  it('given Heimdall unavailable, when renewed, then it fails as unavailable and the session is kept (AF-03)', async () => {
    // Arrange
    const { services, storage } = await setup({ renew: () => Promise.reject(new RemoteUnavailableError()) });

    // Act
    const act = renewSession(services, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(await new DeviceSessionStore(storage).load()).toEqual(STORED);
  });

  it('given too many renewals, when renewed, then it fails with the wait and the session is kept (NFR-08)', async () => {
    // Arrange
    const { services, storage } = await setup({ renew: () => Promise.reject(new TooManyAttemptsError(42)) });

    // Act
    const act = renewSession(services, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'too-many-attempts', retryAfterSeconds: 42 });
    expect(await new DeviceSessionStore(storage).load()).toEqual(STORED);
  });

  it('given no stored session, when renewed, then the device is not signed in and nothing is sent', async () => {
    // Arrange
    const { services, renewSessionFake } = await setup({ stored: null });

    // Act
    const act = renewSession(services, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'not-signed-in' });
    expect(renewSessionFake).not.toHaveBeenCalled();
  });

  it('given no server, when renewed, then it says to name one', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = renewSession(services, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given no keychain, when renewed, then it fails for want of secure storage', async () => {
    // Arrange
    const { services } = await setup({ keychain: false });

    // Act
    const act = renewSession(services, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
  });
});

describe('openDeviceSessions', () => {
  it('given a stored session about to expire, when a command asks for its access token, then it is renewed through the stored session first', async () => {
    // Arrange
    const { services, storage } = await setup({ stored: { ...STORED, accessTokenExpiresAt: '2000-01-01T00:00:00Z' } });

    // Act
    const token = await (await openDeviceSessions(services, warn)).accessToken();

    // Assert
    expect(token).toBe('access-2');
    expect(await new DeviceSessionStore(storage).load()).toEqual(RENEWED);
  });
});

describe('formatRenewSession', () => {
  it('given a renewal, when formatted, then it says until when the session works', () => {
    // Act
    const text = formatRenewSession({
      accountId: 'account',
      deviceId: 'device',
      accessTokenExpiresAt: '2026-12-04T13:15:00Z',
      renewalTokenExpiresAt: '2027-01-03T13:00:00Z',
    });

    // Assert
    expect(text).toBe(
      'Renewed the session of device device in account account.\nIt works until 2027-01-03T13:00:00Z, renewed as it is used.',
    );
  });
});
