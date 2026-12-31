import {
  AttachmentTooLargeError,
  DEVICE_KEYS_SECRET,
  DEVICE_SESSION_SECRET,
  InvalidServerAddressError,
  noteLinkFile,
  noteTag,
  noteText,
  PendingChangesError,
  RecordStoreAccountCache,
  RecordStoreCalendarFeeds,
  SERVER_MESSAGES,
  ServerRemote,
  passphraseBytes,
  randomKey,
  sealKey,
  toBase64,
  VAULT_KEYS_SECRET,
  VaultKeyStore,
  wrapContentKey,
  wrapVaultKey,
  unwrapVaultKey,
  fromBase64,
  formatRecoveryKey,
  generateRecoveryKey,
  deviceTimeZone,
  wallClock,
  POMODORO_SESSION_KIND,
  writeSessionRecord,
  type FetchLike,
  type ScheduledReminder,
} from '@mosaic/core';
import { FakeLiveConnection, MemoryVaultStore, RecordingNotifier } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import type { GoogleClients, GoogleIdentity } from './google-identity';
import { createAppServices } from './services';
import { memoryPlatform } from './testing/memory-platform';

const BUILD: BuildConfig = {
  serverUrl: 'https://mosaic-api.example.com',
  googleClientId: null,
  googleDesktopClientId: null,
  googleDesktopClientSecret: null,
  dropboxAppKey: null,
  dropboxTestApiUrl: null,
  microsoftClientId: null,
};

describe('createAppServices', () => {
  it('given a configured server, when its remote is used, then requests go through the platform fetch', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{"version":"0.9.0"}', { status: 200 })));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });

    // Act
    const about = await services.server?.().about();

    // Assert
    expect(about).toEqual({ version: '0.9.0' });
    expect(fetch).toHaveBeenCalledWith('https://mosaic-api.example.com/api/about', expect.anything());
  });

  it('given a configured server, when its remote is asked for twice, then answers the same remote', () => {
    // Arrange
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Act
    const first = services.server?.();
    const second = services.server?.();

    // Assert
    expect(first).toBeInstanceOf(ServerRemote);
    expect(second).toBe(first);
  });

  it('given a server address that is not HTTPS, when its remote is asked for, then fails naming the address', () => {
    // Arrange
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: 'http://mosaic-api.example.com' },
      platform: memoryPlatform('desktop'),
    });

    // Act
    const act = () => services.server?.();

    // Assert
    expect(act).toThrow(InvalidServerAddressError);
  });

  it('given no configured server, when composed, then has no server and keeps the version and platform', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform('android'),
    });

    // Assert
    expect(services).toMatchObject({ version: '0.1.0', platform: 'android', serverUrl: null, server: null });
  });

  it("given the platform's database, when the record store is asked for, then it is migrated once and shared", async () => {
    // Arrange
    const platform = memoryPlatform();
    const openSqlExecutor = vi.spyOn(platform, 'openSqlExecutor');
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const [first, second] = await Promise.all([services.recordStore(), services.recordStore()]);

    // Assert
    expect(second).toBe(first);
    expect(await first.schemaVersion()).toBeGreaterThan(0);
    expect(openSqlExecutor).toHaveBeenCalledTimes(1);
  });

  it('given a database that failed to open, when asked for again, then tries again', async () => {
    // Arrange
    const platform = memoryPlatform();
    const working = platform.openSqlExecutor;
    platform.openSqlExecutor = vi
      .fn<typeof working>()
      .mockRejectedValueOnce(new Error('Another tab holds the database.'))
      .mockImplementation(working);
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const first = services.recordStore();
    await expect(first).rejects.toThrow('Another tab holds the database.');
    const second = await services.recordStore();

    // Assert
    expect(await second.schemaVersion()).toBeGreaterThan(0);
  });

  it("given the platform's stores, when asked for, then answers the platform's vault, secrets and notifier", async () => {
    // Arrange
    const platform = memoryPlatform();
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const vault = await services.vaultStore();
    const secrets = await services.secureStorage();

    // Assert
    expect(await vault.list()).toEqual([]);
    expect(await secrets.get('vault-key')).toBeNull();
    expect(services.notifier).toBe(platform.notifier);
  });

  it('given a platform with an updater, when composed, then answers it, and none where there is no updater', () => {
    // Arrange
    const updater = { check: () => Promise.resolve(null) };

    // Act
    const desktop = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('desktop', { updater }),
    });
    const web = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(desktop.updater).toBe(updater);
    expect(web.updater).toBeNull();
  });

  it('given a configured server, when its account endpoints are used, then they go through the platform fetch', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{"data":{"valid":true}}', { status: 200 })));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });

    // Act
    const valid = await services.accounts?.().checkInvitation('ABCD-EFGH-IJKL');

    // Assert
    expect(valid).toBe(true);
    expect(fetch).toHaveBeenCalledWith('https://mosaic-api.example.com/api/auth/invitations/check', expect.anything());
    expect(services.accounts?.()).toBe(services.accounts?.());
  });

  it("given a configured server, when its offer is read, then it asks the server's plans without a token (UC-71)", async () => {
    // Arrange
    const answer = { data: { paymentsEnabled: false, plans: [], limits: { quotaBytes: null, itemBytes: null } } };
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response(JSON.stringify(answer), { status: 200 })));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });

    // Act
    const offer = await services.serverOffer?.().read();

    // Assert
    expect(offer?.paymentsEnabled).toBe(false);
    expect(fetch).toHaveBeenCalledWith('https://mosaic-api.example.com/api/server', expect.anything());
  });

  it('given no configured server, when composed, then there are no plans to read (UC-71)', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.serverOffer).toBeNull();
  });

  it('given no configured server, when composed, then has no account endpoints', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.accounts).toBeNull();
  });

  it("given a server, when composed, then answers the platform's Google identity for the build's Google clients", () => {
    // Arrange
    const identity: GoogleIdentity = { kind: 'prompt', obtainIdToken: () => Promise.resolve('token') };
    const googleIdentity = vi.fn<(clients: GoogleClients) => GoogleIdentity | null>(() => identity);
    const buildConfig: BuildConfig = {
      ...BUILD,
      googleClientId: 'web-client',
      googleDesktopClientId: 'desktop-client',
      googleDesktopClientSecret: 'desktop-secret',
    };

    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig,
      platform: memoryPlatform('desktop', { googleIdentity }),
    });

    // Assert
    expect(services.googleIdentity).toBe(identity);
    expect(googleIdentity).toHaveBeenCalledWith({
      webClientId: 'web-client',
      desktopClientId: 'desktop-client',
      desktopClientSecret: 'desktop-secret',
    });
  });

  it('given no server, or a platform that cannot sign in to Google, when composed, then Google sign-in is not offered', () => {
    // Arrange
    const googleIdentity = vi.fn(() => ({ kind: 'prompt', obtainIdToken: () => Promise.resolve('token') }) as const);

    // Act
    const noServer = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null, googleClientId: 'web-client' },
      platform: memoryPlatform('web', { googleIdentity }),
    });
    const noIdentity = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(noServer.googleIdentity).toBeNull();
    expect(googleIdentity).not.toHaveBeenCalled();
    expect(noIdentity.googleIdentity).toBeNull();
  });

  it("given the platform's secure storage, when the device keys and session are asked for, then both are kept there", async () => {
    // Arrange
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Act
    const keys = await services.deviceKeys();
    const again = await services.deviceKeys();
    const sessions = await services.deviceSessions();
    await sessions.save({
      accountId: 'account',
      deviceId: 'device',
      accessToken: 'access',
      accessTokenExpiresAt: '2026-12-04T12:15:00Z',
      renewalToken: 'renewal',
      renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
    });

    // Assert
    expect(again).toBe(keys);
    const secrets = await services.secureStorage();
    expect(await secrets.get(DEVICE_KEYS_SECRET)).not.toBeNull();
    expect(await secrets.get(DEVICE_SESSION_SECRET)).not.toBeNull();
  });
});

