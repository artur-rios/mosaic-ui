import {
  DeviceManagement,
  type BillingClient,
  type RemoteChange,
  type ScanReport,
  type SyncReport,
  type SyncState,
  type Calendar,
  type CalendarEntry,
  type CalendarSubscriptions,
  type Events,
  InvalidServerAddressError,
  ServerClient,
  ServerRemote,
  VaultCreation,
  VaultKeyStore,
  VaultPassphraseChange,
  VaultRecovery,
  VaultUnlock,
  type DeviceSession,
  type FetchLike,
  type Notes,
  type PomodoroSessions,
  type Projects,
  type AccountDevice,
  type KeyReplacer,
} from '@mosaic/core';
import { FakeLiveConnection, MemoryRemote, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { createAppServices, type AppServices } from '../platform/services';
import { memoryPlatform } from '../platform/testing/memory-platform';
import type { EventFormOpen, EventFormValues } from '../stores/event-form-store';
import { vaultOpen } from '../stores/session-store';
import { projectsDevice } from '../stores/testing/projects';
import { createAppContext } from './compose';

function services(overrides: Partial<AppServices> = {}): AppServices {
  const base = createAppServices({
    version: '0.1.0',
    buildConfig: {
      serverUrl: null,
      googleClientId: null,
      googleDesktopClientId: null,
      googleDesktopClientSecret: null,
      dropboxAppKey: null,
      dropboxTestApiUrl: null,
      microsoftClientId: null,
    },
    platform: memoryPlatform(),
  });
  return { ...base, ...overrides };
}

const storage = { getItem: () => null, setItem: () => undefined };

/** A full device of the account's list, as the server lists it. */
function listedDevice(id: string): AccountDevice {
  return {
    id,
    name: `Device ${id}`,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: new Date(0),
    lastActiveAt: new Date(0),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: new Uint8Array(32),
  };
}

/** The values of the event form open. */
function valuesOf(open: EventFormOpen | null): EventFormValues {
  if (open === null) {
    throw new Error('Nothing is open.');
  }
  return open.values;
}

const SESSION: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

describe('createAppContext', () => {
  it("given a server, when the home store checks it, then asks the server remote's about", async () => {
    // Arrange
    const remote = new ServerRemote(
      new ServerClient({
        baseUrl: 'https://api.example.com',
        fetch: () => Promise.resolve(new Response('{"version":"3.0.0"}')),
      }),
    );
    const context = createAppContext(services({ serverUrl: 'https://api.example.com', server: () => remote }), {
      storage,
      systemPrefersDark: false,
    });

    // Act
    await context.stores.home.getState().checkServer();

    // Assert
    expect(context.stores.home.getState().server).toEqual({
      state: 'reachable',
      url: 'https://api.example.com',
      version: '3.0.0',
    });
  });

  it('given a server address that is refused, when checked, then reports it unreachable with the reason', async () => {
    // Arrange
    const context = createAppContext(
      services({
        serverUrl: 'http://api.example.com',
        server: () => {
          throw new InvalidServerAddressError();
        },
      }),
      { storage, systemPrefersDark: false },
    );

    // Act
    await context.stores.home.getState().checkServer();

    // Assert
    expect(context.stores.home.getState().server).toEqual({
      state: 'unreachable',
      url: 'http://api.example.com',
      code: 'invalid-server-address',
    });
  });

  it('given no server and a dark system, when composed, then has the version, no server and the dark theme', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: true });

    // Assert
    expect(context.version).toBe('0.1.0');
    expect(context.stores.home.getState().server).toEqual({ state: 'not-configured' });
    expect(context.stores.theme.getState().theme).toBe('dark');
  });

  it.each([
    ['web', 'download'],
    ['desktop', 'dialog'],
  ] as const)(
    'given the %s platform saving files and no vault, when composed, then images export by its saving and not into a vault (UC-27)',
    (platform, savesBy) => {
      // Act
      const context = createAppContext(services({ platform, saveFile: () => Promise.resolve(true) }), {
        storage,
        systemPrefersDark: false,
      });

      // Assert
      const exports = context.stores.imageExport.getState();
      expect([exports.savesBy, exports.canSaveToVault]).toEqual([savesBy, false]);
    },
  );

  it("given a platform that scans, when composed, then the pairing screen can scan the other device's QR code; without one it types the code (UC-11 step 3, AF-05)", () => {
    // Act
    const scanning = createAppContext(services({ qrScanner: { read: () => Promise.resolve(null) } }), {
      storage,
      systemPrefersDark: false,
    });
    const typing = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(scanning.stores.pairDevice.getState().canScan).toBe(true);
    expect(typing.stores.pairDevice.getState().canScan).toBe(false);
  });

  it("given the platform's database, when composed, then opens and migrates it at start", async () => {
    // Arrange
    const recordStore = vi.fn(services().recordStore);

    // Act
    const context = createAppContext(services({ recordStore }), { storage, systemPrefersDark: false });

    // Assert
    expect(recordStore).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(context.stores.home.getState().localData).toMatchObject({ state: 'ready' });
    });
  });

  it('given an updater that finds a newer release, when composed, then the update store offers it', async () => {
    // Arrange
    const updater = { check: () => Promise.resolve({ version: '9.0.0', downloadAndInstall: () => Promise.resolve() }) };

    // Act
    const context = createAppContext(services({ updater }), { storage, systemPrefersDark: false });

    // Assert
    await vi.waitFor(() => {
      expect(context.stores.update.getState().status).toEqual({ state: 'available', version: '9.0.0' });
    });
  });

  it('given a server, when an invitation is registered with, then the device is signed in and its session kept', async () => {
    // Arrange
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return Promise.resolve(
        url.endsWith('/invitations/check')
          ? new Response('{"data":{"valid":true}}')
          : new Response(JSON.stringify({ data: SESSION }), { status: 201 }),
      );
    };
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('desktop', { fetch }),
    });
    const context = createAppContext(base, {
      storage,
      systemPrefersDark: false,
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
    });
    const registration = context.stores.registration.getState();

    // Act
    await registration.check('ABCD-EFGH-IJKL');
    await context.stores.registration.getState().submit({
      name: 'Ada',
      email: 'ada@example.com',
      password: 'correct horse battery',
      privacyNoticeAccepted: true,
    });

    // Assert
    expect(context.stores.registration.getState().status).toEqual({ state: 'registered' });
    expect(requests[1]?.body.device).toMatchObject({ name: 'Linux', platform: 'Linux', client: 'App' });
    expect(await (await base.deviceSessions()).load()).toEqual(SESSION);
  });

  it('given a server, when signed in with a password, then the device is signed in with its keys and its session kept', async () => {
    // Arrange
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return Promise.resolve(
        new Response(JSON.stringify({ data: { ...SESSION, requiresTwoFactor: false, hasVault: false } })),
      );
    };
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('desktop', { fetch }),
    });
    const context = createAppContext(base, {
      storage,
      systemPrefersDark: false,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    });

    // Act
    await context.stores.signIn.getState().submit({ email: 'ada@example.com', password: 'an old password' });

    // Assert
    expect(context.stores.signIn.getState().status).toEqual({ state: 'signed-in', hasVault: false });
    expect(requests[0]?.url).toBe('https://api.example.com/api/auth/login');
    expect(requests[0]?.body.device).toMatchObject({ name: 'Windows', platform: 'Windows', client: 'App' });
    expect(await (await base.deviceSessions()).load()).toEqual(SESSION);
  });

  it('given a server and a Google client, when signed in with Google, then the token goes to the server with the device and its session is kept', async () => {
    // Arrange
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return Promise.resolve(
        new Response(JSON.stringify({ data: { ...SESSION, requiresTwoFactor: false, hasVault: true } })),
      );
    };
    const obtainIdToken = vi.fn<(nonce: string) => Promise<string>>(() => Promise.resolve('google.id.token'));
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: 'web-client',
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('android', { fetch, googleIdentity: () => ({ kind: 'prompt', obtainIdToken }) }),
    });
    const context = createAppContext(base, {
      storage,
      systemPrefersDark: false,
      userAgent: 'Mozilla/5.0 (Linux; Android 15)',
    });

    // Act
    await context.stores.googleSignIn.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(context.stores.googleSignIn.getState().status).toEqual({ state: 'signed-in', hasVault: true });
    expect(requests[0]?.url).toBe('https://api.example.com/api/auth/google');
    expect(requests[0]?.body).toMatchObject({ idToken: 'google.id.token', nonce: obtainIdToken.mock.calls[0]?.[0] });
    expect(requests[0]?.body.device).toMatchObject({ client: 'App' });
    expect(await (await base.deviceSessions()).load()).toEqual(SESSION);
  });

  it('given a server, when a forgotten password is reset, then the link is asked for and the new password set through it', async () => {
    // Arrange
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, body: JSON.parse(init.body as string) as Record<string, unknown> });
      return Promise.resolve(new Response(JSON.stringify({ data: {} })));
    };
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('desktop', { fetch }),
    });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    const store = context.stores.passwordReset;

    // Act
    await store.getState().request('ada@example.com');
    store.getState().openLink('reset-token');
    await store.getState().submit('a brand new password');

    // Assert
    expect(store.getState().recovery).toEqual({ state: 'requested' });
    expect(store.getState().reset).toEqual({ state: 'changed' });
    expect(requests.map((request) => request.url)).toEqual([
      'https://api.example.com/api/auth/password-recovery',
      'https://api.example.com/api/auth/password-reset',
    ]);
    expect(await (await base.deviceSessions()).load()).toBeNull();
  });

  it('given a renewal that finds the session ended, when the app is told, then it asks to sign in again until the device signs in (UC-05 AF-01)', async () => {
    // Arrange
    let renewals = 0;
    const fetch: FetchLike = (url) => {
      if (url.endsWith('/api/sessions/renew')) {
        renewals += 1;
        return Promise.resolve(new Response(JSON.stringify({ errors: ['ended'] }), { status: 401 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ data: { ...SESSION, requiresTwoFactor: false, hasVault: true } })),
      );
    };
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await (await base.deviceSessions()).save({ ...SESSION, accessTokenExpiresAt: '2000-01-01T00:00:00Z' });

    // Act
    await base
      .session?.()
      .accessToken()
      .catch(() => undefined);
    const ended = context.stores.session.getState().ended;
    await context.stores.signIn.getState().submit({ email: 'ada@example.com', password: 'a password' });

    // Assert
    expect(renewals).toBe(1);
    expect(ended).toBe(true);
    expect(context.stores.session.getState().ended).toBe(false);
  });

  it('given no Google client, when composed, then Google sign-in is not offered', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.googleSignIn.getState().status).toEqual({ state: 'unavailable' });
  });

  it('given a session kept from before, when composed, then the device starts signed in', async () => {
    // Arrange
    const base = services();
    await (await base.deviceSessions()).save(SESSION);

    // Act
    const context = createAppContext(base, { storage, systemPrefersDark: false });

    // Assert
    await vi.waitFor(() => {
      expect(context.stores.session.getState().signedIn).toBe(true);
    });
  });

  it('given secure storage that cannot be read, when composed, then the device starts signed out', async () => {
    // Arrange
    const base = services({ deviceSessions: () => Promise.reject(new Error('The keychain is locked.')) });

    // Act
    const context = createAppContext(base, { storage, systemPrefersDark: false });

    // Assert
    await Promise.resolve();
    expect(context.stores.session.getState().signedIn).toBe(false);
  });

  it('given a signed-in device, when it signs out, then the server ends its session, its secrets are removed and it shows signed out (UC-06)', async () => {
    // Arrange
    const requests: { url: string; method: string | undefined }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, method: init.method });
      return Promise.resolve(new Response('{"messages":["This device is signed out."]}'));
    };
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    // An access token still valid: nothing is renewed first.
    await (await base.deviceSessions()).save({ ...SESSION, accessTokenExpiresAt: '2999-01-01T00:00:00Z' });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await vi.waitFor(() => {
      expect(context.stores.session.getState().signedIn).toBe(true);
    });

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(context.stores.signOut.getState().status).toEqual({ state: 'signed-out', serverSession: 'ended' });
    // Besides the account's details (UC-23 AF-01) and its subscription (UC-72), read once signed in, the one request is
    // the sign-out's.
    const read = ['/api/accounts/me', '/api/subscription'];
    expect(requests.filter(({ url }) => !read.some((path) => url.endsWith(path)))).toEqual([
      { url: 'https://api.example.com/api/sessions/current', method: 'DELETE' },
    ]);
    expect(await (await base.deviceSessions()).load()).toBeNull();
    expect(context.stores.session.getState()).toMatchObject({ signedIn: false, ended: false });
  });

  it('given a device that signed out, when it signs in again, then the sign-out is no longer told', async () => {
    // Arrange
    const fetch: FetchLike = (url) =>
      Promise.resolve(
        new Response(
          url.endsWith('/api/auth/login')
            ? JSON.stringify({ data: { ...SESSION, requiresTwoFactor: false, hasVault: false } })
            : '{}',
        ),
      );
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await context.stores.signOut.getState().start();
    const told = context.stores.signOut.getState().status.state;

    // Act
    await context.stores.signIn.getState().submit({ email: 'ada@example.com', password: 'a password' });

    // Assert
    expect(told).toBe('signed-out');
    expect(context.stores.signOut.getState().status).toEqual({ state: 'idle' });
    expect(context.stores.session.getState().signedIn).toBe(true);
  });

  it('given a device signed in on this run, when it signs out, then the sign-in screens start over instead of leading on to the vault', async () => {
    // Arrange
    const fetch: FetchLike = (url) =>
      Promise.resolve(
        new Response(
          url.endsWith('/api/auth/login')
            ? JSON.stringify({
                data: {
                  ...SESSION,
                  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
                  requiresTwoFactor: false,
                  hasVault: false,
                },
              })
            : '{}',
        ),
      );
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await context.stores.signIn.getState().submit({ email: 'ada@example.com', password: 'a password' });
    const before = context.stores.signIn.getState().status.state;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(before).toBe('signed-in');
    expect(context.stores.signIn.getState().status).toMatchObject({ state: 'credentials', problem: null });
  });

  it('given a device signed in on this run, when a renewal finds its session ended, then the sign-in screens start over (UC-05 AF-01)', async () => {
    // Arrange
    const fetch: FetchLike = (url) =>
      Promise.resolve(
        url.endsWith('/api/auth/login')
          ? new Response(JSON.stringify({ data: { ...SESSION, requiresTwoFactor: false, hasVault: true } }))
          : new Response('{"errors":["ended"]}', { status: 401 }),
      );
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await context.stores.signIn.getState().submit({ email: 'ada@example.com', password: 'a password' });

    // Act
    await base
      .session?.()
      .renew()
      .catch(() => undefined);

    // Assert
    expect(context.stores.session.getState().ended).toBe(true);
    expect(context.stores.signIn.getState().status).toMatchObject({ state: 'credentials' });
  });

  it('given the account shown on a signed-in device, when it signs out, then the account screen forgets it (UC-07, UC-06)', async () => {
    // Arrange
    const account = {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      createdAt: '2026-12-01T09:30:00+00:00',
      plan: null,
      storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
    };
    const fetch: FetchLike = (url) =>
      Promise.resolve(new Response(url.endsWith('/api/accounts/me') ? JSON.stringify({ data: account }) : '{}'));
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    await (await base.deviceSessions()).save({ ...SESSION, accessTokenExpiresAt: '2999-01-01T00:00:00Z' });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await context.stores.account.getState().load();
    const before = context.stores.account.getState().status;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(before).toMatchObject({ state: 'loaded', reading: { details: account, current: true } });
    expect(context.stores.account.getState().status).toEqual({ state: 'idle' });
  });

  it("given a device signed in, when composed, then the account's details load in the background, its item limit with them (UC-07, UC-23 AF-01)", async () => {
    // Arrange
    const account = {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      createdAt: '2026-12-01T09:30:00+00:00',
      plan: null,
      storage: { storedBytes: 0, quotaBytes: null, itemBytes: 2097152 },
    };
    const fetch = vi.fn<FetchLike>((url) =>
      Promise.resolve(new Response(url.endsWith('/api/accounts/me') ? JSON.stringify({ data: account }) : '{}')),
    );
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    await (await base.deviceSessions()).save({ ...SESSION, accessTokenExpiresAt: '2999-01-01T00:00:00Z' });

    // Act
    const context = createAppContext(base, { storage, systemPrefersDark: false });

    // Assert
    await vi.waitFor(() => {
      expect(context.stores.account.getState().status).toMatchObject({ state: 'loaded' });
    });
    expect(fetch).toHaveBeenCalledWith('https://api.example.com/api/accounts/me', expect.anything());
    expect(await base.account?.().itemLimit()).toBe(2097152);
  });

  it("given a device signed out, when composed, then the account's details are not asked for", async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{}')));
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });

    // Act
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await vi.waitFor(() => {
      expect(context.stores.home.getState().localData).toMatchObject({ state: 'ready' });
    });

    // Assert
    expect(fetch.mock.calls.map(([url]) => url)).not.toContain('https://api.example.com/api/accounts/me');
    expect(context.stores.account.getState().status).toEqual({ state: 'idle' });
  });

  it('given no server, when the account is loaded, then it says there is no server', async () => {
    // Arrange
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Act
    await context.stores.account.getState().load();

    // Assert
    expect(context.stores.account.getState().status).toEqual({ state: 'failed', code: 'no-server' });
  });

  it('given the account shown on a signed-in device, when the account is closed, then the device shows signed out and forgets what it showed (UC-08 step 5)', async () => {
    // Arrange
    const account = {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      createdAt: '2026-12-01T09:30:00+00:00',
      plan: null,
      storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
    };
    const fetch: FetchLike = (_url, init) =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            init.method === 'DELETE' ? { data: { closed: true, requiresTwoFactor: false } } : { data: account },
          ),
        ),
      );
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    await (await base.deviceSessions()).save({ ...SESSION, accessTokenExpiresAt: '2999-01-01T00:00:00Z' });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    context.stores.session.getState().found(true);
    await context.stores.account.getState().load();

    // Act
    await context.stores.closeAccount.getState().closeWithPassword('correct horse battery');

    // Assert
    expect(context.stores.closeAccount.getState().status).toEqual({ state: 'closed' });
    expect(context.stores.session.getState()).toMatchObject({ signedIn: false, ended: false });
    expect(context.stores.account.getState().status).toEqual({ state: 'idle' });
    expect(await (await base.deviceSessions()).load()).toBeNull();
  });

  it('given a closed account, when the device signs in again, then the closure is no longer told', async () => {
    // Arrange
    const fetch: FetchLike = (url) =>
      Promise.resolve(
        new Response(
          url.endsWith('/api/auth/login')
            ? JSON.stringify({ data: { ...SESSION, requiresTwoFactor: false, hasVault: false } })
            : JSON.stringify({ data: { closed: true, requiresTwoFactor: false } }),
        ),
      );
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      platform: memoryPlatform('web', { fetch }),
    });
    await (await base.deviceSessions()).save({ ...SESSION, accessTokenExpiresAt: '2999-01-01T00:00:00Z' });
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await context.stores.closeAccount.getState().closeWithPassword('correct horse battery');
    const told = context.stores.closeAccount.getState().status.state;

    // Act
    await context.stores.signIn.getState().submit({ email: 'ada@example.com', password: 'a password' });

    // Assert
    expect(told).toBe('closed');
    expect(context.stores.closeAccount.getState().status).toEqual({ state: 'idle', problem: null });
    expect(context.stores.session.getState().signedIn).toBe(true);
  });
});

