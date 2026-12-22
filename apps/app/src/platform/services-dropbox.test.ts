import {
  DriveNotConnectedError,
  DROPBOX_LOOPBACK_REDIRECT,
  DropboxRemote,
  DropboxClient,
  SecureDropboxTokens,
} from '@mosaic/core';
import { FakeDropbox, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import type { DropboxAuthorization } from './dropbox-connector';
import { createAppServices } from './services';
import { DROPBOX_ADDRESS } from './vault-move';
import { memoryPlatform } from './testing/memory-platform';

// UC-57 in the app: the vault synced through Mosaic's app folder in Dropbox, with no account, on every platform.

const BUILD: BuildConfig = {
  serverUrl: 'https://mosaic-api.example.com',
  googleClientId: null,
  googleDesktopClientId: null,
  googleDesktopClientSecret: null,
  dropboxAppKey: 'fake-dropbox-app-key',
  dropboxTestApiUrl: null,
  microsoftClientId: null,
};

const PASSPHRASE = 'correct horse battery staple';
const FOLDER = '/home/ada/Sync';

/** An app connected to the fake Dropbox's account `accountId`, keeping its vault through it. */
async function dropboxApp(
  fake: FakeDropbox,
  accountId: string,
  options: { buildConfig?: BuildConfig; authorization?: DropboxAuthorization; connected?: boolean } = {},
) {
  const storage = new MemorySecureStorage();
  if (options.connected !== false) {
    await new SecureDropboxTokens(() => Promise.resolve(storage)).save(fake.issueTokens(accountId));
  }
  const services = createAppServices({
    version: '0.1.0',
    buildConfig: options.buildConfig ?? BUILD,
    keeping: { kind: 'dropbox' },
    platform: memoryPlatform('desktop', {
      fetch: fake.fetch,
      openSecureStorage: () => Promise.resolve(storage),
      ...(options.authorization === undefined ? {} : { dropboxAuthorization: options.authorization }),
    }),
    argon2idLimits: { opsLimit: 1, memLimit: 8192 },
  });
  return { services, storage };
}

describe('createAppServices: a vault synced through Dropbox (UC-57)', () => {
  it('given Dropbox kept, when composed, then no server is reached and the vault is set up, unlocked, paired and its devices managed through Dropbox', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();

    // Act
    const { services } = await dropboxApp(fake, account);

    // Assert
    expect(services.keeping).toEqual({ kind: 'dropbox' });
    expect(services.serverUrl).toBeNull();
    expect(services.server).toBeNull();
    expect(services.accounts).toBeNull();
    // No server, no plans (UC-71): the account screen, which offers them, is not shown either.
    expect(services.serverOffer).toBeNull();
    expect(services.remoteFolder).toBeNull();
    expect(services.dropbox).not.toBeNull();
    expect(services.sync).not.toBeNull();
    for (const service of [
      services.vaultCreation,
      services.vaultUnlock,
      services.addDevice,
      services.joinByPairing,
      services.deviceManagement,
      services.keyReplacement,
      services.vaultPassphraseChange,
      services.vaultRecovery,
    ]) {
      expect(service).not.toBeNull();
    }
  });

  it('given an empty app folder, when the vault is created, then it is in Dropbox, and a second app joins with the passphrase and sees its notes', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const first = await dropboxApp(fake, account);
    const second = await dropboxApp(fake, account);

    // Act
    const prepared = await first.services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();
    await first.services.notes?.().create({ name: 'Groceries', folder: '' });
    await first.services.sync?.sync();
    await second.services.vaultUnlock?.().unlock(PASSPHRASE);
    await second.services.sync?.sync();

    // Assert
    expect(fake.paths(account)).toContain('/vault/envelopes');
    expect(await second.services.notes?.().read('Groceries.md')).toBe('');
    const client = new DropboxClient({
      appKey: fake.appKey,
      tokens: new SecureDropboxTokens(() => Promise.resolve(first.storage)),
      fetch: fake.fetch,
    });
    const devices = await new DropboxRemote(client).listDevices();
    expect(devices.devices.map((device) => device.client)).toEqual(['App', 'App']);
  });

  it('given Dropbox watched, when another device changes the app folder, then the watcher is told', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const { services } = await dropboxApp(fake, account);
    const changed = vi.fn();
    const stop = services.dropbox?.watch(changed);
    await vi.waitFor(() => {
      expect(fake.requests.some((request) => request.path === 'files/list_folder/get_latest_cursor')).toBe(true);
    });

    // Act
    fake.put(account, '/items/1-00000000000000000000000000000001', new Uint8Array([1]));

    // Assert
    await vi.waitFor(() => {
      expect(changed).toHaveBeenCalled();
    });
    stop?.();
  });

  it('given Dropbox connected, when disconnected, then the tokens are revoked and removed, and sync says Dropbox is not connected (AF-04)', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const { services, storage } = await dropboxApp(fake, account);
    const prepared = await services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();

    // Act
    const revoked = await services.dropbox?.disconnect();
    const connected = await services.dropbox?.connected();

    // Assert
    expect(revoked).toBe(true);
    expect(connected).toBe(false);
    expect(fake.hasTokens(account)).toBe(false);
    expect(await new SecureDropboxTokens(() => Promise.resolve(storage)).load()).toBeNull();
    await services.sync?.sync().catch(() => undefined);
    expect(services.sync?.state.failure?.reason).toBe('drive-not-connected');
  });

  it('given a build without the Dropbox app key, when a vault kept in Dropbox syncs, then it reads Dropbox as not connected and offers no connection', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const { services } = await dropboxApp(fake, account, { buildConfig: { ...BUILD, dropboxAppKey: null } });

    // Act
    const failed = await services
      .vaultUnlock?.()
      .unlock(PASSPHRASE)
      .then(
        () => null,
        (error: unknown) => error,
      );

    // Assert
    expect(failed).toBeInstanceOf(DriveNotConnectedError);
    expect(services.dropboxConnector).toBeNull();
    expect(services.dropbox?.configured).toBe(false);
    expect(await services.dropbox?.connected()).toBe(false);
  });

  it('given the installed app connecting Dropbox, when the shell answers the redirect, then the code is exchanged and the tokens kept', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    // The shell adds the loopback address, opens Dropbox's page and answers the query Dropbox redirects back with.
    const authorize = vi.fn((url: string) => {
      const opened = new URL(url);
      opened.searchParams.set('redirect_uri', DROPBOX_LOOPBACK_REDIRECT);
      const { code, state } = fake.authorizeUrl(opened.toString(), account);
      return Promise.resolve(`state=${state ?? ''}&code=${code}`);
    });
    const { services } = await dropboxApp(fake, account, {
      connected: false,
      authorization: { kind: 'prompt', authorize },
    });

    // Act
    await services.dropboxConnector?.connect('reconnect');

    // Assert
    expect(new URL(authorize.mock.calls[0]?.[0] ?? '').searchParams.has('redirect_uri')).toBe(false);
    expect(await services.dropbox?.connected()).toBe(true);
  });
});