describe('createAppServices: opening files of the vault (UC-23 AF-03)', () => {
  it('given a platform that opens files, when a file is opened, then it is opened from the vault store', async () => {
    // Arrange
    const platform = memoryPlatform();
    const opened: { vault: unknown; path: string }[] = [];
    platform.openVaultFile = (vault, path) => {
      opened.push({ vault, path });
      return Promise.resolve();
    };
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    await services.openFile?.('attachments/data.zip');

    // Assert
    expect(opened).toEqual([{ vault: await services.vaultStore(), path: 'attachments/data.zip' }]);
  });

  it('given a platform that opens no files, when composed, then there is no way to open one', () => {
    // Act
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(services.openFile).toBeNull();
  });
});

describe('createAppServices: saving the images the app makes (UC-27)', () => {
  it("given a platform that saves files, when an image is saved, then it is the platform's saving", async () => {
    // Arrange
    const platform = memoryPlatform();
    const saved: string[] = [];
    platform.saveFile = (file) => {
      saved.push(file.name);
      return Promise.resolve(true);
    };
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const answer = await services.saveFile?.({ name: 'Plan.png', bytes: new Uint8Array([1]), mediaType: 'image/png' });

    // Assert
    expect(answer).toBe(true);
    expect(saved).toEqual(['Plan.png']);
  });

  it('given a platform that saves no files, when composed, then there is no way to save one', () => {
    // Act
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(services.saveFile).toBeNull();
  });
});

describe('createAppServices: scanning the pairing QR code (UC-11 step 3)', () => {
  it("given a platform with a scanner, when composed, then it is the platform's; without one there is none", () => {
    // Arrange
    const qrScanner = { read: () => Promise.resolve(null) };

    // Act
    const scanning = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { qrScanner }),
    });
    const without = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(scanning.qrScanner).toBe(qrScanner);
    expect(without.qrScanner).toBeNull();
  });
});

describe('createAppServices: the device session (UC-05)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'expired-access',
    accessTokenExpiresAt: '2000-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };

  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  it('given a stored session whose access token expired, when a request needs it, then the session is renewed and stored first', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(
        url.endsWith('/api/sessions/renew')
          ? json(200, {
              data: {
                ...stored,
                accessToken: 'new-access',
                renewalToken: 'renewal-2',
                accessTokenExpiresAt: '2999-01-01T00:00:00Z',
              },
            })
          : json(200, {}),
      ),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    const token = await services.session?.().accessToken();

    // Assert
    expect(token).toBe('new-access');
    expect(JSON.parse(fetch.mock.calls[0]?.[1].body as string)).toEqual({ renewalToken: 'renewal-1' });
    expect((await (await services.deviceSessions()).load())?.renewalToken).toBe('renewal-2');
  });

  it('given the server ended the session, when it is renewed, then the stored session is removed and the listeners are told', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(json(401, { errors: ['ended'] })));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);
    const told = vi.fn();
    const removed = vi.fn();
    services.onSessionEnded(told);
    services.onSessionEnded(removed)();

    // Act
    const act = services.session?.().accessToken();

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'session-ended' });
    expect(await (await services.deviceSessions()).load()).toBeNull();
    expect(told).toHaveBeenCalledOnce();
    expect(removed).not.toHaveBeenCalled();
  });

  it('given the platform has a lock, when the session is renewed, then the renewal runs under it', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(json(200, { data: { ...stored, accessToken: 'new-access', renewalToken: 'renewal-2' } })),
    );
    const locked = vi.fn();
    const sessionLock = <T>(task: () => Promise<T>): Promise<T> => {
      locked();
      return task();
    };
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch, sessionLock }),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    await services.session?.().renew();

    // Assert
    expect(locked).toHaveBeenCalledOnce();
  });

  it('given no configured server, when composed, then there is no session to renew', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.session).toBeNull();
  });
});

describe('createAppServices signOut', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };

  it('given a signed-in device, when it signs out, then the server ends its session and its session and keys are removed (UC-06)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{"messages":["This device is signed out."]}')));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    const keys = await services.deviceKeys();
    await (await services.deviceSessions()).save(stored);

    // Act
    const result = await (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'ended' });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://mosaic-api.example.com/api/sessions/current',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(new Headers(fetch.mock.calls[0]?.[1].headers).get('Authorization')).toBe('Bearer access-1');
    const secrets = await services.secureStorage();
    expect(await secrets.get(DEVICE_SESSION_SECRET)).toBeNull();
    expect(await secrets.get(DEVICE_KEYS_SECRET)).toBeNull();
    // The keys read before are forgotten: the next sign-in makes new ones.
    const next = await services.deviceKeys();
    expect(next.signingPublicKey).not.toEqual(keys.signingPublicKey);
    expect(await secrets.get(DEVICE_KEYS_SECRET)).not.toBeNull();
  });

  it('given the device offline, when it signs out, then its secrets are removed all the same (AF-02)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.reject(new TypeError('Failed to fetch')));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await services.deviceKeys();
    await (await services.deviceSessions()).save(stored);

    // Act
    const result = await (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'not-ended' });
    expect(await (await services.deviceSessions()).load()).toBeNull();
    expect(await (await services.secureStorage()).get(DEVICE_KEYS_SECRET)).toBeNull();
  });

  it('given changes waiting to upload, when the device signs out without discarding them, then nothing is signed out (AF-01)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>();
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
      pendingUploads: { count: () => Promise.resolve(5) },
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    const act = (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    await expect(act).rejects.toBeInstanceOf(PendingChangesError);
    expect(fetch).not.toHaveBeenCalled();
    expect(await (await services.deviceSessions()).load()).toEqual(stored);
  });

  it('given no configured server, when a device signs out, then its secrets are removed without reaching a server', async () => {
    // Arrange
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    const result = await (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'not-ended' });
    expect(await (await services.deviceSessions()).load()).toBeNull();
  });
});

describe('createAppServices account', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const details = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    createdAt: '2026-12-01T09:30:00+00:00',
    plan: null,
    storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
  };

  it('given a signed-in device, when the account is viewed, then it is read with the access token and kept in the records (UC-07)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response(JSON.stringify({ data: details }))));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    const reading = await services.account?.().load();

    // Assert
    expect(reading).toMatchObject({ details, current: true });
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://mosaic-api.example.com/api/accounts/me', expect.anything());
    expect(new Headers(fetch.mock.calls[0]?.[1].headers).get('Authorization')).toBe('Bearer access-1');
    expect(await new RecordStoreAccountCache(await services.recordStore()).load()).toMatchObject({
      accountId: 'account',
      details,
    });
  });

  it('given details kept and the server unreachable, when the account is viewed, then the kept ones show as possibly out of date (AF-01)', async () => {
    // Arrange
    let online = true;
    const fetch: FetchLike = () =>
      online
        ? Promise.resolve(new Response(JSON.stringify({ data: details })))
        : Promise.reject(new TypeError('Failed to fetch'));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);
    await services.account?.().load();
    online = false;

    // Act
    const reading = await services.account?.().load();

    // Assert
    expect(reading).toMatchObject({ details, current: false });
  });

  it('given details kept, when the device signs out, then they leave its records (UC-06)', async () => {
    // Arrange
    const fetch: FetchLike = (url) =>
      Promise.resolve(new Response(JSON.stringify(url.endsWith('/api/accounts/me') ? { data: details } : {})));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);
    await services.account?.().load();

    // Act
    await (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    expect(await new RecordStoreAccountCache(await services.recordStore()).load()).toBeNull();
  });

  it('given records that cannot be opened, when the device signs out, then it is signed out all the same', async () => {
    // Arrange
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform('web', { openSqlExecutor: () => Promise.reject(new Error('locked')) }),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    const result = await (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'not-ended' });
    expect(await (await services.deviceSessions()).load()).toBeNull();
  });

  it("given the account viewed, when its item limit is asked, then it is the details' own, from the same view (UC-23 AF-01)", async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ data: { ...details, storage: { ...details.storage, itemBytes: 2097152 } } })),
      ),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);
    await services.account?.().load();

    // Act
    const limit = await services.account?.().itemLimit();

    // Assert
    expect(services.account?.()).toBe(services.account?.());
    expect(limit).toBe(2097152);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('given no configured server, when composed, then there is no account to view', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.account).toBeNull();
  });
});

