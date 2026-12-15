import {
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  NotSignedInError,
  QuotaExceededError,
  randomKey,
  RecordStoreSyncItems,
  RemoteUnavailableError,
  SessionEndedError,
  SubscriptionRequiredError,
  SyncEngine,
  DeletedVaultRecord,
  VaultKeyStore,
  VaultLockedError,
  storedKeyRing,
  storedSigningDevice,
  type AccountDevice,
  type AccountSubscription,
  type RecordStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor } from '../output';
import type { Services } from '../services';
import { createFakeServices } from '../testing';
import { formatSync, formatSyncStatus, syncNow, syncStatus } from './sync';
import { formatUploadAgain, uploadVaultAgain } from './upload-again';

const KEY_ID = 'c3333333-0000-4000-8000-000000000000';
const CLI_ID = 'c0ffee00-0000-4000-8000-000000000001';
const PHONE_ID = 'c0ffee00-0000-4000-8000-000000000002';
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, name: string, signingPublicKey: Uint8Array): AccountDevice {
  return {
    id,
    name,
    platform: 'Linux',
    client: 'Cli',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-05T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

async function openStore(): Promise<RecordStore> {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  return store;
}

/** A device of the vault: its secure storage holding a session and the vault's keys, and its records. */
async function deviceOf(remote: MemoryRemote, id: string, name: string, contentKey: Uint8Array, unlocked = true) {
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (unlocked) {
    await new VaultKeyStore(storage).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, contentKey]]),
      projectKeys: new Map(),
    });
  }
  remote.addDevice(listed(id, name, keys.signingPublicKey));
  const store = await openStore();
  const vault = new MemoryVaultStore();
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(new RecordStoreSyncItems(store, { vault })),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
  });
  return { storage, store, vault, engine };
}

async function setup(options: { unlocked?: boolean; signedIn?: boolean; server?: boolean } = {}) {
  const remote = new MemoryRemote();
  const contentKey = await randomKey();
  const cli = await deviceOf(remote, CLI_ID, 'Mosaic CLI on Linux', contentKey, options.unlocked ?? true);
  if (options.signedIn === false) {
    await new DeviceSessionStore(cli.storage).clear();
  }
  const phone = await deviceOf(remote, PHONE_ID, 'Phone', contentKey);
  const server = options.server ?? true;
  const services = createFakeServices({
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    vaultRemote: server ? () => remote : null,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage: cli.storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store: cli.store,
        vault: cli.vault,
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 2 },
        close: () => undefined,
      }),
  });
  return { remote, cli, phone, services };
}

const warn = () => undefined;
const note = (name: string, text: string) => ({ kind: 'note', name, body: new TextEncoder().encode(text) });

