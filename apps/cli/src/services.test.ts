import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appSetting, bundledMigrations, RecordStoreSyncItems, type FetchLike } from '@mosaic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DataFolderUnusableError } from './platform/errors';
import { createFakeKeyringAddon } from './platform/fake-keyring-addon';
import { createNodeServices, type NodeServicesOptions } from './services';

const folders: string[] = [];

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-cli-services-'));
  folders.push(folder);
  return folder;
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

async function services(overrides: Partial<NodeServicesOptions> = {}) {
  const dataDir = join(await temporaryFolder(), 'data');
  const options: NodeServicesOptions = {
    env: { MOSAIC_CLI_DATA_DIR: dataDir },
    platform: 'linux',
    homedir: '/home/nobody',
    loadAddon: () => Promise.resolve(createFakeKeyringAddon({ available: false }).addon),
    ...overrides,
  };
  return { dataDir, services: createNodeServices(options) };
}

describe('createNodeServices', () => {
  it('given a new data folder, when opened, then creates it private to the user and applies the migrations', async () => {
    // Arrange
    const { dataDir, services: node } = await services();

    // Act
    const folder = await node.openDataFolder();
    folder.close();

    // Assert
    expect(folder.dataDir).toBe(dataDir);
    expect(folder.migration).toEqual({ applied: bundledMigrations.length, schemaVersion: bundledMigrations.length });
    expect((await stat(dataDir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dataDir, 'mosaic.db'))).isFile()).toBe(true);
  });

  it('given an opened data folder, when opened again, then finds its records and applies nothing', async () => {
    // Arrange
    const { services: node } = await services();
    const first = await node.openDataFolder();
    await first.store.db.insert(appSetting).values({ key: 'theme', value: 'dark' });
    first.close();

    // Act
    const second = await node.openDataFolder();
    const settings = await second.store.db.select().from(appSetting);
    second.close();

    // Assert
    expect(second.migration.applied).toBe(0);
    expect(settings).toEqual([{ key: 'theme', value: 'dark' }]);
  });

  it('given changes waiting in the data folder, when the waiting uploads are counted, then answers them; and none without a folder', async () => {
    // Arrange
    const { services: node } = await services();
    const folder = await node.openDataFolder();
    const item = {
      itemId: 'item',
      kind: 'note',
      contentKeyId: 'key',
      name: 'n',
      body: new Uint8Array([1]),
      trashedAt: null,
      revision: null,
      base: null,
      pending: true,
      changedAt: new Date('2026-12-05T10:00:00Z'),
      rejection: null,
      failure: null,
    };
    const items = new RecordStoreSyncItems(folder.store, { vault: folder.vault });
    await items.put(item);
    await items.put({ ...item, itemId: 'synced', name: 'm', pending: false });
    folder.close();
    const { services: unusable } = await services({ env: { MOSAIC_CLI_DATA_DIR: '/dev/null/data' } });

    // Act
    const count = await node.pendingUploads.count();

    // Assert
    expect(count).toBe(1);
    expect(await unusable.pendingUploads.count()).toBe(0);
  });

  it("given an opened data folder, when a vault file is written, then it is in the folder's vault", async () => {
    // Arrange
    const { dataDir, services: node } = await services();
    const folder = await node.openDataFolder();

    // Act
    await folder.vault.write('Daily/2027-01-14.md', new TextEncoder().encode('# Thursday'));
    folder.close();

    // Assert
    expect((await stat(join(dataDir, 'vault', 'Daily', '2027-01-14.md'))).isFile()).toBe(true);
  });

  it("given an opened data folder, when a file is put in its Trash area, then it is in the folder's trash, outside its vault (UC-50)", async () => {
    // Arrange
    const { dataDir, services: node } = await services();
    const folder = await node.openDataFolder();

    // Act
    await folder.trash.write('0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90', new TextEncoder().encode('# Thursday'));
    const vault = await folder.vault.list();
    folder.close();

    // Assert
    expect((await stat(join(dataDir, 'trash', '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90'))).isFile()).toBe(true);
    expect(vault).toEqual([]);
  });

  it('given a data folder path that is a file, when opened, then fails naming the folder', async () => {
    // Arrange
    const { dataDir, services: node } = await services();
    await writeFile(dataDir, 'not a folder');

    // Act
    const act = node.openDataFolder();

    // Assert
    await expect(act).rejects.toThrow(DataFolderUnusableError);
    await expect(act).rejects.toThrow(`The data folder ${dataDir} cannot be used.`);
  });

  it('given a database file that is not SQLite, when opened, then fails as unusable', async () => {
    // Arrange
    const { dataDir, services: node } = await services();
    const { mkdir } = await import('node:fs/promises');
    await mkdir(dataDir, { recursive: true });
    await writeFile(join(dataDir, 'mosaic.db'), 'this is not a database, but a long enough text file');

    // Act
    const act = node.openDataFolder();

    // Assert
    await expect(act).rejects.toThrow(DataFolderUnusableError);
  });

  it('given no keychain and MOSAIC_CLI_KEY_FILE=1, when secure storage is chosen, then uses the data folder key file', async () => {
    // Arrange
    const dataDir = join(await temporaryFolder(), 'data');
    const { services: node } = await services({ env: { MOSAIC_CLI_DATA_DIR: dataDir, MOSAIC_CLI_KEY_FILE: '1' } });
    const warn = vi.fn();

    // Act
    const choice = await node.chooseSecureStorage(warn);
    await choice.storage?.set('device-session', 'token');

    // Assert
    expect(choice.backend).toBe('key-file');
    expect((await stat(join(dataDir, 'keys.json'))).mode & 0o777).toBe(0o600);
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each([{}, { MOSAIC_CLI_KEY_FILE: '0' }, { MOSAIC_CLI_KEY_FILE: 'yes' }])(
    'given no keychain and no opt-in (%o), when secure storage is chosen, then has none',
    async (env) => {
      // Arrange
      const dataDir = join(await temporaryFolder(), 'data');
      const { services: node } = await services({ env: { MOSAIC_CLI_DATA_DIR: dataDir, ...env } });

      // Act
      const choice = await node.chooseSecureStorage(vi.fn());

      // Assert
      expect(choice.backend).toBe('none');
    },
  );

  it('given the default loader, when secure storage is chosen, then the real add-on loads', async () => {
    // Arrange
    const dataDir = join(await temporaryFolder(), 'data');
    const node = createNodeServices({
      env: { MOSAIC_CLI_DATA_DIR: dataDir },
      platform: 'linux',
      homedir: '/home/nobody',
    });

    // Act
    const choice = await node.chooseSecureStorage(vi.fn());

    // Assert
    expect(['available', 'unavailable']).toContain(choice.keychain);
  });

  it('given the build, when asked, then reports the version and the default server', async () => {
    // Act
    const { services: node } = await services();

    // Assert
    expect(node.version).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(node.serverUrl === null || typeof node.serverUrl === 'string').toBe(true);
  });

  it("given a test build's fake Dropbox, when Dropbox is reached, then its requests go to the fake on this computer (UC-57)", async () => {
    // Arrange
    const urls: string[] = [];
    const fetch: FetchLike = (url) => {
      urls.push(url);
      return Promise.resolve(new Response('null'));
    };
    const { services: node } = await services({
      env: { MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data') },
      fetch,
      dropbox: { appKey: 'dropbox-key', testApiUrl: 'http://127.0.0.1:4180' },
    });

    // Act
    await node.dropbox?.fetch('https://api.dropboxapi.com/2/files/list_folder', { method: 'POST' });

    // Assert
    expect(node.dropbox?.appKey).toBe('dropbox-key');
    expect(urls).toEqual(['http://127.0.0.1:4180/api/2/files/list_folder']);
  });

  it('given a build without the Dropbox app key, when asked, then Dropbox is not configured', async () => {
    // Act
    const { services: node } = await services({
      env: { MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data') },
      dropbox: { appKey: null, testApiUrl: null },
    });

    // Assert
    expect(node.dropbox).toBeNull();
  });

  it('given MOSAIC_CLI_SERVER_URL, when asked, then it is the server, and the account endpoints go to it', async () => {
    // Arrange
    const urls: string[] = [];
    const fetch: FetchLike = (url) => {
      urls.push(url);
      return Promise.resolve(new Response('{"data":{}}'));
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: ' http://localhost:8080 ',
      },
      fetch,
    });

    // Act
    await node.accounts?.().resendTwoFactorCode('challenge');

    // Assert
    expect(node.serverUrl).toBe('http://localhost:8080');
    expect(urls).toEqual(['http://localhost:8080/api/auth/2fa/challenge/resend']);
  });

  it('given a subscribed calendar, when its feed is fetched, then it comes straight from its provider, not through the server (UC-43)', async () => {
    // Arrange
    const asked: { url: string; redirect: string | undefined }[] = [];
    const fetch: FetchLike = (url, init) => {
      asked.push({ url, redirect: init.redirect });
      return Promise.resolve(new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'));
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: 'http://localhost:8080',
      },
      fetch,
    });

    // Act
    const source = node.feedSource();
    const text = await source.fetch('https://calendar.example/team.ics');

    // Assert
    expect(source.throughServer).toBe(false);
    expect(text).toContain('BEGIN:VCALENDAR');
    expect(asked).toEqual([{ url: 'https://calendar.example/team.ics', redirect: 'manual' }]);
  });

  it('given MOSAIC_CLI_SERVER_URL, when a password reset is asked for, then it goes to that server (UC-04)', async () => {
    // Arrange
    const urls: string[] = [];
    const fetch: FetchLike = (url) => {
      urls.push(url);
      return Promise.resolve(new Response('{"data":{}}'));
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: 'http://localhost:8080',
      },
      fetch,
    });

    // Act
    await node.passwordReset?.().requestPasswordReset('ada@example.com');
    await node.passwordReset?.().resetPassword('reset-token', 'a brand new password');

    // Assert
    expect(urls).toEqual([
      'http://localhost:8080/api/auth/password-recovery',
      'http://localhost:8080/api/auth/password-reset',
    ]);
  });

  it("given MOSAIC_CLI_SERVER_URL, when the plans are read, then that server's offer is asked for (UC-71)", async () => {
    // Arrange
    const urls: string[] = [];
    const fetch: FetchLike = (url) => {
      urls.push(url);
      return Promise.resolve(
        new Response('{"data":{"paymentsEnabled":false,"plans":[],"limits":{"quotaBytes":null,"itemBytes":null}}}'),
      );
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: 'http://localhost:8080',
      },
      fetch,
    });

    // Act
    const offer = await node.serverOffer?.().read();

    // Assert
    expect(offer?.paymentsEnabled).toBe(false);
    expect(urls).toEqual(['http://localhost:8080/api/server']);
  });

  it('given MOSAIC_CLI_SERVER_URL, when the session is renewed, then the renewal token goes to that server (UC-05)', async () => {
    // Arrange
    const urls: string[] = [];
    const fetch: FetchLike = (url) => {
      urls.push(url);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            data: {
              accountId: 'account',
              deviceId: 'device',
              accessToken: 'access',
              accessTokenExpiresAt: '2026-12-04T13:15:00Z',
              renewalToken: 'renewal',
              renewalTokenExpiresAt: '2027-01-03T13:00:00Z',
            },
          }),
        ),
      );
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: 'http://localhost:8080',
      },
      fetch,
    });

    // Act
    await node.sessions?.().renewSession('renewal-token');

    // Assert
    expect(urls).toEqual(['http://localhost:8080/api/sessions/renew']);
  });

  it('given MOSAIC_CLI_SERVER_URL, when the CLI signs out, then the request goes to that server with the access token (UC-06)', async () => {
    // Arrange
    const requests: { url: string; method: string | undefined; authorization: string | null }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, method: init.method, authorization: new Headers(init.headers).get('Authorization') });
      return Promise.resolve(new Response('{"messages":["This device is signed out."]}'));
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: 'http://localhost:8080',
      },
      fetch,
    });
    const session = { accessToken: () => Promise.resolve('access-token'), refused: () => Promise.resolve(null) };

    // Act
    await node.signedIn?.(session).signOut();

    // Assert
    expect(requests).toEqual([
      { url: 'http://localhost:8080/api/sessions/current', method: 'DELETE', authorization: 'Bearer access-token' },
    ]);
    expect(await node.pendingUploads.count()).toBe(0);
  });

  it('given MOSAIC_CLI_SERVER_URL, when the vault is unlocked, then its envelopes are read from that server with the access token (UC-10)', async () => {
    // Arrange
    const requests: { url: string; method: string | undefined; authorization: string | null }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, method: init.method, authorization: new Headers(init.headers).get('Authorization') });
      return Promise.resolve(
        new Response('{"errors":["This account has no vault yet. Create it in the Mosaic app."]}', { status: 404 }),
      );
    };
    const { services: node } = await services({
      env: {
        MOSAIC_CLI_DATA_DIR: join(await temporaryFolder(), 'data'),
        MOSAIC_CLI_SERVER_URL: 'http://localhost:8080',
      },
      fetch,
    });
    const session = { accessToken: () => Promise.resolve('access-token'), refused: () => Promise.resolve(null) };

    // Act
    const envelopes = await node.vaultRemote?.(session).getEnvelopes();

    // Assert
    expect(envelopes).toBeNull();
    expect(requests).toEqual([
      { url: 'http://localhost:8080/api/vault', method: 'GET', authorization: 'Bearer access-token' },
    ]);
  });

  it.each([
    ['linux', 'Linux'],
    ['win32', 'Windows'],
  ] as const)('given the %s platform, when asked, then the device registers as %s', async (platform, expected) => {
    // Act
    const { services: node } = await services({ platform });

    // Assert
    expect(node.devicePlatform).toBe(expected);
  });

  it("given a Google desktop client, when Google is signed in to, then the address shown has the loopback redirect and the code is exchanged for Google's token", async () => {
    // Arrange
    const exchanged: URLSearchParams[] = [];
    const fetch = vi.fn<FetchLike>((_url, init) => {
      exchanged.push(new URLSearchParams(init.body as string));
      return Promise.resolve(Response.json({ id_token: 'google.id.token' }));
    });
    const { services: node } = await services({
      fetch,
      googleClient: { clientId: 'desktop-client', clientSecret: 'desktop-secret' },
    });

    // Act
    const token = await node.google?.('the-nonce', (url) => {
      const address = new URL(url);
      const redirect = address.searchParams.get('redirect_uri') ?? '';
      void globalThis.fetch(`${redirect}?state=${address.searchParams.get('state') ?? ''}&code=the-code`);
    });

    // Assert
    expect(token).toBe('google.id.token');
    expect(fetch).toHaveBeenCalledWith('https://oauth2.googleapis.com/token', expect.anything());
    expect(exchanged[0]?.get('code')).toBe('the-code');
    expect(exchanged[0]?.get('client_id')).toBe('desktop-client');
  });

  it('given no Google desktop client, when made, then there is no Google sign-in', async () => {
    // Act
    const { services: node } = await services({ googleClient: null });

    // Assert
    expect(node.google).toBeNull();
  });

  it('given a folder typed relative to the working folder, when resolved, then it is absolute, links followed, and one not made yet is resolved as typed (UC-56)', async () => {
    // Arrange
    const cwd = await temporaryFolder();
    const { dataDir, services: node } = await services({ cwd: () => cwd });

    // Act
    const existing = await node.resolveFolder('.');
    const missing = await node.resolveFolder(dataDir);
    const vault = await node.vaultFolderPath();

    // Assert
    expect(existing).toBe(await realpath(cwd));
    expect(missing).toBe(dataDir);
    expect(vault).toBe(join(dataDir, 'vault'));
  });
});