describe('createAppServices closeAccount (UC-08)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const details = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    createdAt: '2026-12-01T09:30:00+00:00',
    plan: null,
    storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
  };
  const closed = { data: { closed: true, requiresTwoFactor: false } };

  it('given a signed-in device, when it closes the account, then the server is asked with the access token and the device removes its session, keys and kept details', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(new Response(JSON.stringify(url.endsWith('/api/accounts/me') ? { data: details } : {}))),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    const keys = await services.deviceKeys();
    await (await services.deviceSessions()).save(stored);
    await services.account?.().load();
    fetch.mockImplementation(() => Promise.resolve(new Response(JSON.stringify(closed))));

    // Act
    const result = await (await services.closeAccount?.())?.close({ password: 'correct horse battery' });

    // Assert
    expect(result).toEqual({ kind: 'closed' });
    const request = fetch.mock.calls.at(-1);
    expect(request?.[0]).toBe('https://mosaic-api.example.com/api/accounts/me');
    expect(request?.[1].method).toBe('DELETE');
    expect(new Headers(request?.[1].headers).get('Authorization')).toBe('Bearer access-1');
    const secrets = await services.secureStorage();
    expect(await secrets.get(DEVICE_SESSION_SECRET)).toBeNull();
    expect(await secrets.get(DEVICE_KEYS_SECRET)).toBeNull();
    expect(await new RecordStoreAccountCache(await services.recordStore()).load()).toBeNull();
    expect((await services.deviceKeys()).signingPublicKey).not.toEqual(keys.signingPublicKey);
  });

  it('given the re-authentication fails, when the device closes the account, then it keeps everything', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(new Response(JSON.stringify({ errors: [SERVER_MESSAGES.closePasswordWrong] }), { status: 403 })),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await services.deviceKeys();
    await (await services.deviceSessions()).save(stored);

    // Act
    const act = (await services.closeAccount?.())?.close({ password: 'wrong' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'reauthentication-failed' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(await (await services.deviceSessions()).load()).toEqual(stored);
    expect(await (await services.secureStorage()).get(DEVICE_KEYS_SECRET)).not.toBeNull();
  });

  it('given the account was closed from another device, when this one next reaches the server, then it removes its session, keys and kept details and the app is told (step 5)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(new Response(JSON.stringify(url.endsWith('/api/accounts/me') ? { data: details } : {}))),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    const keys = await services.deviceKeys();
    await (await services.deviceSessions()).save(stored);
    await services.account?.().load();
    const told = vi.fn();
    services.onSessionEnded(told);
    // The account is gone: its access token and its renewal token are both refused.
    fetch.mockImplementation(() => Promise.resolve(new Response('{"errors":[]}', { status: 401 })));

    // Act
    const reading = await services
      .account?.()
      .load()
      .catch((error: unknown) => error);

    // Assert
    expect(reading).toMatchObject({ code: 'session-ended' });
    const secrets = await services.secureStorage();
    expect(await secrets.get(DEVICE_SESSION_SECRET)).toBeNull();
    expect(await secrets.get(DEVICE_KEYS_SECRET)).toBeNull();
    expect(await new RecordStoreAccountCache(await services.recordStore()).load()).toBeNull();
    expect((await services.deviceKeys()).signingPublicKey).not.toEqual(keys.signingPublicKey);
    expect(told).toHaveBeenCalledOnce();
  });

  it('given no configured server, when composed, then there is no account to close', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.closeAccount).toBeNull();
  });
});

describe('createAppServices vaultCreation (UC-09)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const LIGHT = { opsLimit: 1, memLimit: 8192 };

  it('given a signed-in device, when it creates the vault, then the wrapped keys go to the server with the access token and the keys into secure storage', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(new Response(JSON.stringify({ data: { created: true, contentKeys: 1 } }), { status: 201 })),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
      argon2idLimits: LIGHT,
    });
    await (await services.deviceSessions()).save(stored);
    const prepared = await services.vaultCreation?.().prepare('a quiet river', 'a quiet river');

    // Act
    await prepared?.store();

    // Assert
    // The sync that creating the vault hands off to (UC-15) may follow.
    const request = fetch.mock.calls.find(([url]) => url.endsWith('/api/vault'));
    expect(request?.[1].method).toBe('POST');
    expect(new Headers(request?.[1].headers).get('Authorization')).toBe('Bearer access-1');
    const body = JSON.parse(request?.[1].body as string) as { passphraseEnvelope: { opsLimit: number } };
    expect(body.passphraseEnvelope.opsLimit).toBe(1);
    expect(request?.[1].body).not.toContain('a quiet river');
    expect(await new VaultKeyStore(await services.secureStorage()).load()).not.toBeNull();
  });

  it('given a signed-in device, when it creates the vault, then the vault has its Inbox with its board (FR-PJ-03)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(new Response(JSON.stringify({ data: { created: true, contentKeys: 1 } }), { status: 201 })),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
      argon2idLimits: LIGHT,
    });
    await (await services.deviceSessions()).save(stored);
    const prepared = await services.vaultCreation?.().prepare('a quiet river', 'a quiet river');

    // Act
    await prepared?.store();

    // Assert
    await vi.waitFor(async () => {
      const board = await services.projects?.().board('inbox');
      expect(board?.project).toMatchObject({ name: 'Inbox', key: 'inbox', kind: 'Normal', inbox: true });
      expect(board?.columns.map((column) => column.name)).toEqual(['To do', 'Doing', 'Done']);
      expect(board?.view?.name).toBe('Board');
    });
  });

  it("given the vault's keys on the device, when it signs out, then they are removed with its session (UC-06)", async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}')));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);
    const secrets = await services.secureStorage();
    await secrets.set(VAULT_KEYS_SECRET, 'the vault key and the content keys');

    // Act
    await (await services.signOut()).signOut({ discardPendingChanges: false });

    // Assert
    expect(await secrets.get(VAULT_KEYS_SECRET)).toBeNull();
  });

  it('given no configured server, when composed, then there is no vault to create', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.vaultCreation).toBeNull();
  });
});