describe('createAppContext vault setup (UC-09)', () => {
  it('given a vault created, when the device signs out, then creating a vault starts over', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const keys = new VaultKeyStore(new MemorySecureStorage());
    const creation = new VaultCreation({
      remote: () => remote,
      keys: () => Promise.resolve(keys),
      limits: { opsLimit: 1, memLimit: 8192 },
    });
    const context = createAppContext(services({ vaultCreation: () => creation }), {
      storage,
      systemPrefersDark: false,
    });
    await context.stores.vaultSetup.getState().choose('a quiet river', 'a quiet river');
    await context.stores.vaultSetup.getState().confirm();
    const created = context.stores.vaultSetup.getState().status;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(created).toEqual({ state: 'created' });
    expect(await remote.getEnvelopes()).not.toBeNull();
    expect(context.stores.vaultSetup.getState().status).toEqual({ state: 'choosing', problem: null });
  });

  it('given no server, when a vault is created, then the setup says there is none', async () => {
    // Arrange
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Act
    await context.stores.vaultSetup.getState().choose('a quiet river', 'a quiet river');

    // Assert
    expect(context.stores.vaultSetup.getState().status).toEqual({ state: 'choosing', problem: { kind: 'no-server' } });
  });
});

describe('createAppContext vault unlock (UC-10)', () => {
  it('given a vault unlocked, when the device signs out, then unlocking checks again', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const limits = { opsLimit: 1, memLimit: 8192 };
    const creation = new VaultCreation({
      remote: () => remote,
      keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
      limits,
    });
    await (await creation.prepare('a quiet river', 'a quiet river')).store();
    const unlock = new VaultUnlock({
      remote: () => remote,
      keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
    });
    const context = createAppContext(services({ vaultUnlock: () => unlock }), { storage, systemPrefersDark: false });
    await context.stores.vaultUnlock.getState().check();
    await context.stores.vaultUnlock.getState().unlock('a quiet river');
    const unlocked = context.stores.vaultUnlock.getState().status;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(unlocked).toEqual({ state: 'unlocked' });
    expect(context.stores.vaultUnlock.getState().status).toEqual({ state: 'checking' });
  });

  it('given no server, when the vault is unlocked, then unlocking says there is none', async () => {
    // Arrange
    const context = createAppContext(services(), { storage, systemPrefersDark: false });
    await context.stores.vaultUnlock.getState().check();

    // Act
    await context.stores.vaultUnlock.getState().unlock('a quiet river');

    // Assert
    expect(context.stores.vaultUnlock.getState().status).toEqual({ state: 'entering', problem: { kind: 'no-server' } });
  });
});