describe('syncNow', () => {
  it("given another device's change and one waiting here, when the CLI syncs, then it downloads one and uploads the other", async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    await phone.engine.save(note('From the phone', 'a'));
    await phone.engine.sync();
    await cli.engine.save(note('From the CLI', 'b'));

    // Act
    const report = await syncNow(services, warn);

    // Assert
    expect(report).toEqual({
      status: 'synced',
      pulled: 1,
      pushed: 1,
      merged: 0,
      conflictCopies: 0,
      rejected: 0,
      pending: 0,
      items: 2,
    });
    await phone.engine.sync();
    expect((await phone.engine.items()).map((item) => item.name).sort()).toEqual(['From the CLI', 'From the phone']);
  });

  it('given the server unreachable, when the CLI syncs, then it fails as unreachable, saying what waits (AF-02)', async () => {
    const { cli, remote, services } = await setup();
    await cli.engine.save(note('Offline', 'x'));
    remote.failNext('listChanges', new RemoteUnavailableError());

    const act = syncNow(services, warn);

    await expect(act).rejects.toMatchObject({
      code: 'remote-unavailable',
      message: 'The server cannot be reached: 1 change waits on this device and uploads at the next sync.',
    });
    expect(exitCodeFor('remote-unavailable')).toBe(6);
  });

  it.each<[Error, string, number]>([
    [new QuotaExceededError(90, 92, false), 'quota-exceeded', 8],
    [new SubscriptionRequiredError(true), 'subscription-required', 8],
  ])(
    'given an upload refused with %s, when the CLI syncs, then it fails with code %s, exit %i',
    async (error, code, exit) => {
      const { cli, remote, services } = await setup();
      await cli.engine.save(note('n', 'x'));
      remote.failNext('putItem', error);

      const act = syncNow(services, warn);

      await expect(act).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(exit);
    },
  );

  it('given a locked vault, when the CLI syncs, then it asks to unlock it first', async () => {
    const { services } = await setup({ unlocked: false });

    await expect(syncNow(services, warn)).rejects.toBeInstanceOf(VaultLockedError);
  });

  it('given a signed-out CLI, when it syncs, then it asks to sign in', async () => {
    const { services } = await setup({ signedIn: false });

    await expect(syncNow(services, warn)).rejects.toBeInstanceOf(NotSignedInError);
  });

  it('given no server, when the CLI syncs, then it says there is none', async () => {
    const { services } = await setup({ server: false });

    await expect(syncNow(services, warn)).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('syncStatus', () => {
  it('given changes waiting and one refused, when the status is read, then it reports them without reaching the server', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    await cli.engine.save(note('Big', 'x'));
    remote.failNext('putItem', new QuotaExceededError(90, 92, false));
    await cli.engine.sync();
    remote.calls.length = 0;

    // Act
    const report = await syncStatus(services, warn);

    // Assert
    expect(report).toEqual({
      items: 1,
      pending: 1,
      rejected: 0,
      failures: [{ itemId: expect.any(String) as string, name: 'Big', reason: 'quota-exceeded' }],
      unreadable: [],
    });
    expect(remote.calls).toEqual([]);
  });

  it('given a file of the vault folder a sync could not read, when the status is read, then it lists it with why, until a scan reads it (UC-17 AF-02)', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.engine.sync();
    await cli.vault.write('Locked.md', new TextEncoder().encode('# Locked'));
    cli.vault.makeUnreadable('Locked.md');
    const warnings: [string, string][] = [];
    await syncNow(services, (code, message) => warnings.push([code, message]));

    // Act
    const report = await syncStatus(services, warn);
    cli.vault.readable('Locked.md');
    await syncNow(services, warn);
    const after = await syncStatus(services, warn);

    // Assert
    expect(warnings).toEqual([
      ['unreadable-files', '1 file of the vault folder could not be read: Locked.md (permission denied).'],
    ]);
    expect(report.unreadable).toEqual([{ path: 'Locked.md', reason: 'permission' }]);
    expect(formatSyncStatus(report)).toContain('Locked.md: permission denied.');
    expect(after.unreadable).toEqual([]);
  });
});

describe('syncNow and outside changes (UC-17)', () => {
  it('given a note another app added to the vault folder, when the CLI syncs, then it is uploaded as a new note', async () => {
    // Arrange
    const { cli, phone, services } = await setup();
    await cli.engine.sync();
    await cli.vault.write('From another app.md', new TextEncoder().encode('# Hello'));

    // Act
    const report = await syncNow(services, warn);

    // Assert
    expect(report).toMatchObject({ pushed: 1, items: 1 });
    await phone.engine.sync();
    expect((await phone.engine.items()).map((item) => item.name)).toEqual(['From another app.md']);
  });

  it('given the vault folder gone while items were indexed, when the CLI syncs, then it warns and deletes nothing (AF-03)', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.engine.sync();
    await cli.vault.write('A.md', new TextEncoder().encode('# A'));
    await syncNow(services, warn);
    cli.vault.setFolderState('missing');
    const warnings: string[] = [];

    // Act
    const report = await syncNow(services, (code) => warnings.push(code));

    // Assert
    expect(warnings).toEqual(['vault-folder-unavailable']);
    expect(report).toMatchObject({ pushed: 0, items: 1 });
    expect((await cli.engine.items())[0]?.trashedAt).toBeNull();
  });
});