describe('createAppServices vaultUnlock (UC-10)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const LIGHT = { opsLimit: 1, memLimit: 8192 };
  const KEY_ID = 'c3333333-0000-4000-8000-000000000000';

  /** The server's answers for a vault whose passphrase is `passphrase`, made as UC-09 makes them. */
  async function serverWithVault(passphrase: string): Promise<{ fetch: ReturnType<typeof vi.fn<FetchLike>> }> {
    const vaultKey = await randomKey();
    const envelope = async (secret: Uint8Array, kind: 'passphrase' | 'recovery') => {
      const wrapped = await wrapVaultKey(vaultKey, secret, kind, LIGHT);
      return { ...wrapped, wrappedKey: toBase64(wrapped.wrappedKey), salt: toBase64(wrapped.salt) };
    };
    const vault = {
      data: {
        passphraseEnvelope: await envelope(passphraseBytes(passphrase), 'passphrase'),
        recoveryEnvelope: await envelope(new Uint8Array(20), 'recovery'),
      },
    };
    const keys = {
      data: {
        contentKeys: [
          {
            id: KEY_ID,
            kind: 'Personal',
            wrappedKey: toBase64(await wrapContentKey(vaultKey, KEY_ID, 'Personal', await randomKey())),
          },
        ],
      },
    };
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(new Response(JSON.stringify(url.endsWith('/api/vault') ? vault : keys), { status: 200 })),
    );
    return { fetch };
  }

  it('given a signed-in device, when it unlocks the vault, then the envelopes and keys come from the server with the access token and the keys go into secure storage', async () => {
    // Arrange
    const { fetch } = await serverWithVault('a quiet river');
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    await services.vaultUnlock?.().unlock('a quiet river');

    // Assert
    expect(
      // The sync that unlocking hands off to (UC-15) may follow.
      fetch.mock.calls
        .slice(0, 2)
        .map(([url, init]) => [url, init.method, new Headers(init.headers).get('Authorization')]),
    ).toEqual([
      ['https://mosaic-api.example.com/api/vault', 'GET', 'Bearer access-1'],
      ['https://mosaic-api.example.com/api/keys', 'GET', 'Bearer access-1'],
    ]);
    const held = await new VaultKeyStore(await services.secureStorage()).load();
    expect(held?.personalKeyId).toBe(KEY_ID);
    expect(await services.vaultUnlock?.().holdsKeys()).toBe(true);
  });

  it('given a signed-in device, when it unlocks a vault without an Inbox, then the vault gets its Inbox (FR-PJ-03)', async () => {
    // Arrange
    const { fetch } = await serverWithVault('a quiet river');
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    await services.vaultUnlock?.().unlock('a quiet river');

    // Assert
    await vi.waitFor(async () => {
      expect((await services.projects?.().list())?.map(({ name, key, inbox }) => ({ name, key, inbox }))).toEqual([
        { name: 'Inbox', key: 'inbox', inbox: true },
      ]);
    });
  });

  it('given no configured server, when composed, then there is no vault to unlock', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.vaultUnlock).toBeNull();
  });
});

describe('createAppServices vaultPassphraseChange (UC-12)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const LIGHT = { opsLimit: 1, memLimit: 8192 };

  it('given an unlocked device, when it changes the passphrase, then it reads the envelope and replaces it on the server with the access token, wrapped with the configured limits', async () => {
    // Arrange
    const vaultKey = await randomKey();
    const wrapped = await wrapVaultKey(vaultKey, passphraseBytes('a quiet river'), 'passphrase', LIGHT);
    const recovery = await wrapVaultKey(vaultKey, new Uint8Array(20), 'recovery', LIGHT);
    const body = (envelope: typeof wrapped) => ({
      ...envelope,
      wrappedKey: toBase64(envelope.wrappedKey),
      salt: toBase64(envelope.salt),
    });
    const vault = { data: { passphraseEnvelope: body(wrapped), recoveryEnvelope: body(recovery) } };
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(
        new Response(JSON.stringify(url.endsWith('/api/vault') ? vault : { data: { replaced: true } }), {
          status: 200,
        }),
      ),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
      argon2idLimits: LIGHT,
    });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey,
      personalKeyId: 'personal',
      contentKeys: new Map([['personal', await randomKey()]]),
      projectKeys: new Map(),
    });

    // Act
    await services.vaultPassphraseChange?.().change('a quiet river', 'a windy hill', 'a windy hill');

    // Assert
    expect(
      fetch.mock.calls.map(([url, init]) => [url, init.method, new Headers(init.headers).get('Authorization')]),
    ).toEqual([
      ['https://mosaic-api.example.com/api/vault', 'GET', 'Bearer access-1'],
      ['https://mosaic-api.example.com/api/vault/passphrase-envelope', 'PUT', 'Bearer access-1'],
    ]);
    const sent = JSON.parse(fetch.mock.calls[1]?.[1].body as string) as {
      passphraseEnvelope: { wrappedKey: string; salt: string; opsLimit: number; memLimit: number };
      replacedWrappedKey: string;
    };
    expect(sent.replacedWrappedKey).toBe(toBase64(wrapped.wrappedKey));
    expect({ opsLimit: sent.passphraseEnvelope.opsLimit, memLimit: sent.passphraseEnvelope.memLimit }).toEqual(LIGHT);
    const opened = await unwrapVaultKey(
      {
        ...sent.passphraseEnvelope,
        wrappedKey: fromBase64(sent.passphraseEnvelope.wrappedKey),
        salt: fromBase64(sent.passphraseEnvelope.salt),
      },
      passphraseBytes('a windy hill'),
      'passphrase',
    );
    expect(opened).toEqual(vaultKey);
  });

  it('given no configured server, when composed, then there is no passphrase to change', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.vaultPassphraseChange).toBeNull();
  });
});

describe('createAppServices pairing (UC-11)', () => {
  const PAIRING_ID = 'a1111111-0000-4000-8000-000000000000';
  const KEY_ID = 'c3333333-0000-4000-8000-000000000000';
  const EXPIRES = '2999-01-01T00:00:00Z';

  it('given a signed-in device holding the vault keys, when it opens a pairing, then it posts it with its access token', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              pairingId: PAIRING_ID,
              secret: 's',
              code: '7KQM4WXD',
              deviceKind: 'Full',
              contentKeyIds: [],
              expiresAt: EXPIRES,
            },
          }),
          { status: 201 },
        ),
      ),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (
      await services.deviceSessions()
    ).save({
      accountId: 'account',
      deviceId: 'device',
      accessToken: 'access-1',
      accessTokenExpiresAt: EXPIRES,
      renewalToken: 'renewal-1',
      renewalTokenExpiresAt: EXPIRES,
    });
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });

    // Act
    const opened = await services.addDevice?.().open('Full');

    // Assert
    expect(opened?.code).toBe('7KQM4WXD');
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect([url, init?.method, new Headers(init?.headers).get('Authorization')]).toEqual([
      'https://mosaic-api.example.com/api/pairings',
      'POST',
      'Bearer access-1',
    ]);
  });

  it('given a new device, when it pairs by code and is approved, then it asks anonymously, reads the keys with its new session, and keeps both', async () => {
    // Arrange
    const vaultKey = await randomKey();
    const answer = async (url: string): Promise<unknown> => {
      if (url.endsWith('/api/pairings/request')) {
        return { data: { pairingId: PAIRING_ID, claimToken: 'claim', deviceKind: 'Full', expiresAt: EXPIRES } };
      }
      if (url.endsWith('/api/pairings/claim')) {
        const own = await services.deviceKeys();
        const sealed = await sealKey(vaultKey, { kind: 'VaultKey' }, own.encryptionPublicKey);
        return {
          data: {
            status: 'Claimed',
            accountId: 'account',
            deviceId: 'paired-device',
            deviceKind: 'Full',
            accessToken: 'paired-access',
            accessTokenExpiresAt: EXPIRES,
            renewalToken: 'paired-renewal',
            renewalTokenExpiresAt: EXPIRES,
            sealedKeys: [{ kind: 'VaultKey', contentKeyId: null, sealedKey: toBase64(sealed) }],
          },
        };
      }
      return {
        data: {
          contentKeys: [
            {
              id: KEY_ID,
              kind: 'Personal',
              wrappedKey: toBase64(await wrapContentKey(vaultKey, KEY_ID, 'Personal', await randomKey())),
            },
          ],
          sealedKeys: [],
        },
      };
    };
    const fetch = vi.fn<FetchLike>(async (url) => new Response(JSON.stringify(await answer(url)), { status: 200 }));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    const joining = services.joinByPairing?.();

    // Act
    const pending = await joining?.request({ code: '7KQM-4WXD' }, { name: 'Laptop', platform: 'Web', client: 'App' });
    const joined = pending === undefined ? undefined : await joining?.complete(pending);

    // Assert
    expect(joined?.deviceId).toBe('paired-device');
    expect(
      // The sync that joining hands off to (UC-15) may follow.
      fetch.mock.calls
        .slice(0, 3)
        .map(([url, init]) => [url, init.method, new Headers(init.headers).get('Authorization')]),
    ).toEqual([
      ['https://mosaic-api.example.com/api/pairings/request', 'PUT', null],
      ['https://mosaic-api.example.com/api/pairings/claim', 'POST', null],
      ['https://mosaic-api.example.com/api/keys', 'GET', 'Bearer paired-access'],
    ]);
    expect((await (await services.deviceSessions()).load())?.deviceId).toBe('paired-device');
    expect((await new VaultKeyStore(await services.secureStorage()).load())?.vaultKey).toEqual(vaultKey);
  });

  it('given no configured server, when composed, then there is no pairing', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.addDevice).toBeNull();
    expect(services.joinByPairing).toBeNull();
  });
});