describe('createAppContext vault passphrase change (UC-12)', () => {
  it('given a passphrase changed, when the device signs out, then the change screen starts afresh', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const limits = { opsLimit: 1, memLimit: 8192 };
    const keys = new VaultKeyStore(new MemorySecureStorage());
    const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(keys), limits });
    await (await creation.prepare('a quiet river', 'a quiet river')).store();
    const change = new VaultPassphraseChange({ remote: () => remote, keys: () => Promise.resolve(keys), limits });
    const context = createAppContext(services({ vaultPassphraseChange: () => change }), {
      storage,
      systemPrefersDark: false,
    });
    await context.stores.changePassphrase.getState().change('a quiet river', 'a windy hill', 'a windy hill');
    const changed = context.stores.changePassphrase.getState().status;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(changed).toEqual({ state: 'changed' });
    expect(context.stores.changePassphrase.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given no server, when the passphrase is changed, then the change says there is none', async () => {
    // Arrange
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Act
    await context.stores.changePassphrase.getState().change('a quiet river', 'a windy hill', 'a windy hill');

    // Assert
    expect(context.stores.changePassphrase.getState().status).toEqual({
      state: 'entering',
      problem: { kind: 'no-server' },
    });
  });
});

describe('createAppContext vault recovery (UC-13)', () => {
  it('given a vault recovered, when the device signs out, then the recovery screen starts afresh', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const limits = { opsLimit: 1, memLimit: 8192 };
    const creation = new VaultCreation({
      remote: () => remote,
      keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
      limits,
    });
    const prepared = await creation.prepare('a quiet river', 'a quiet river');
    const recoveryKey = prepared.recoveryKey;
    await prepared.store();
    const recovery = new VaultRecovery({
      remote: () => remote,
      keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
      limits,
    });
    const context = createAppContext(services({ vaultRecovery: () => recovery }), {
      storage,
      systemPrefersDark: false,
    });
    await context.stores.vaultRecovery.getState().recover(recoveryKey, 'a windy hill', 'a windy hill');
    const recovered = context.stores.vaultRecovery.getState().status;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(recovered).toEqual({ state: 'recovered' });
    expect(context.stores.vaultRecovery.getState().status).toEqual({ state: 'entering', problem: null });
  });

  it('given no server, when the vault is recovered, then the recovery says there is none', async () => {
    // Arrange
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Act
    await context.stores.vaultRecovery.getState().recover('0000', 'a windy hill', 'a windy hill');

    // Assert
    expect(context.stores.vaultRecovery.getState().status).toEqual({
      state: 'entering',
      problem: { kind: 'no-server' },
    });
  });
});