describe('formatSync', () => {
  it('given a sync, when shown as text, then says what moved', () => {
    expect(
      formatSync({
        status: 'synced',
        pulled: 2,
        pushed: 1,
        merged: 1,
        conflictCopies: 1,
        rejected: 1,
        pending: 0,
        items: 7,
      }),
    ).toBe(
      [
        'Synced: 2 downloaded, 1 uploaded, 1 merged, 1 conflict copy made.',
        '1 change from another device was set aside: its signature does not hold for a device allowed to make it, or this device cannot open it.',
      ].join('\n'),
    );
  });

  it('given the status, when shown as text, then says what waits and why', () => {
    expect(
      formatSyncStatus({
        items: 3,
        pending: 2,
        rejected: 0,
        failures: [{ itemId: 'i', name: 'Big', reason: 'item-too-large' }],
        unreadable: [],
      }),
    ).toBe(['3 items on this device; 2 changes wait to upload.', 'Big: larger than the item limit.'].join('\n'));
  });
});

describe('ending the subscription (UC-76)', () => {
  /** The account's subscription as the server reads it, the CLI's other services as `setup` made them. */
  function withSubscription(services: Services, read: AccountSubscription): Services {
    return {
      ...services,
      billing: () => ({
        read: () => Promise.resolve(read),
        startCheckout: () => Promise.reject(new Error('Not expected.')),
        previewChange: () => Promise.reject(new Error('Not expected.')),
        changePlan: () => Promise.reject(new Error('Not expected.')),
        keepPlan: () => Promise.reject(new Error('Not expected.')),
        openPortal: () => Promise.reject(new Error('Not expected.')),
      }),
    };
  }

  it('given an ended subscription, when the CLI syncs, then it fails with subscription-ended, exit 8, saying when the server deletes its copy', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    await cli.engine.save(note('n', 'x'));
    remote.failNext('putItem', new SubscriptionRequiredError(false));
    const ended = withSubscription(services, {
      paymentsEnabled: true,
      subscription: {
        source: 'Paddle',
        plan: 'Sync',
        period: 'Monthly',
        status: 'Ended',
        active: false,
        currentPeriodEndsAt: '2027-01-15T12:00:00+00:00',
        scheduledChange: null,
        paysWithPix: false,
      },
      firstPaidAt: null,
      vaultDeletesAt: '2027-02-14T12:00:00+00:00',
      vaultDeletedAt: null,
    });

    // Act
    const act = syncNow(ended, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'subscription-ended' });
    await expect(act).rejects.toThrow(
      /syncing stopped: 1 change waits on this computer, and your data stays here\. The server deletes its copy of the vault on 2027-02-14\./u,
    );
    expect(exitCodeFor('subscription-ended')).toBe(8);
  });

  it('given a vault the server deleted, when the CLI syncs, then it fails with vault-deleted, exit 8, and stays stopped', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    await cli.engine.save(note('Kept', 'x'));
    remote.deleteVault(new Date('2027-02-14T03:00:00Z'));

    // Act
    const act = syncNow(services, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-deleted' });
    await expect(syncNow(services, warn)).rejects.toThrow(
      /deleted its copy of the vault on 2027-02-14.*`mosaic vault upload-again`/u,
    );
    expect(await new DeletedVaultRecord(cli.store).load()).not.toBeNull();
    expect(exitCodeFor('vault-deleted')).toBe(8);
  });

  it('given a deleted vault, when the CLI uploads it again with a new passphrase, then a new recovery key is shown once and it syncs again', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    await cli.engine.save(note('Kept', 'x'));
    await cli.engine.sync();
    remote.deleteVault(new Date('2027-02-14T03:00:00Z'));
    await expect(syncNow(services, warn)).rejects.toMatchObject({ code: 'vault-deleted' });
    const typing: Services = {
      ...services,
      terminal: { ...services.terminal, readStdin: () => Promise.resolve('correct horse battery staple\n') },
    };

    // Act
    const report = await uploadVaultAgain(typing, { yes: true, passphraseStdin: true, input: false }, warn);
    const synced = await syncNow(services, warn);

    // Assert
    expect(report.items).toBe(1);
    expect(formatUploadAgain(report)).toContain(report.recoveryKey);
    expect(formatUploadAgain(report)).toContain('the old one no longer works');
    expect(synced.status).toBe('synced');
    expect(await new DeletedVaultRecord(cli.store).load()).toBeNull();
  });

  it('given a vault the server holds, when the CLI uploads it again, then it is refused with vault-not-deleted and nothing is asked', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.engine.save(note('Kept', 'x'));
    await cli.engine.sync();

    // Act
    const act = uploadVaultAgain(services, { yes: true, input: false }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-not-deleted' });
  });
});