describe('createAppServices vaultRecovery (UC-13)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const LIGHT = { opsLimit: 1, memLimit: 8192 };
  const KEY_ID = 'c3333333-0000-4000-8000-000000000000';

  it('given a signed-in device and the recovery key, when it recovers the vault, then it reads the envelopes and keys and replaces the passphrase envelope it read with the access token, and keeps the keys', async () => {
    // Arrange
    const vaultKey = await randomKey();
    const recoveryKey = await generateRecoveryKey();
    const body = (envelope: Awaited<ReturnType<typeof wrapVaultKey>>) => ({
      ...envelope,
      wrappedKey: toBase64(envelope.wrappedKey),
      salt: toBase64(envelope.salt),
    });
    const forgotten = await wrapVaultKey(vaultKey, passphraseBytes('a forgotten river'), 'passphrase', LIGHT);
    const vault = {
      data: {
        passphraseEnvelope: body(forgotten),
        recoveryEnvelope: body(await wrapVaultKey(vaultKey, recoveryKey, 'recovery', LIGHT)),
      },
    };
    const keys = {
      data: {
        contentKeys: [
          {
            id: KEY_ID,
            kind: 'Personal',
            wrappedKey: toBase64(await wrapContentKey(vaultKey, KEY_ID, 'Personal', await randomKey())),
          },
        ],
      },
    };
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.endsWith('/api/vault') ? vault : url.endsWith('/api/keys') ? keys : { data: { replaced: true } },
          ),
          { status: 200 },
        ),
      ),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
      argon2idLimits: LIGHT,
    });
    await (await services.deviceSessions()).save(stored);

    // Act
    await services.vaultRecovery?.().recover(formatRecoveryKey(recoveryKey), 'a windy hill', 'a windy hill');

    // Assert
    expect(
      // The sync that recovering hands off to (UC-15) may follow.
      fetch.mock.calls
        .slice(0, 3)
        .map(([url, init]) => [url, init.method, new Headers(init.headers).get('Authorization')]),
    ).toEqual([
      ['https://mosaic-api.example.com/api/vault', 'GET', 'Bearer access-1'],
      ['https://mosaic-api.example.com/api/keys', 'GET', 'Bearer access-1'],
      ['https://mosaic-api.example.com/api/vault/passphrase-envelope', 'PUT', 'Bearer access-1'],
    ]);
    const sent = JSON.parse(fetch.mock.calls[2]?.[1].body as string) as {
      passphraseEnvelope: { wrappedKey: string; salt: string; opsLimit: number; memLimit: number };
      replacedWrappedKey: string;
    };
    expect(sent.replacedWrappedKey).toBe(toBase64(forgotten.wrappedKey));
    expect({ opsLimit: sent.passphraseEnvelope.opsLimit, memLimit: sent.passphraseEnvelope.memLimit }).toEqual(LIGHT);
    const opened = await unwrapVaultKey(
      {
        ...sent.passphraseEnvelope,
        wrappedKey: fromBase64(sent.passphraseEnvelope.wrappedKey),
        salt: fromBase64(sent.passphraseEnvelope.salt),
      },
      passphraseBytes('a windy hill'),
      'passphrase',
    );
    expect(opened).toEqual(vaultKey);
    expect((await new VaultKeyStore(await services.secureStorage()).load())?.vaultKey).toEqual(vaultKey);
  });

  it('given no configured server, when composed, then there is no vault to recover', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.vaultRecovery).toBeNull();
  });
});

describe('createAppServices: managing devices (UC-14)', () => {
  const live = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };

  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }

  it('given a signed-in device, when it lists the devices, then they are read from the server with its access token', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() =>
      Promise.resolve(json(200, { data: { devices: [], keyReplacement: null }, success: true })),
    );
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(live);

    // Act
    const list = await services.deviceManagement?.().list();

    // Assert
    expect(list).toEqual({ devices: [], keysDue: null, removedSigners: [] });
    // A removal hands its keys to the key replacement (UC-59).
    expect(services.keyReplacement).not.toBeNull();
    expect(fetch.mock.calls[0]?.[0]).toBe('https://mosaic-api.example.com/api/devices');
    expect(new Headers(fetch.mock.calls[0]?.[1].headers).get('authorization')).toBe('Bearer access');
  });

  it('given a device connected live, when the hub says it was removed, then its session and keys go and the app is told it was removed (step 5)', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const liveConnection = vi.fn(() => connection);
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(),
      liveConnection,
    });
    await (await services.deviceSessions()).save(live);
    await services.deviceKeys();
    const told = vi.fn();
    services.onSessionEnded(told);
    services.liveSignOut?.().start();

    // Act
    connection.emit('DeviceSignedOut', { reason: 'DeviceRemoved' });

    // Assert
    await vi.waitFor(() => {
      expect(told).toHaveBeenCalledWith('removed');
    });
    const secrets = await services.secureStorage();
    expect(await secrets.get(DEVICE_SESSION_SECRET)).toBeNull();
    expect(await secrets.get(DEVICE_KEYS_SECRET)).toBeNull();
    expect(liveConnection).toHaveBeenCalledWith('https://mosaic-api.example.com', expect.any(Function), undefined);
    expect(services.liveSignOut?.()).toBe(services.liveSignOut?.());
  });

  it("given the session on the server the vault left ended, when that server then refuses a request, then the keys and the new server's session stay (UC-55 step 4)", async () => {
    // Arrange: the old session ended as a move ends it, and the new server's session kept.
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(json(200, { data: null, success: true })));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(live);
    await services.deviceKeys();
    const told = vi.fn();
    services.onSessionEnded(told);
    await services.movedVault?.().keepCopy();
    const moved = { ...live, accountId: 'account-there', accessToken: 'access-there' };
    await (await services.deviceSessions()).save(moved);
    fetch.mockImplementation(() => Promise.resolve(json(401, { success: false, messages: ['Unauthorized'] })));

    // Act: a request still made to the server left, its session ended there.
    await services
      .deviceManagement?.()
      .list()
      .catch(() => undefined);

    // Assert
    const secrets = await services.secureStorage();
    expect(await secrets.get(DEVICE_KEYS_SECRET)).not.toBeNull();
    expect(await (await services.deviceSessions()).load()).toEqual(moved);
    expect(told).not.toHaveBeenCalled();
  });

  it('given no configured server, when composed, then there are no devices to manage and no live connection', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.deviceManagement).toBeNull();
    expect(services.keyReplacement).toBeNull();
    expect(services.liveSignOut).toBeNull();
  });

  it.each(['desktop', 'android'] as const)(
    'given the %s app, when composed, then its live connection reaches the hub through the platform fetch (UC-15)',
    (kind) => {
      // Arrange
      const fetch = vi.fn<FetchLike>();
      const liveConnection = vi.fn(() => new FakeLiveConnection());
      const services = createAppServices({
        version: '0.1.0',
        buildConfig: BUILD,
        platform: memoryPlatform(kind, { fetch }),
        liveConnection,
      });

      // Act
      services.liveSignOut?.();

      // Assert
      expect(liveConnection).toHaveBeenCalledWith('https://mosaic-api.example.com', expect.any(Function), fetch);
      expect(services.live?.()).toBe(liveConnection.mock.results[0]?.value);
    },
  );
});