describe('createAppContext: managing devices (UC-14)', () => {
  const BUILD = {
    serverUrl: 'https://api.example.com',
    googleClientId: null,
    googleDesktopClientId: null,
    googleDesktopClientSecret: null,
    dropboxAppKey: null,
    dropboxTestApiUrl: null,
    microsoftClientId: null,
  };
  const LIVE_SESSION: DeviceSession = { ...SESSION, accessTokenExpiresAt: '2999-01-01T00:00:00Z' };

  it('given a device signed in, when composed, then it connects live, and disconnects once it signs out', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(),
      liveConnection: () => connection,
    });
    await (await base.deviceSessions()).save(LIVE_SESSION);

    // Act
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await vi.waitFor(() => {
      expect(connection.state).toBe('connected');
    });
    context.stores.session.getState().signedOut();

    // Assert
    await vi.waitFor(() => {
      expect(connection.state).toBe('disconnected');
    });
  });

  it('given a device signed in, when the hub announces changes, then it syncs, and stops syncing once it signs out (UC-15)', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(),
      liveConnection: () => connection,
    });
    await (await base.deviceSessions()).save(LIVE_SESSION);
    const sync = vi.spyOn(base.sync ?? ({} as never), 'sync');
    const online = new Set<() => void>();
    const context = createAppContext(base, {
      storage,
      systemPrefersDark: false,
      onOnline: (handler) => {
        online.add(handler);
        return () => online.delete(handler);
      },
    });
    await vi.waitFor(() => {
      expect(connection.state).toBe('connected');
    });
    sync.mockClear();

    // Act
    connection.emit('ItemsChanged', { items: [] });
    for (const handler of online) {
      handler();
    }

    // Assert
    await vi.waitFor(() => {
      expect(sync).toHaveBeenCalledTimes(2);
    });
    expect(context.stores.sync.getState().available).toBe(true);
    context.stores.session.getState().signedOut();
    await vi.waitFor(() => {
      expect(online.size).toBe(0);
    });
    sync.mockClear();
    connection.emit('ItemsChanged', { items: [] });
    expect(sync).not.toHaveBeenCalled();
  });

  it('given a device signed in, when composed, then the subscription is read, followed live, and forgotten once it signs out (UC-72)', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(),
      liveConnection: () => connection,
    });
    await (await base.deviceSessions()).save(LIVE_SESSION);
    const read = vi.fn(() => Promise.resolve({ paymentsEnabled: true, subscription: null }));
    const billing = { read, startCheckout: vi.fn() } as unknown as BillingClient;
    const context = createAppContext({ ...base, billing: () => billing }, { storage, systemPrefersDark: false });
    await vi.waitFor(() => {
      expect(connection.state).toBe('connected');
    });
    await vi.waitFor(() => {
      expect(context.stores.billing.getState().status).toEqual({
        state: 'loaded',
        paymentsEnabled: true,
        subscription: null,
      });
    });

    // Act
    connection.emit('SubscriptionChanged', {
      subscription: {
        source: 'Paid',
        plan: 'Sync',
        period: 'Monthly',
        status: 'Active',
        active: true,
        currentPeriodEndsAt: null,
        scheduledChange: null,
      },
    });

    // Assert
    expect(context.stores.billing.getState().live).toBe(true);
    context.stores.session.getState().signedOut();
    expect(context.stores.billing.getState().status).toEqual({ state: 'idle' });
    connection.emit('SubscriptionChanged', { subscription: null });
    expect(context.stores.billing.getState().status).toEqual({ state: 'idle' });
  });

  it('given the customer area opened, when the app comes back into view, then the subscription is read again until sign-out (UC-74)', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(),
      liveConnection: () => connection,
    });
    await (await base.deviceSessions()).save(LIVE_SESSION);
    const read = vi.fn(() => Promise.resolve({ paymentsEnabled: true, subscription: null }));
    const openPortal = vi.fn(() => Promise.resolve({ url: 'https://moneta.example.com/customer/session/sl_1' }));
    const billing = { read, startCheckout: vi.fn(), openPortal } as unknown as BillingClient;
    const shown: string[] = [];
    const returns = new Set<() => void>();
    const context = createAppContext(
      {
        ...base,
        billing: () => billing,
        openBillingPage: () => ({
          show: (url) => {
            shown.push(url);
            return Promise.resolve();
          },
          cancel: () => undefined,
        }),
      },
      {
        storage,
        systemPrefersDark: false,
        onReturn: (handler) => {
          returns.add(handler);
          return () => returns.delete(handler);
        },
      },
    );
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });
    await context.stores.billing.getState().openPortal();
    read.mockClear();

    // Act
    for (const handler of returns) {
      handler();
    }

    // Assert
    expect(shown).toEqual(['https://moneta.example.com/customer/session/sl_1']);
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledOnce();
    });
    context.stores.session.getState().signedOut();
    expect(returns.size).toBe(0);
  });

  it('given the device connected live, when the hub says another device removed it, then the app asks to sign in again saying so (step 5)', async () => {
    // Arrange
    const connection = new FakeLiveConnection();
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform(),
      liveConnection: () => connection,
    });
    await (await base.deviceSessions()).save(LIVE_SESSION);
    const context = createAppContext(base, { storage, systemPrefersDark: false });
    await vi.waitFor(() => {
      expect(connection.state).toBe('connected');
    });

    // Act
    connection.emit('DeviceSignedOut', { reason: 'DeviceRemoved' });

    // Assert
    await vi.waitFor(() => {
      expect(context.stores.session.getState()).toMatchObject({ signedIn: false, ended: true, endReason: 'removed' });
    });
    expect(await (await base.deviceSessions()).load()).toBeNull();
    expect(context.stores.devices.getState().status).toEqual({ state: 'loading' });
    await vi.waitFor(() => {
      expect(connection.state).toBe('disconnected');
    });
  });

  it('given no vault, when composed, then there is no Trash to show (UC-51)', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.trash.getState().available).toBe(false);
  });

  it('given a vault, when an entry is restored from the Trash, then the notes read the vault folder again, and signing out forgets the Trash (UC-51)', async () => {
    // Arrange
    const tree = vi.fn(() => Promise.resolve({ name: '', path: '', folders: [], files: [] }));
    const deleted = new Date('2027-01-14T09:00:00.000Z');
    const notes = {
      // The Trash finds the entry first: the notes' and the projects' entries are one list (UC-31).
      trashEntries: () =>
        Promise.resolve([
          {
            id: 'n1',
            kind: 'note',
            path: 'Plan.md',
            trashedAt: deleted,
            files: ['Plan.md'],
            folders: [],
            items: [{ itemId: 'n1', kind: 'note', path: 'Plan.md' }],
          },
        ]),
      restore: () =>
        Promise.resolve({
          id: 'n1',
          kind: 'note',
          from: 'Plan.md',
          path: 'Plan.md',
          trashedAt: new Date('2027-01-14T09:00:00.000Z'),
          files: ['Plan.md'],
          folders: [],
          renamed: [],
        }),
      reconcilePins: () => Promise.resolve(0),
      pinnedNotes: () => Promise.resolve([]),
      tree,
    } as unknown as Notes;
    const context = createAppContext(services({ notes: () => notes }), { storage, systemPrefersDark: false });

    // Act
    await context.stores.trash.getState().restore('n1');

    // Assert
    await vi.waitFor(() => {
      expect(tree).toHaveBeenCalled();
    });
    expect(context.stores.trash.getState().restored).toMatchObject({ path: 'Plan.md' });
    await context.stores.signOut.getState().start();
    await vi.waitFor(() => {
      expect(context.stores.trash.getState().restored).toBeNull();
    });
  });

  it('given no vault, when composed, then there are no projects to show (UC-28)', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.projects.getState().available).toBe(false);
    expect(context.stores.board.getState().available).toBe(false);
  });

  it('given a vault, when projects are listed and the device signs out, then the projects are forgotten (UC-28)', async () => {
    // Arrange
    const listed = [
      {
        id: 'p1',
        kind: 'Normal',
        name: 'Home',
        key: 'home',
        inbox: false,
        contentKeyId: 'k',
        createdAt: 1,
        openWorkItems: 0,
      },
    ];
    const projects = {
      list: () => Promise.resolve(listed),
      board: () => Promise.resolve({ project: listed[0], view: null, columns: [] }),
    } as unknown as Projects;
    const context = createAppContext(services({ projects: () => projects }), { storage, systemPrefersDark: false });
    await context.stores.projects.getState().load();
    await context.stores.board.getState().open('home');

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(context.stores.projects.getState().available).toBe(true);
    await vi.waitFor(() => {
      expect(context.stores.projects.getState().projects).toBeNull();
      expect(context.stores.board.getState().board).toBeNull();
    });
  });

  it('given no vault, when composed, then there is no calendar to show (UC-40)', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.calendar.getState().available).toBe(false);
  });

  it('given a vault, when the calendar shows days and the device signs out, then they are forgotten (UC-40)', async () => {
    // Arrange
    const calendar = { entries: () => Promise.resolve([]) } as unknown as Calendar;
    const context = createAppContext(services({ calendar: () => calendar }), { storage, systemPrefersDark: false });
    await context.stores.calendar.getState().show('2026-12-07', '2026-12-13');
    const shown = context.stores.calendar.getState().entries;

    // Act
    await context.stores.signOut.getState().start();

    // Assert
    expect(shown).toEqual([]);
    await vi.waitFor(() => {
      expect(context.stores.calendar.getState()).toMatchObject({ range: null, entries: null });
    });
  });

  it('given reminders, when the device is found signed in and then signs out, then they start and stop (UC-41)', async () => {
    // Arrange
    const reminders = { start: vi.fn(() => Promise.resolve()), changed: vi.fn(() => Promise.resolve()), stop: vi.fn() };
    const context = createAppContext(services({ reminders }), { storage, systemPrefersDark: false });

    // Act
    context.stores.session.getState().found(true);
    const started = reminders.start.mock.calls.length;
    await context.stores.signOut.getState().start();

    // Assert
    expect(started).toBe(1);
    await vi.waitFor(() => {
      expect(reminders.stop).toHaveBeenCalledOnce();
    });
  });

  it('given a session alarm, when the device is found signed in and then signs out, then it starts and stops, and the session shown is forgotten (UC-45)', async () => {
    // Arrange
    const sessionAlarm = {
      start: vi.fn(() => Promise.resolve()),
      changed: vi.fn(() => Promise.resolve()),
      stop: vi.fn(),
    };
    const pomodoro = {
      current: vi.fn(() => Promise.resolve(null)),
      start: vi.fn(),
      settle: vi.fn(() => Promise.resolve([])),
      complete: vi.fn(() => Promise.resolve([])),
      offer: vi.fn(() => Promise.resolve(null)),
      superseded: vi.fn(() => Promise.resolve(null)),
      dismissSuperseded: vi.fn(),
    } as unknown as PomodoroSessions;
    const context = createAppContext(services({ sessionAlarm, pomodoro: () => pomodoro }), {
      storage,
      systemPrefersDark: false,
    });
    context.stores.pomodoro.setState({ notificationsOff: true });

    // Act
    context.stores.session.getState().found(true);
    const started = sessionAlarm.start.mock.calls.length;
    await context.stores.signOut.getState().start();

    // Assert
    expect(context.stores.pomodoro.getState().available).toBe(true);
    expect(started).toBe(1);
    await vi.waitFor(() => {
      expect(sessionAlarm.stop).toHaveBeenCalledOnce();
    });
    expect(context.stores.pomodoro.getState().notificationsOff).toBe(false);
  });

  it('given the Pomodoro settings changed here, when saved, then the offer is read again by them; signed out, they are forgotten (UC-49)', async () => {
    // Arrange
    const settings = { focusMinutes: 50, shortBreakMinutes: 5, longBreakMinutes: 15, sessionsBeforeLongBreak: 4 };
    const offer = vi.fn(() => Promise.resolve(null));
    const pomodoro = {
      current: vi.fn(() => Promise.resolve(null)),
      settle: vi.fn(() => Promise.resolve([])),
      complete: vi.fn(() => Promise.resolve([])),
      offer,
      superseded: vi.fn(() => Promise.resolve(null)),
      settings: vi.fn(() => Promise.resolve(settings)),
      changeSettings: vi.fn(() => Promise.resolve({ settings, changed: ['focusMinutes'] })),
    } as unknown as PomodoroSessions;
    const context = createAppContext(services({ pomodoro: () => pomodoro }), { storage, systemPrefersDark: false });
    const offeredBefore = offer.mock.calls.length;

    // Act
    await context.stores.pomodoroSettings.getState().save({
      focusMinutes: '50',
      shortBreakMinutes: '5',
      longBreakMinutes: '15',
      sessionsBeforeLongBreak: '4',
    });

    // Assert
    await vi.waitFor(() => {
      expect(offer.mock.calls.length).toBeGreaterThan(offeredBefore);
    });
    expect(context.stores.pomodoroSettings.getState().settings).toEqual(settings);
    await context.stores.signOut.getState().start();
    await vi.waitFor(() => {
      expect(context.stores.pomodoroSettings.getState().settings).toBeNull();
    });
  });

  it('given a session started from the dashboard, when it starts, then the end’s notification is planned again (UC-45)', async () => {
    // Arrange
    const sessionAlarm = {
      start: vi.fn(() => Promise.resolve()),
      changed: vi.fn(() => Promise.resolve()),
      stop: vi.fn(),
    };
    const session = { id: 's', state: 'running', endsAt: new Date(0) };
    const pomodoro = {
      current: vi.fn(() => Promise.resolve(null)),
      start: vi.fn(() => Promise.resolve({ session, stopped: [] })),
      settle: vi.fn(() => Promise.resolve([])),
      complete: vi.fn(() => Promise.resolve([])),
      offer: vi.fn(() => Promise.resolve(null)),
      superseded: vi.fn(() => Promise.resolve(null)),
      dismissSuperseded: vi.fn(),
    } as unknown as PomodoroSessions;
    const context = createAppContext(services({ sessionAlarm, pomodoro: () => pomodoro }), {
      storage,
      systemPrefersDark: false,
    });

    // Act
    await context.stores.pomodoro.getState().start(null);

    // Assert
    expect(sessionAlarm.changed).toHaveBeenCalledOnce();
  });

  it.each(['pause', 'resume', 'stop'] as const)(
    'given a session shown, when %s is pressed, then the end’s notification is planned again (UC-46)',
    async (action) => {
      // Arrange
      const sessionAlarm = {
        start: vi.fn(() => Promise.resolve()),
        changed: vi.fn(() => Promise.resolve()),
        stop: vi.fn(),
      };
      const session = { id: 's', state: 'running', endsAt: new Date(0) };
      const pomodoro = {
        current: vi.fn(() => Promise.resolve(session)),
        settle: vi.fn(() => Promise.resolve([])),
        complete: vi.fn(() => Promise.resolve([])),
        offer: vi.fn(() => Promise.resolve(null)),
        superseded: vi.fn(() => Promise.resolve(null)),
        [action]: vi.fn(() => Promise.resolve(session)),
      } as unknown as PomodoroSessions;
      const context = createAppContext(services({ sessionAlarm, pomodoro: () => pomodoro }), {
        storage,
        systemPrefersDark: false,
      });
      await context.stores.pomodoro.getState().load();

      // Act
      await context.stores.pomodoro.getState()[action]();

      // Assert
      expect(sessionAlarm.changed).toHaveBeenCalledOnce();
    },
  );

  it('given a board open and a session whose end passed, when the sessions are read, then it is completed, the end planned again, and the board counts the focus sessions again (UC-47)', async () => {
    // Arrange
    const device = await projectsDevice();
    try {
      await device.projects.create({ kind: 'Normal', name: 'Home' });
      const task = await device.workItems.createTask({ project: 'home', title: 'Paint', estimate: 2 });
      const sessionAlarm = {
        start: vi.fn(() => Promise.resolve()),
        changed: vi.fn(() => Promise.resolve()),
        stop: vi.fn(),
      };
      const counts = new Map<string, number>();
      const ended = { id: 's', kind: 'focus', state: 'completed', endsAt: new Date(0) };
      const pomodoro = {
        current: vi.fn(() => Promise.resolve(null)),
        settle: vi.fn(() => Promise.resolve([])),
        complete: vi.fn(() => {
          counts.set(task.id, 1);
          return Promise.resolve([ended]);
        }),
        offer: vi.fn(() => Promise.resolve(null)),
        superseded: vi.fn(() => Promise.resolve(null)),
        focusCounts: vi.fn(() => Promise.resolve(new Map(counts))),
      } as unknown as PomodoroSessions;
      const context = createAppContext(
        services({
          projects: () => device.projects,
          workItems: () => device.workItems,
          notes: () => device.notes,
          sessionAlarm,
          pomodoro: () => pomodoro,
        }),
        { storage, systemPrefersDark: false },
      );
      await context.stores.board.getState().open('home');
      const before = context.stores.board.getState().focusCounts;

      // Act
      await context.stores.pomodoro.getState().load();

      // Assert
      expect(before).toEqual(new Map());
      expect(sessionAlarm.changed).toHaveBeenCalledOnce();
      await vi.waitFor(() => {
        expect(context.stores.board.getState().focusCounts).toEqual(new Map([[task.id, 1]]));
      });
    } finally {
      device.close();
    }
  });

  it('given subscribed calendars, when the device is found signed in, then they are refreshed and the calendar read again; signed out, they stop and the list is forgotten (UC-43)', async () => {
    // Arrange
    const refresh = vi.fn(() => Promise.resolve([]));
    const subscriptions = {
      list: vi.fn(() => Promise.resolve([])),
      nextColor: vi.fn(() => Promise.resolve('blue' as const)),
      subscribe: vi.fn(),
      refresh,
      refreshNew: vi.fn(() => Promise.resolve([])),
    } as unknown as CalendarSubscriptions;
    const entries = vi.fn(() => Promise.resolve([]));
    const calendar = { entries } as unknown as Calendar;
    const context = createAppContext(
      services({ subscriptions: () => subscriptions, calendar: () => calendar, calendarFeeds: 'direct' }),
      { storage, systemPrefersDark: false },
    );
    await context.stores.calendar.getState().show('2026-12-07', '2026-12-13');
    await context.stores.subscriptions.getState().load();

    // Act
    context.stores.session.getState().found(true);
    await vi.waitFor(() => {
      expect(entries).toHaveBeenCalledTimes(2);
    });
    await context.stores.signOut.getState().start();

    // Assert
    expect(refresh).toHaveBeenCalledOnce();
    expect(context.stores.subscriptions.getState().available).toBe(true);
    await vi.waitFor(() => {
      expect(context.stores.subscriptions.getState().subscriptions).toBeNull();
    });
  });

  it('given events, when one is saved from the calendar, then the calendar is read again and the reminders decided again (UC-41)', async () => {
    // Arrange
    const reminders = { start: vi.fn(() => Promise.resolve()), changed: vi.fn(() => Promise.resolve()), stop: vi.fn() };
    const create = vi.fn(() => Promise.resolve({}));
    const events = { create } as unknown as Events;
    const entries = vi.fn(() => Promise.resolve([]));
    const calendar = { entries } as unknown as Calendar;
    const context = createAppContext(services({ reminders, events: () => events, calendar: () => calendar }), {
      storage,
      systemPrefersDark: false,
    });
    await context.stores.calendar.getState().show('2026-12-07', '2026-12-13');
    context.stores.eventForm.getState().startNew({ date: '2026-12-08', time: '09:00' });
    const { open } = context.stores.eventForm.getState();

    // Act
    await context.stores.eventForm.getState().save({ ...valuesOf(open), title: 'Dentist' }, 'series');

    // Assert
    expect(create).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(entries).toHaveBeenCalledTimes(2);
      expect(reminders.changed).toHaveBeenCalledOnce();
    });
  });

  it('given a work item moved to another day on the calendar, when moved, then the board open and the dashboard are read again (UC-42)', async () => {
    // Arrange
    const reschedule = vi.fn((entry: CalendarEntry, date: string) => Promise.resolve({ ...entry, date }));
    const calendar = { entries: () => Promise.resolve([]), reschedule } as unknown as Calendar;
    const context = createAppContext(services({ calendar: () => calendar }), { storage, systemPrefersDark: false });
    const board = vi.spyOn(context.stores.board.getState(), 'refresh');
    const today = vi.spyOn(context.stores.today.getState(), 'refresh');
    const rent = { kind: 'work-item', id: 't1', title: 'Pay rent', date: '2026-12-09', time: null } as CalendarEntry;

    // Act
    const moved = await context.stores.calendar.getState().reschedule(rent, '2026-12-10');

    // Assert
    expect(moved).toBe(true);
    expect(reschedule).toHaveBeenCalledWith(rent, '2026-12-10');
    expect(board).toHaveBeenCalledOnce();
    expect(today).toHaveBeenCalledOnce();
  });

  it('given no vault, when composed, then there are no events to make (UC-41)', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.eventForm.getState().available).toBe(false);
  });

  it('given a removal whose vault key needs the passphrase, when the device is removed, then the key replacement is read (UC-59)', async () => {
    // Arrange
    const remote = new MemoryRemote();
    remote.addDevice({ ...listedDevice('laptop'), current: true });
    remote.addDevice(listedDevice('phone'));
    const management = new DeviceManagement({
      remote: () => remote,
      keyReplacement: { afterRemoval: (keysDue) => Promise.resolve({ state: 'passphrase-needed', keysDue }) },
    });
    const status = vi.fn(() =>
      Promise.resolve({
        pending: true,
        resumable: false,
        needsPassphrase: true,
        keysDue: { vaultKey: true, contentKeyIds: [] },
        claim: null,
      }),
    );
    const replacer = { status } as unknown as KeyReplacer;
    const context = createAppContext(services({ deviceManagement: () => management, keyReplacement: () => replacer }), {
      storage,
      systemPrefersDark: false,
    });
    const devices = context.stores.devices;
    await devices.getState().load();
    const shown = devices.getState().status;
    const phone = shown.state === 'listed' ? shown.list.devices[1] : undefined;
    if (phone === undefined) {
      throw new Error('Expected the phone listed.');
    }
    devices.getState().askToRemove(phone);

    // Act
    await devices.getState().confirm();

    // Assert
    await vi.waitFor(() => {
      expect(context.stores.keyReplacement.getState().status).toMatchObject({ state: 'due', needsPassphrase: true });
    });
    expect(status).toHaveBeenCalled();
  });

  it('given a server, when composed, then the devices store manages the devices through it', async () => {
    // Arrange
    const management = new DeviceManagement({ remote: () => new MemoryRemote() });

    // Act
    const context = createAppContext(services({ deviceManagement: () => management }), {
      storage,
      systemPrefersDark: false,
    });
    await context.stores.devices.getState().load();

    // Assert
    expect(context.stores.devices.getState().status).toMatchObject({ state: 'listed', list: { devices: [] } });
  });

  it('given a board open, when a task is created on it, then the form offers the projects, its card shows and the projects list counts it (UC-32)', async () => {
    // Arrange
    const device = await projectsDevice();
    try {
      await device.projects.create({ kind: 'Normal', name: 'Home' });
      const context = createAppContext(
        services({ projects: () => device.projects, workItems: () => device.workItems, notes: () => device.notes }),
        { storage, systemPrefersDark: false },
      );
      await context.stores.projects.getState().load();
      await context.stores.board.getState().open('home');

      // Act
      await context.stores.tasks.getState().loadChoices();
      await context.stores.tasks.getState().create({ project: 'home', title: 'Paint' });

      // Assert
      await vi.waitFor(() => {
        expect([...context.stores.board.getState().tasks.values()].flat().map((task) => task.title)).toEqual(['Paint']);
        expect(context.stores.projects.getState().projects?.map((project) => project.openWorkItems)).toEqual([1]);
      });
      expect(context.stores.tasks.getState().choices?.map((project) => project.key)).toEqual(['home']);
    } finally {
      device.close();
    }
  });
});