describe('createAppServices: moving to and from Dropbox (UC-57, UC-55)', () => {
  /** The shell's answer to Dropbox's page: the account allows Mosaic, and Dropbox redirects to the loopback address. */
  function shellFor(fake: FakeDropbox, account: string): DropboxAuthorization {
    return {
      kind: 'prompt',
      authorize: (url) => {
        const opened = new URL(url);
        opened.searchParams.set('redirect_uri', DROPBOX_LOOPBACK_REDIRECT);
        const { code, state } = fake.authorizeUrl(opened.toString(), account);
        return Promise.resolve(`state=${state ?? ''}&code=${code}`);
      },
    };
  }

  function folderApp(files: MemoryVaultStore, fake: FakeDropbox, account: string) {
    const storage = new MemorySecureStorage();
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      keeping: { kind: 'folder', path: FOLDER },
      platform: memoryPlatform('desktop', {
        fetch: fake.fetch,
        openSecureStorage: () => Promise.resolve(storage),
        remoteFolders: {
          choose: () => Promise.resolve({ kind: 'cancelled' }),
          open: () => files,
          watch: () => Promise.resolve(() => undefined),
        },
        dropboxAuthorization: shellFor(fake, account),
      }),
      argon2idLimits: { opsLimit: 1, memLimit: 8192 },
    });
    return { services, storage };
  }

  it('given a vault in a folder, when moved to Dropbox, then Dropbox is connected, the items go there, and another device of the folder follows it there with its keys', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const files = new MemoryVaultStore();
    const mover = folderApp(files, fake, account);
    const follower = folderApp(files, fake, account);
    const prepared = await mover.services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();
    await mover.services.notes?.().create({ name: 'Groceries', folder: '' });
    await mover.services.sync?.sync();
    await follower.services.vaultUnlock?.().unlock(PASSPHRASE);
    // The follower signed a change of its own: the vault in Dropbox lists it among its former devices.
    await follower.services.notes?.().create({ name: 'Errands', folder: '' });
    await follower.services.sync?.sync();
    await mover.services.sync?.sync();
    const move = mover.services.vaultMove?.('Laptop');
    if (move === undefined) {
      throw new Error('No move.');
    }

    // Act
    const before = await move.dropboxConnected();
    await move.connectDropbox();
    const check = await move.check(DROPBOX_ADDRESS);
    const done = await move.move(DROPBOX_ADDRESS, () => undefined);
    await follower.services.sync?.sync();
    const followed = follower.services.movedVault?.();
    const moved = await followed?.moved();
    await followed?.connectDropbox();
    const outcome = await followed?.joinDropbox();

    // Assert
    expect(move.canMoveToDropbox).toBe(true);
    expect(before).toBe(false);
    expect(check.items).toBeGreaterThan(0);
    expect(done.keeping).toEqual({ kind: 'dropbox' });
    expect(fake.paths(account)).toContain('/vault/envelopes');
    expect(moved?.kind).toBe('Dropbox');
    expect(followed?.canFollowToDropbox).toBe(true);
    expect(outcome).toBe('joined');
  });

  it('given a vault in Dropbox, when moved to this device, then it stays here alone and Dropbox records the move', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const { services } = await dropboxApp(fake, account);
    const prepared = await services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();
    await services.sync?.sync();
    const move = services.vaultMove?.('Laptop');

    // Act
    const from = move?.from;
    const done = await move?.moveToDevice();

    // Assert
    expect(from).toBe('dropbox');
    expect(done?.keeping).toEqual({ kind: 'device' });
    expect(fake.paths(account)).toContain('/vault/moved');
  });

  it('given a move to Dropbox stopped midway, when cancelled, then the records go and what was copied stays', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const account = fake.createAccount();
    const files = new MemoryVaultStore();
    const mover = folderApp(files, fake, account);
    const prepared = await mover.services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();
    await mover.services.notes?.().create({ name: 'Groceries', folder: '' });
    await mover.services.notes?.().create({ name: 'Errands', folder: '' });
    await mover.services.sync?.sync();
    const move = mover.services.vaultMove?.('Laptop');
    await move?.connectDropbox();
    // Dropbox stops answering once the first item is there.
    await move
      ?.move(DROPBOX_ADDRESS, () => {
        fake.failRequests(1000, 503);
      })
      .catch(() => undefined);
    const under = await move?.underWay();

    // Act
    const cancelled = await move?.cancel();

    // Assert
    expect(under?.destination.kind).toBe('dropbox');
    expect(cancelled).toBeDefined();
    expect(await move?.underWay()).toBeNull();
  });
});