describe('createAppServices sync', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'c0ffee00-0000-4000-8000-000000000001',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const KEY_ID = 'c3333333-0000-4000-8000-000000000000';

  async function unlockedServices(fetch: FetchLike) {
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });
    return services;
  }

  it('given an unlocked device, when a change is saved and synced, then its ciphertext is put with the access token and the device signature', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            url.includes('/api/changes')
              ? { data: { changes: [], cursor: 0, more: false } }
              : { data: { id: 'x', revision: 1, size: 1 } },
          ),
        ),
      ),
    );
    const services = await unlockedServices(fetch);
    const saved = await services.sync?.save({
      kind: 'note',
      name: 'Groceries',
      body: new TextEncoder().encode('milk'),
    });

    // Act
    const report = await services.sync?.sync();

    // Assert
    expect(report).toMatchObject({ pushed: 1, pending: 0, state: { status: 'synced' } });
    const put = fetch.mock.calls.find(([, init]) => init.method === 'PUT');
    expect(put?.[0]).toBe(`https://mosaic-api.example.com/api/items/${saved?.itemId ?? ''}`);
    const headers = new Headers(put?.[1].headers);
    expect(headers.get('Authorization')).toBe('Bearer access-1');
    expect(headers.get('Mosaic-Content-Key')).toBe(KEY_ID);
    expect(fromBase64(headers.get('Mosaic-Signature') ?? '')).toHaveLength(64);
    expect(new TextDecoder('latin1').decode(put?.[1].body as Uint8Array)).not.toContain('milk');
  });

  it('given a change waiting to upload, when the device signs out, then it is warned, and discarding forgets the change (UC-06 AF-01)', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}')));
    const services = await unlockedServices(fetch);
    await services.sync?.save({ kind: 'note', name: 'Unsent', body: new Uint8Array([1]) });
    const signOut = await services.signOut();

    // Act
    const refused = signOut.signOut({ discardPendingChanges: false });

    // Assert
    await expect(refused).rejects.toBeInstanceOf(PendingChangesError);
    await signOut.signOut({ discardPendingChanges: true });
    expect(await services.sync?.items()).toEqual([]);
  });

  it('given a session the server ended, when it is found ended, then the sync records are forgotten with it', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}', { status: 401 })));
    const services = await unlockedServices(fetch);
    await (await services.deviceSessions()).save({ ...stored, accessTokenExpiresAt: '2000-01-01T00:00:00Z' });
    await services.sync?.save({ kind: 'note', name: 'n', body: new Uint8Array([1]) });
    const ended = vi.fn();
    services.onSessionEnded(ended);

    // Act
    await services.sync?.sync();

    // Assert
    await vi.waitFor(() => {
      expect(ended).toHaveBeenCalled();
    });
    expect(await services.sync?.items()).toEqual([]);
  });

  it('given no configured server, when composed, then there is no sync and no live connection', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.sync).toBeNull();
    expect(services.live).toBeNull();
  });
});

describe('createAppServices events and their reminders (UC-41)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'c0ffee00-0000-4000-8000-000000000041',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const KEY_ID = 'c4444444-0000-4000-8000-000000000000';

  async function unlocked(platform: ReturnType<typeof memoryPlatform>) {
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });
    return services;
  }

  /** `minutes` from now on this device's clock, YYYY-MM-DDTHH:MM. */
  function inMinutes(minutes: number): string {
    const { date, time } = wallClock(Date.now() + minutes * 60_000, deviceTimeZone());
    return `${date}T${time}`;
  }

  it('given an event created, when the calendar is read, then it is there as an event entry', async () => {
    // Arrange
    const services = await unlocked(memoryPlatform('web'));
    const start = inMinutes(24 * 60);

    // Act
    await services.events?.().create({ title: 'Dentist', start, end: inMinutes(25 * 60) });
    const entries = await services.calendar?.().entries(start.slice(0, 10), start.slice(0, 10));

    // Assert
    expect(entries?.map((entry) => [entry.kind, entry.title])).toEqual([['event', 'Dentist']]);
  });

  it('given the web version and a reminder due a minute ago, when the reminders start, then it is notified with the title and time, once', async () => {
    // Arrange
    const notifier = new RecordingNotifier();
    const services = await unlocked(memoryPlatform('web', { notifier }));
    await services.events?.().create({ title: 'Standup', start: inMinutes(4), end: inMinutes(20), reminders: [5] });

    // Act
    await services.reminders?.start();
    services.reminders?.stop();
    await services.reminders?.start();
    services.reminders?.stop();

    // Assert
    expect(notifier.notifications).toHaveLength(1);
    expect(notifier.notifications[0]?.title).toBe('Standup');
  });

  it('given Android, when the reminders start, then they are scheduled with the system, and signing out cancels them', async () => {
    // Arrange
    const scheduled = new Map<number, ScheduledReminder>();
    const reminderScheduler = {
      schedule: (reminders: ScheduledReminder[]) => {
        for (const each of reminders) {
          scheduled.set(each.id, each);
        }
        return Promise.resolve();
      },
      cancel: (ids: number[]) => {
        for (const id of ids) {
          scheduled.delete(id);
        }
        return Promise.resolve();
      },
    };
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}')));
    const services = await unlocked(memoryPlatform('android', { reminderScheduler, fetch }));
    await services.events?.().create({ title: 'Flight', start: inMinutes(120), end: inMinutes(180), reminders: [60] });

    // Act
    await services.reminders?.start();
    const before = [...scheduled.values()].map(({ title }) => title);
    await (await services.signOut()).signOut({ discardPendingChanges: true });

    // Assert
    expect(before).toEqual(['Flight']);
    expect(scheduled.size).toBe(0);
  });

  it('given no configured server, when composed, then there are no events and no reminders', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.events).toBeNull();
    expect(services.reminders).toBeNull();
  });
});