describe('createAppContext: a vault kept on this device (UC-54)', () => {
  function deviceServices(overrides: Partial<AppServices> = {}): AppServices {
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      keeping: { kind: 'device' },
      platform: memoryPlatform(),
    });
    return { ...base, ...overrides };
  }

  it('given the vault kept on this device, when composed, then the vault is open with no session, there is no server, and sync is not shown', () => {
    // Act
    const context = createAppContext(deviceServices(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.session.getState()).toMatchObject({ signedIn: false, keptOnDevice: true });
    expect(context.stores.home.getState().server).toEqual({ state: 'kept-on-device' });
    expect(context.stores.sync.getState().available).toBe(false);
    expect(context.stores.projects.getState().available).toBe(true);
    expect(context.stores.whereKept.getState().keeping).toEqual({ kind: 'device' });
  });

  it("given the vault kept on this device, when composed, then the events' reminders, the session's end and its engine, kept on the device, are started", () => {
    // Arrange
    const reminders = { start: vi.fn(() => Promise.resolve()), changed: vi.fn(), stop: vi.fn() };
    const sessionAlarm = { start: vi.fn(() => Promise.resolve()), changed: vi.fn(), stop: vi.fn() };
    const kept = deviceServices({ reminders, sessionAlarm });
    if (kept.sync === null) {
      throw new Error('No engine.');
    }
    const start = vi.spyOn(kept.sync, 'start').mockReturnValue(undefined);

    // Act
    createAppContext(kept, { storage, systemPrefersDark: false });

    // Assert
    expect(reminders.start).toHaveBeenCalledOnce();
    expect(sessionAlarm.start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith({});
    expect(kept.sync.keptOnDevice).toBe(true);
  });

  /** A vault scan whose runs are counted, and whose listeners the test tells a report. */
  function fakeScan() {
    const listeners = new Set<(changes: readonly RemoteChange[], report: ScanReport) => void>();
    const report: ScanReport = {
      status: 'done',
      folder: 'ready',
      files: 0,
      added: [],
      changed: [],
      moved: [],
      trashed: [],
      forgotten: [],
      folders: [],
      waiting: [],
      unreadable: [],
    };
    return {
      scan: vi.fn(() => Promise.resolve(report)),
      rebuild: vi.fn(() => Promise.resolve(report)),
      onScanned: (listener: (changes: readonly RemoteChange[], report: ScanReport) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      tell: (changes: RemoteChange[], told: Partial<ScanReport> = {}) => {
        for (const listener of listeners) {
          listener(changes, { ...report, ...told });
        }
      },
    };
  }

  it('given an installed app keeping its vault, when it starts and comes back to the foreground, then the vault folder is compared each time, requests close together once (UC-17)', async () => {
    // Arrange
    vi.useFakeTimers();
    const scan = fakeScan();
    let foreground: () => void = () => undefined;
    const kept = deviceServices({ vaultScan: scan });
    if (kept.sync === null) {
      throw new Error('No engine.');
    }
    vi.spyOn(kept.sync, 'start').mockReturnValue(undefined);

    // Act
    createAppContext(kept, {
      storage,
      systemPrefersDark: false,
      onForeground: (handler) => {
        foreground = handler;
        return () => undefined;
      },
    });
    await vi.advanceTimersByTimeAsync(1000);
    const atStart = scan.scan.mock.calls.length;
    foreground();
    foreground();
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();

    // Assert
    expect(atStart).toBe(1);
    expect(scan.scan).toHaveBeenCalledTimes(2);
  });

  it('given a vault unlocked, or new files waiting for the first sync, when the engine says so, then the vault folder is compared again (UC-17, AF-01)', async () => {
    // Arrange
    vi.useFakeTimers();
    const scan = fakeScan();
    const kept = deviceServices({ vaultScan: scan });
    const engine = kept.sync;
    if (engine === null) {
      throw new Error('No engine.');
    }
    vi.spyOn(engine, 'start').mockReturnValue(undefined);
    const listeners: ((state: SyncState) => void)[] = [];
    vi.spyOn(engine, 'subscribe').mockImplementation((listener) => {
      listeners.push(listener);
      return () => undefined;
    });
    const tell = (status: SyncState['status']) => {
      for (const listener of listeners) {
        listener({ status, pending: 0, rejected: 0, failure: null, lastSyncedAt: null });
      }
    };
    createAppContext(kept, { storage, systemPrefersDark: false });
    await vi.advanceTimersByTimeAsync(1000);

    // Act
    tell('locked');
    tell('synced');
    await vi.advanceTimersByTimeAsync(1000);
    const afterUnlock = scan.scan.mock.calls.length;
    scan.tell([], { waiting: ['A.md'] });
    tell('synced');
    await vi.advanceTimersByTimeAsync(1000);
    tell('synced');
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();

    // Assert
    expect(afterUnlock).toBe(2);
    expect(scan.scan).toHaveBeenCalledTimes(3);
  });

  it('given a comparison that took in changes, when it ends, then the tree, the dashboard, the Trash and the drawings are read again (UC-17 step 5)', () => {
    // Arrange
    const scan = fakeScan();
    const kept = deviceServices({ vaultScan: scan });
    if (kept.sync === null) {
      throw new Error('No engine.');
    }
    vi.spyOn(kept.sync, 'start').mockReturnValue(undefined);
    const context = createAppContext(kept, { storage, systemPrefersDark: false });
    const notes = vi.spyOn(context.stores.notes.getState(), 'refresh').mockResolvedValue(undefined);
    const today = vi.spyOn(context.stores.today.getState(), 'refresh').mockResolvedValue(undefined);
    const trash = vi.spyOn(context.stores.trash.getState(), 'load').mockResolvedValue(undefined);
    const drawings = vi.spyOn(context.stores.drawings.getState(), 'load').mockResolvedValue(undefined);

    // Act
    scan.tell([]);
    const untouched = notes.mock.calls.length;
    scan.tell([{ itemId: 'i', kind: 'note', name: 'A.md', by: 'another app', trashed: false, cameBack: false }]);

    // Assert
    expect(untouched).toBe(0);
    expect([notes, today, trash, drawings].map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1, 1]);
  });

  it('given the browser, when composed, then nothing scans and the sync region shows no vault folder state', () => {
    // Act
    const context = createAppContext(deviceServices(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.vaultScan.getState()).toMatchObject({ available: false, canChoose: false });
  });

  it('given a server, when composed, then the vault is not open until the device signs in', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.session.getState().keptOnDevice).toBe(false);
  });
});