describe('createAppServices subscribed calendars (UC-43)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'c0ffee00-0000-4000-8000-000000000043',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const KEY_ID = 'c4343434-0000-4000-8000-000000000000';
  const ADDRESS = 'https://calendar.example/private-0f3a/team.ics';
  const FEED = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Example//EN',
    'BEGIN:VEVENT',
    'UID:review@example',
    'DTSTAMP:20261201T000000Z',
    'DTSTART:20261209T150000Z',
    'DTEND:20261209T160000Z',
    'SUMMARY:Review',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  async function unlocked(platform: ReturnType<typeof memoryPlatform>, serverUrl: string | null = BUILD.serverUrl) {
    const services = createAppServices({ version: '0.1.0', buildConfig: { ...BUILD, serverUrl }, platform });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });
    return services;
  }

  it('given the web version, when a calendar is subscribed, then its feed comes through the server with the access token, and its events are on the calendar', async () => {
    // Arrange
    const asked: { url: string; body: unknown; authorization: string | null }[] = [];
    const fetch: FetchLike = (url, init) => {
      if (!url.endsWith('/api/calendar-feed')) {
        // The sync's own requests find the server offline here.
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      asked.push({
        url,
        body: JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as unknown,
        authorization: new Headers(init.headers).get('Authorization'),
      });
      return Promise.resolve(new Response(FEED, { headers: { 'Content-Type': 'text/calendar; charset=utf-8' } }));
    };
    const services = await unlocked(memoryPlatform('web', { fetch }));

    // Act
    await services.subscriptions?.().subscribe({ name: 'Team', address: ADDRESS });
    const entries = await services.calendar?.().entries('2026-12-07', '2026-12-13');

    // Assert
    expect(services.calendarFeeds).toBe('server');
    expect(asked).toEqual([
      {
        url: 'https://mosaic-api.example.com/api/calendar-feed',
        body: { address: ADDRESS },
        authorization: 'Bearer access-1',
      },
    ]);
    expect(entries?.map((entry) => [entry.kind, entry.title])).toEqual([['subscribed-event', 'Review']]);
  });

  it('given an installed app, when a calendar is subscribed, then its feed is fetched directly from its address, following no redirect itself', async () => {
    // Arrange
    const asked: { url: string; redirect: string | undefined }[] = [];
    const fetch: FetchLike = (url, init) => {
      asked.push({ url, redirect: init.redirect });
      return Promise.resolve(new Response(FEED));
    };
    const services = await unlocked(memoryPlatform('desktop', { fetch }));

    // Act
    await services.subscriptions?.().subscribe({ name: 'Team', address: ADDRESS });

    // Assert
    expect(services.calendarFeeds).toBe('direct');
    expect(asked).toEqual([{ url: ADDRESS, redirect: 'manual' }]);
  });

  it('given a subscribed calendar, when the device signs out, then its feed leaves the device', async () => {
    // Arrange
    const fetch: FetchLike = (url) =>
      Promise.resolve(url === ADDRESS ? new Response(FEED) : new Response('{}', { status: 200 }));
    const services = await unlocked(memoryPlatform('android', { fetch }));
    await services.subscriptions?.().subscribe({ name: 'Team', address: ADDRESS });
    const feeds = new RecordStoreCalendarFeeds(await services.recordStore());
    const before = (await feeds.all()).length;

    // Act
    await (await services.signOut()).signOut({ discardPendingChanges: true });

    // Assert
    expect(before).toBe(1);
    expect(await feeds.all()).toEqual([]);
  });

  it('given the web version without a server, when composed, then no feed can be fetched and there are no subscriptions (AF-06)', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform('web'),
    });

    // Assert
    expect(services.calendarFeeds).toBe('none');
    expect(services.subscriptions).toBeNull();
  });
});

describe('createAppServices notes (UC-18)', () => {
  const stored = {
    accountId: '1d4e8b52-7c1a-4f6e-9a0b-3c5d7e9f1a2b',
    deviceId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-31T00:00:00Z',
  };
  const KEY_ID = 'c3333333-0000-4000-8000-000000000000';

  async function unlocked(kind: 'web' | 'desktop') {
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(kind, { fetch: vi.fn<FetchLike>(() => Promise.resolve(new Response('{}'))) }),
    });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });
    return services;
  }

  it('given an unlocked device, when a note is created, then it is a file of the vault store and waits to sync', async () => {
    // Arrange
    const services = await unlocked('web');

    // Act
    const created = await services.notes?.().create({ name: 'Idea', folder: 'Projects' });

    // Assert
    expect(created?.path).toBe('Projects/Idea.md');
    expect(await (await services.vaultStore()).stat('Projects/Idea.md')).not.toBeNull();
    expect(await services.sync?.pendingUploads.count()).toBe(1);
  });

  it.each([
    ['the browser', 'web' as const, null],
    ['an installed app', 'desktop' as const, 0],
  ])(
    "given a note on %s, when the device signs out, then the copy goes or the vault folder's file stays (FR-DV-04)",
    async (_case, kind, size) => {
      // Arrange
      const services = await unlocked(kind);
      await services.notes?.().create({ name: 'Idea', folder: '' });
      const signOut = await services.signOut();

      // Act
      await signOut.signOut({ discardPendingChanges: true });

      // Assert
      expect((await (await services.vaultStore()).stat('Idea.md'))?.size ?? null).toBe(size);
    },
  );

  it('given notes linking each other, when they are created and written, then the backlinks follow, in the background too (UC-21)', async () => {
    // Arrange
    const services = await unlocked('web');
    const notes = services.notes?.();
    if (notes === undefined) {
      throw new Error('no notes');
    }
    const heard = vi.fn();
    await notes.onIndexChanged(heard);

    // Act
    await notes.create({ name: 'Idea', folder: '' });
    const index = await notes.create({ name: 'Index', folder: '' });
    const opened = await notes.open(index.path);
    await notes.save({ path: index.path, base: opened.document, next: opened.document.withText('See [[Idea]].\n') });

    // Assert
    expect((await notes.backlinks('Idea.md')).map((backlink) => backlink.source)).toEqual(['Index.md']);
    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalled();
    });
  });

  it.each(['web' as const, 'desktop' as const])(
    "given a note on %s, when deleted, then its file leaves the vault store for the platform's Trash area, which signing out empties (UC-50)",
    async (kind) => {
      // Arrange
      const trash = new MemoryVaultStore();
      const services = createAppServices({
        version: '0.1.0',
        buildConfig: BUILD,
        platform: memoryPlatform(kind, {
          fetch: vi.fn<FetchLike>(() => Promise.resolve(new Response('{}'))),
          openTrashStore: () => Promise.resolve(trash),
        }),
      });
      await (await services.deviceSessions()).save(stored);
      await new VaultKeyStore(await services.secureStorage()).save({
        vaultKey: await randomKey(),
        personalKeyId: KEY_ID,
        contentKeys: new Map([[KEY_ID, await randomKey()]]),
        projectKeys: new Map(),
      });
      const created = await services.notes?.().create({ name: 'Idea', folder: '' });

      // Act
      await services.notes?.().trash('Idea.md');
      const kept = (await trash.list()).map((entry) => entry.path);
      await (await services.signOut()).signOut({ discardPendingChanges: true });

      // Assert
      expect(await (await services.vaultStore()).stat('Idea.md')).toBeNull();
      expect(kept).toEqual([created?.itemId]);
      expect(await trash.list()).toEqual([]);
    },
  );

  it('given an index of the links, when the device signs out, then it is forgotten with the sync records', async () => {
    // Arrange
    const services = await unlocked('desktop');
    await services.notes?.().create({ name: 'Idea', folder: '' });
    expect(await services.notes?.().backlinks('Idea.md')).toEqual([]);
    const signOut = await services.signOut();

    // Act
    await signOut.signOut({ discardPendingChanges: true });

    // Assert
    expect(await (await services.recordStore()).db.select().from(noteLinkFile)).toEqual([]);
  });

  it("given notes searched in the browser, when the device signs out, then their text and tags leave the device's records with them", async () => {
    // Arrange
    const services = await unlocked('web');
    const notes = services.notes?.();
    if (notes === undefined) {
      throw new Error('no notes');
    }
    const created = await notes.create({ name: 'Idea', folder: '' });
    const opened = await notes.open(created.path);
    await notes.save({ path: created.path, base: opened.document, next: opened.document.withText('A plan. #work\n') });
    expect((await notes.search('plan', { tag: 'work' })).total).toBe(1);
    const signOut = await services.signOut();

    // Act
    await signOut.signOut({ discardPendingChanges: true });

    // Assert
    const { db } = await services.recordStore();
    expect(await db.select().from(noteText)).toEqual([]);
    expect(await db.select().from(noteTag)).toEqual([]);
  });

  it("given the account's details loaded, when a file larger than its item limit is added, then it is refused before it is copied (UC-23 AF-01)", async () => {
    // Arrange
    const account = {
      name: null,
      email: null,
      createdAt: '2026-12-01T09:30:00+00:00',
      plan: null,
      storage: { storedBytes: 0, quotaBytes: null, itemBytes: 1024 },
    };
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', {
        fetch: (url) =>
          Promise.resolve(new Response(JSON.stringify(url.endsWith('/api/accounts/me') ? { data: account } : {}))),
      }),
    });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });
    await services.account?.().load();
    const notes = services.notes?.();
    if (notes === undefined) {
      throw new Error('no notes');
    }

    // Act
    const adding = notes.addAttachment({ name: 'video.mp4', content: new Uint8Array(2048), note: 'Trip.md' });

    // Assert
    await expect(adding).rejects.toBeInstanceOf(AttachmentTooLargeError);
    expect(await (await services.vaultStore()).list()).toEqual([]);
    expect(await services.sync?.pendingUploads.count()).toBe(0);
  });

  it('given the account details never loaded, when a file is added, then it is copied for the server to judge', async () => {
    // Arrange
    const services = await unlocked('web');

    // Act
    const added = await services.notes?.().addAttachment({
      name: 'video.mp4',
      content: new Uint8Array(2048),
      note: 'Trip.md',
    });

    // Assert
    expect(added?.path).toBe('attachments/video.mp4');
  });

  it('given no configured server, when composed, then there are no notes to keep', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.notes).toBeNull();
  });
});