describe('createAppContext: a vault synced through a folder (UC-56)', () => {
  function folderServices() {
    const watchers = new Set<() => void>();
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: 'https://api.example.com',
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: null,
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      keeping: { kind: 'folder', path: '/home/ada/Sync' },
      platform: memoryPlatform('desktop', {
        remoteFolders: {
          choose: () => Promise.resolve({ kind: 'cancelled' }),
          open: () => new MemoryVaultStore(),
          watch: (_, onChange) => {
            watchers.add(onChange);
            return Promise.resolve(() => watchers.delete(onChange));
          },
        },
      }),
    });
    return { services: base, watchers };
  }

  it('given the vault kept through a folder, when composed, then the vault is open with no account, sync is shown, and its engine starts watching the folder', async () => {
    // Arrange
    const { services: folder, watchers } = folderServices();
    if (folder.sync === null) {
      throw new Error('No engine.');
    }
    const start = vi.spyOn(folder.sync, 'start').mockReturnValue(undefined);

    // Act
    const context = createAppContext(folder, { storage, systemPrefersDark: false });

    // Assert
    expect(context.stores.session.getState()).toMatchObject({
      signedIn: false,
      keptOnDevice: false,
      throughFolder: true,
    });
    expect(vaultOpen(context.stores.session.getState())).toBe(true);
    expect(context.stores.sync.getState().available).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    const triggers = start.mock.calls[0]?.[0];
    const changed = vi.fn();
    const unsubscribe = triggers?.onRemoteChanged?.(changed);
    await vi.waitFor(() => {
      expect(watchers.size).toBe(1);
    });
    for (const watcher of watchers) {
      watcher();
    }
    unsubscribe?.();
    expect(changed).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(watchers.size).toBe(0);
    });
  });
});