describe('createAppServices Pomodoro sessions and their end (UC-45)', () => {
  const stored = {
    accountId: 'account',
    deviceId: 'c0ffee00-0000-4000-8000-000000000045',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const KEY_ID = 'c4545454-0000-4000-8000-000000000000';

  async function unlocked(platform: ReturnType<typeof memoryPlatform>) {
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });
    await (await services.deviceSessions()).save(stored);
    await new VaultKeyStore(await services.secureStorage()).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, await randomKey()]]),
      projectKeys: new Map(),
    });
    return services;
  }

  function systemScheduler() {
    const scheduled = new Map<number, ScheduledReminder>();
    return {
      scheduled,
      reminderScheduler: {
        schedule: (reminders: ScheduledReminder[]) => {
          for (const each of reminders) {
            scheduled.set(each.id, each);
          }
          return Promise.resolve();
        },
        cancel: (ids: number[]) => {
          for (const id of ids) {
            scheduled.delete(id);
          }
          return Promise.resolve();
        },
      },
    };
  }

  it('given a session started, when read, then it is this device’s, running for 25 minutes', async () => {
    // Arrange
    const services = await unlocked(memoryPlatform('web'));

    // Act
    const { session } = (await services.pomodoro?.().start({})) ?? { session: null };
    const current = await services.pomodoro?.().current();

    // Assert
    expect(session).toMatchObject({ state: 'running', deviceId: stored.deviceId, startedHere: true });
    expect((session?.endsAt.getTime() ?? 0) - (session?.startedAt.getTime() ?? 0)).toBe(25 * 60_000);
    expect(current?.id).toBe(session?.id);
  });

  it('given Android, when a session starts and the alarm plans, then its end is scheduled with the system at its end time; stopping it for another cancels it, and signing out cancels the rest', async () => {
    // Arrange
    const { scheduled, reminderScheduler } = systemScheduler();
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}')));
    const services = await unlocked(memoryPlatform('android', { reminderScheduler, fetch }));
    const first = await services.pomodoro?.().start({});

    // Act
    await services.sessionAlarm?.start();
    const before = [...scheduled.values()];
    const second = await services.pomodoro?.().start({ stopCurrent: true });
    await services.sessionAlarm?.changed();
    const after = [...scheduled.values()];
    await (await services.signOut()).signOut({ discardPendingChanges: true });

    // Assert
    expect(before).toEqual([expect.objectContaining({ title: 'Focus session over', at: first?.session.endsAt })]);
    expect(after).toEqual([expect.objectContaining({ at: second?.session.endsAt })]);
    expect(after[0]?.id).not.toBe(before[0]?.id);
    expect(scheduled.size).toBe(0);
  });

  it.each(['web', 'desktop'] as const)(
    'given the %s app and a session that ended a minute ago, when the alarm starts, then its end is notified while the app runs, once',
    async (kind) => {
      // Arrange
      const notifier = new RecordingNotifier();
      const services = await unlocked(memoryPlatform(kind, { notifier }));
      const now = Date.now();
      await services.sync?.save({
        kind: POMODORO_SESSION_KIND,
        name: POMODORO_SESSION_KIND,
        body: writeSessionRecord(
          {
            kind: 'focus',
            workItemId: null,
            startedAt: now - 26 * 60_000,
            endsAt: now - 60_000,
            pausedAt: null,
            state: 'running',
            deviceId: stored.deviceId,
            supersededBy: null,
            lengthMs: 25 * 60_000,
          },
          now,
        ),
      });

      // Act
      await services.sessionAlarm?.start();
      services.sessionAlarm?.stop();
      await services.sessionAlarm?.start();
      services.sessionAlarm?.stop();

      // Assert
      expect(notifier.notifications).toEqual([{ title: 'Focus session over', body: 'Time for a break.' }]);
    },
  );

  it('given no configured server, when composed, then there is no Pomodoro and no alarm', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: memoryPlatform(),
    });

    // Assert
    expect(services.pomodoro).toBeNull();
    expect(services.sessionAlarm).toBeNull();
  });

  it('given Android and a session scheduled, when it is paused, resumed and stopped, then its end is cancelled, scheduled at the new end, and cancelled (UC-46)', async () => {
    // Arrange
    const { scheduled, reminderScheduler } = systemScheduler();
    const services = await unlocked(memoryPlatform('android', { reminderScheduler }));
    const { session } = (await services.pomodoro?.().start({})) ?? { session: null };
    await services.sessionAlarm?.start();
    const before = [...scheduled.values()];

    // Act
    await services.pomodoro?.().pause();
    await services.sessionAlarm?.changed();
    const paused = [...scheduled.values()];
    const resumed = await services.pomodoro?.().resume();
    await services.sessionAlarm?.changed();
    const running = [...scheduled.values()];
    await services.pomodoro?.().stop();
    await services.sessionAlarm?.changed();

    // Assert
    expect(before).toEqual([expect.objectContaining({ at: session?.endsAt })]);
    expect(paused).toEqual([]);
    expect(running).toEqual([expect.objectContaining({ title: 'Focus session over', at: resumed?.endsAt })]);
    expect(scheduled.size).toBe(0);
  });

  it.each(['web', 'desktop'] as const)(
    'given the %s app and a session paused, its first end a minute ago, when the alarm starts, then nothing is notified: its time left is kept (UC-46)',
    async (kind) => {
      // Arrange
      const notifier = new RecordingNotifier();
      const services = await unlocked(memoryPlatform(kind, { notifier }));
      const now = Date.now();
      await services.sync?.save({
        kind: POMODORO_SESSION_KIND,
        name: POMODORO_SESSION_KIND,
        body: writeSessionRecord(
          {
            kind: 'focus',
            workItemId: null,
            startedAt: now - 26 * 60_000,
            endsAt: now - 60_000,
            pausedAt: now - 11 * 60_000,
            state: 'paused',
            deviceId: stored.deviceId,
            supersededBy: null,
            lengthMs: 25 * 60_000,
          },
          now,
        ),
      });

      // Act
      await services.sessionAlarm?.start();
      services.sessionAlarm?.stop();

      // Assert
      expect(notifier.notifications).toEqual([]);
      expect((await services.pomodoro?.().current())?.state).toBe('paused');
    },
  );
});