describe('createAppContext: a vault synced through Dropbox (UC-57)', () => {
  it('given the vault kept through Dropbox, when composed, then it is open with no account, its engine watches Dropbox, and the settings disconnect it', async () => {
    // Arrange
    const base = createAppServices({
      version: '0.1.0',
      buildConfig: {
        serverUrl: null,
        googleClientId: null,
        googleDesktopClientId: null,
        googleDesktopClientSecret: null,
        dropboxAppKey: 'fake-dropbox-app-key',
        dropboxTestApiUrl: null,
        microsoftClientId: null,
      },
      keeping: { kind: 'dropbox' },
      platform: memoryPlatform('web'),
    });
    const stopWatching = vi.fn();
    const watch = vi.fn(() => stopWatching);
    const disconnect = vi.fn(() => Promise.resolve(true));
    const dropbox = Object.assign(Object.create(base.dropbox) as NonNullable<AppServices['dropbox']>, {
      watch,
      disconnect,
      connected: () => Promise.resolve(true),
    });
    const composed = { ...base, dropbox };
    if (composed.sync === null) {
      throw new Error('No engine.');
    }
    const start = vi.spyOn(composed.sync, 'start').mockReturnValue(undefined);
    const syncNow = vi.spyOn(composed.sync, 'sync').mockResolvedValue({} as SyncReport);

    // Act
    const context = createAppContext(composed, { storage, systemPrefersDark: false });
    const unsubscribe = start.mock.calls[0]?.[0].onRemoteChanged?.(() => undefined);
    unsubscribe?.();
    await context.stores.whereKept.getState().load();
    await context.stores.whereKept.getState().disconnectDropbox();

    // Assert
    expect(context.stores.session.getState()).toMatchObject({ throughFolder: true, throughDropbox: true });
    expect(vaultOpen(context.stores.session.getState())).toBe(true);
    expect(watch).toHaveBeenCalledOnce();
    expect(stopWatching).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
    await vi.waitFor(() => {
      expect(syncNow).toHaveBeenCalled();
    });
  });
});
