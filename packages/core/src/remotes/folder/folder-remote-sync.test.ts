import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { SessionEndedError, AgentDeviceRefusedError } from '../../accounts/errors';
import type { DeviceKeys } from '../../crypto/device-keys';
import { CurrentDeviceRemovalError, DeviceNotFoundError } from '../../devices/errors';
import { NodeVaultStore } from '../../node/node-vault-store';
import type { VaultStore } from '../../storage/vault-store';
import { FakeClock } from '../../testing/fake-clock';
import { MemoryVaultStore } from '../../testing/memory-vault-store';
import { SAMPLE_PERSONAL_KEY_ID, sampleVault } from '../../testing/sample-vault';
import { newDeviceKeys } from '../../testing/unlocked-vault';
import { randomKey } from '../../vault/vault-crypto';
import { FolderUnreachableError, RemoteConflictError, VaultMovedElsewhereError, VaultMovedError } from '../errors';
import type { ItemUpload } from '../remote';
import { encodeItemFile } from './folder-files';
import { FolderLockedError, LOCK_FILE } from './folder-lock';
import { FolderRemote, type FolderSelf } from './folder-remote';

const START = new Date('2026-12-13T10:00:00Z');
const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-folder-uc56-'));
  folders.push(folder);
  return folder;
}

const upload: ItemUpload = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  baseRevision: null,
  contentKeyId: '5d2a9e1c-7b44-4c1a-8f3e-2a6b9c0d1e2f',
  deviceId: 'app',
  trashedAt: null,
  signature: new Uint8Array([1]),
  content: new Uint8Array([10, 20, 30]),
};

function selfOf(
  id: string,
  keys: DeviceKeys,
  vaultKey: Uint8Array | null,
  extra: Partial<FolderSelf> = {},
): FolderSelf {
  return {
    id,
    name: `Device ${id}`,
    platform: 'Linux',
    client: id === 'cli' ? 'Cli' : 'App',
    kind: vaultKey === null ? 'Agent' : 'Full',
    projects: vaultKey === null ? ['a1111111-0000-4000-8000-000000000000'] : null,
    encryptionPublicKey: keys.encryptionPublicKey,
    signingPublicKey: keys.signingPublicKey,
    signingPrivateKey: keys.signingPrivateKey,
    vaultKey,
    ...extra,
  };
}

/** Two programs on one computer sharing one folder: the app, which made the vault, and the CLI. */
async function twoPrograms<T extends VaultStore = MemoryVaultStore>(files: T = new MemoryVaultStore() as unknown as T) {
  const clock = new FakeClock(START);
  const vaultKey = await randomKey();
  const appKeys = await newDeviceKeys();
  const cliKeys = await newDeviceKeys();
  const options = (self: () => Promise<FolderSelf | null>, program: string) => ({
    clock,
    program,
    self,
    expectsVault: true,
    wait: (ms: number) => {
      clock.advance(ms);
      return Promise.resolve();
    },
  });
  const app = new FolderRemote(
    files,
    options(() => Promise.resolve(selfOf('app', appKeys, vaultKey)), 'the Mosaic app'),
  );
  const cli = new FolderRemote(
    files,
    options(() => Promise.resolve(selfOf('cli', cliKeys, vaultKey)), 'the Mosaic CLI'),
  );
  await app.createVault(sampleVault());
  return { clock, files, vaultKey, appKeys, cliKeys, app, cli };
}

describe('FolderRemote syncing two programs (UC-56)', () => {
  it('given a new folder remote, when the vault is created and listed, then the folder holds only what FR-RM-04 allows', async () => {
    // Arrange
    const { files, app } = await twoPrograms();

    // Act
    await app.putItem(upload);
    await app.listChanges(null);

    // Assert
    const paths = (await files.list()).map((entry) => entry.path);
    for (const path of paths) {
      expect(path).toMatch(/^(items\/[1-9][0-9]*-[0-9a-f]{32}|keys\/[A-Za-z0-9-]+|vault\/(envelopes|devices))$/u);
    }
    expect(paths).toContain('vault/devices');
  });

  it('given a vault with an item, when its changes are listed, then the feed is complete; listed again unchanged, it is not', async () => {
    // Arrange
    const { app } = await twoPrograms();
    await app.putItem(upload);

    // Act
    const first = await app.listChanges(null);
    const again = await app.listChanges(first.cursor);

    // Assert
    expect(first.complete).toBe(true);
    expect(first.changes.map((change) => change.itemId)).toEqual([upload.itemId]);
    expect(again).toEqual({ changes: [], cursor: first.cursor });
  });

  it('given a folder whose vault is gone (an empty mount point), when a device that synced with it lists, then it is unreachable, never empty', async () => {
    // Arrange
    const { files, app } = await twoPrograms();
    await app.putItem(upload);
    for (const entry of await files.list()) {
      await files.delete(entry.path);
    }

    // Act
    const act = app.listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(FolderUnreachableError);
    await expect(act).rejects.toMatchObject({ reason: 'no-vault' });
  });

  it('given a folder unmounted while its items were read, when listed, then the feed is not complete, so nothing is read as deleted', async () => {
    // Arrange
    const files = new (class extends MemoryVaultStore {
      unmountOnList = false;
      override async list(folder?: string) {
        const entries = await super.list(folder);
        if (this.unmountOnList && folder === 'items') {
          await this.delete('vault/envelopes');
        }
        return entries;
      }
    })();
    const { app } = await twoPrograms(files);
    await app.putItem(upload);
    files.unmountOnList = true;

    // Act
    const feed = await app.listChanges(null);

    // Assert
    expect(feed.complete).toBeUndefined();
  });

  it('given a listing interrupted by a failing read, when listed, then it fails as unreachable and answers no feed', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const { app } = await twoPrograms(files);
    const revision = await app.putItem(upload);
    files.makeUnreadable(`items/${revision}`);
    const other = new FolderRemote(files, { expectsVault: true });

    // Act
    const act = other.listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(FolderUnreachableError);
  });

  it.each([['missing' as const], ['unreadable' as const], ['no-permission' as const]])(
    'given a remote folder %s, when synced, then it fails as unreachable with that reason (AF-03)',
    async (state) => {
      // Arrange
      const files = new MemoryVaultStore();
      const { app } = await twoPrograms(files);
      files.setFolderState(state);

      // Act
      const act = app.putItem(upload);

      // Assert
      await expect(act).rejects.toMatchObject({ reason: state });
    },
  );

  it('given a file replaced by another program while the listing read it, when listed, then the item is still there', async () => {
    // Arrange
    const files = new (class extends MemoryVaultStore {
      replaceOnce: (() => Promise<void>) | null = null;
      override async *chunks(path: string): AsyncIterable<Uint8Array> {
        const replace = this.replaceOnce;
        if (replace !== null) {
          this.replaceOnce = null;
          await replace();
        }
        yield* super.chunks(path);
      }
    })();
    const { app, cli } = await twoPrograms(files);
    const first = await app.putItem(upload);
    const fresh = new FolderRemote(files, { expectsVault: true });
    let second = '';
    files.replaceOnce = async () => {
      second = await cli.putItem({ ...upload, baseRevision: first, deviceId: 'cli' });
    };

    // Act
    const feed = await fresh.listChanges(null);

    // Assert
    expect(feed.changes).toEqual([{ itemId: upload.itemId, revision: second }]);
    expect(feed.complete).toBe(true);
  });

  it('given two programs uploading on the same base at once, when both finish, then one is stored and the other refused as a conflict (AF-01)', async () => {
    // Arrange
    const files = new NodeVaultStore(await temporaryFolder());
    const { app, cli } = await twoPrograms(files);
    const base = await app.putItem(upload);

    // Act
    const results = await Promise.allSettled([
      app.putItem({ ...upload, baseRevision: base, content: new Uint8Array([1]) }),
      cli.putItem({ ...upload, baseRevision: base, deviceId: 'cli', content: new Uint8Array([2]) }),
    ]);

    // Assert
    const stored = results.filter((result) => result.status === 'fulfilled');
    const refused = results.filter((result) => result.status === 'rejected');
    expect(stored).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused.map((result) => result.reason as unknown)).toEqual([expect.any(RemoteConflictError)]);
    expect((await files.list('items')).length).toBe(1);
    expect(await files.stat(LOCK_FILE)).toBeNull();
  });

  it('given many uploads from two programs on a real folder, when each retries on a conflict, then none is lost', async () => {
    // Arrange
    const files = new NodeVaultStore(await temporaryFolder());
    const { app, cli } = await twoPrograms(files);
    let count = 0;
    const counter = { ...upload, itemId: '6c0d9f2e-1111-4a3e-9a51-6f3c2b1d7e90' };
    const bump = async (remote: FolderRemote) => {
      for (;;) {
        const current = await remote.getItem(counter.itemId);
        try {
          await remote.putItem({ ...counter, baseRevision: current?.revision ?? null });
          count += 1;
          return;
        } catch (error) {
          if (!(error instanceof RemoteConflictError)) {
            throw error;
          }
        }
      }
    };

    // Act
    await Promise.all([...Array.from({ length: 5 }, () => bump(app)), ...Array.from({ length: 5 }, () => bump(cli))]);

    // Assert: every bump was based on the one before it.
    expect(count).toBe(10);
    expect((await files.list('items')).filter((entry) => entry.path !== 'items').length).toBe(1);
  });

  it('given the lock held by the CLI, when the app uploads, then it waits; held a whole minute, the upload gives up naming the CLI', async () => {
    // Arrange
    const { app, files, clock } = await twoPrograms();
    const held = () =>
      new TextEncoder().encode(
        JSON.stringify({
          format: 1,
          holder: 'cli',
          program: 'the Mosaic CLI',
          nonce: 'n',
          takenAt: clock.now().getTime(),
        }),
      );
    files.writeOutside(LOCK_FILE, held(), clock.now());
    const busy = new FolderRemote(files, {
      clock,
      wait: (ms) => {
        clock.advance(ms);
        files.writeOutside(LOCK_FILE, held(), clock.now());
        return Promise.resolve();
      },
    });

    // Act
    const act = busy.putItem(upload);

    // Assert
    await expect(act).rejects.toThrow(FolderLockedError);
    await expect(act).rejects.toThrow('locked by the Mosaic CLI');
    expect(await app.getItem(upload.itemId)).toBeNull();
  });

  it('given an item in the Trash with a revision file left by an interrupted upload, when deleted, then every file of it goes', async () => {
    // Arrange
    const { app, files } = await twoPrograms();
    const first = await app.putItem({ ...upload, trashedAt: START });
    await files.write(
      'items/2-00000000000000000000000000000002',
      encodeItemFile({ ...upload, baseRevision: first, trashedAt: START }),
    );

    // Act
    const deleted = await app.deleteItem(upload.itemId);

    // Assert
    expect(deleted).toBe(true);
    expect(await files.list('items')).toEqual([]);
    expect(await app.getItem(upload.itemId)).toBeNull();
  });

  it('given an upload over a revision left by an interrupted one, when stored, then the item has one file again', async () => {
    // Arrange
    const { app, files } = await twoPrograms();
    const first = await app.putItem(upload);
    await files.write('items/2-00000000000000000000000000000002', encodeItemFile({ ...upload, baseRevision: first }));

    // Act
    const third = await app.putItem({ ...upload, baseRevision: '2-00000000000000000000000000000002' });

    // Assert
    expect((await files.list('items')).map((entry) => entry.path)).toEqual([`items/${third}`]);
  });
});

describe('FolderRemote device list (UC-56 step 5, UC-14)', () => {
  it('given a vault made by the app, when its devices are listed, then the app is its first device, marked current', async () => {
    // Arrange
    const { app } = await twoPrograms();

    // Act
    const list = await app.listDevices();

    // Assert
    expect(list.devices.map((device) => [device.id, device.kind, device.current])).toEqual([['app', 'Full', true]]);
    expect(list.keysDue).toEqual({ vaultKey: false, contentKeyIds: [], retiringKeyIds: [], claim: null });
  });

  it('given a vault created before its keys were kept (UC-09), when the creating device first syncs, then it lists itself', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const keys = await newDeviceKeys();
    const vaultKey = await randomKey();
    let held: Uint8Array | null = null;
    const remote = new FolderRemote(files, { self: () => Promise.resolve(selfOf('app', keys, held)) });
    await remote.createVault(sampleVault());
    expect(await files.stat('vault/devices')).toBeNull();
    held = vaultKey;

    // Act
    await remote.listChanges(null);

    // Assert
    expect((await remote.listDevices()).devices.map((device) => device.id)).toEqual(['app']);
  });

  it('given the CLI unlocked with the passphrase (UC-10), when it first syncs, then it adds itself to the list, which the app accepts', async () => {
    // Arrange
    const { app, cli } = await twoPrograms();

    // Act
    await cli.listChanges(null);
    const seenByApp = await app.listDevices();

    // Assert
    expect(seenByApp.devices.map((device) => [device.id, device.current])).toEqual([
      ['app', true],
      ['cli', false],
    ]);
  });

  it('given a list written by a program without the vault key, when a full device reads it, then it is refused', async () => {
    // Arrange
    const { app, files, cliKeys } = await twoPrograms();
    const forger = new FolderRemote(files, {
      self: () => Promise.resolve(selfOf('forger', cliKeys, new Uint8Array(32).fill(7))),
    });
    await files.delete('vault/devices');
    await forger.listChanges(null);

    // Act
    const act = app.listDevices();

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'remote-device-list-untrusted' });
  });

  it('given the app removes the CLI, when listed, then the CLI is off the list, the vault key is due and its revisions still verify', async () => {
    // Arrange
    const { app, cli } = await twoPrograms();
    await cli.listChanges(null);
    const written = await cli.putItem({ ...upload, deviceId: 'cli' });

    // Act
    const removed = await app.removeDevice('cli');
    const list = await app.listDevices();
    const again = await app.removeDevice('cli');

    // Assert
    // A full device held the vault key and every key the vault keeps (UC-59).
    expect(removed).toEqual({ deviceId: 'cli', keysDue: { vaultKey: true, contentKeyIds: [SAMPLE_PERSONAL_KEY_ID] } });
    expect(again).toEqual(removed);
    expect(list.devices.map((device) => device.id)).toEqual(['app']);
    expect(list.keysDue).toMatchObject({ vaultKey: true, contentKeyIds: [SAMPLE_PERSONAL_KEY_ID] });
    expect(list.removedSigners).toMatchObject([{ id: 'cli', revisions: [written] }]);
  });

  it('given the CLI removed, when it syncs, then its session is ended and it does not add itself back (BR-49)', async () => {
    // Arrange
    const { app, cli } = await twoPrograms();
    await cli.listChanges(null);
    await app.removeDevice('cli');

    // Act
    const act = cli.listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(SessionEndedError);
    expect((await app.listDevices()).devices.map((device) => device.id)).toEqual(['app']);
  });

  it.each([
    ['itself', 'app', CurrentDeviceRemovalError],
    ['a device the vault never had', 'nobody', DeviceNotFoundError],
  ])('given the app removing %s, when asked, then it is refused', async (_case, id, error) => {
    // Arrange
    const { app } = await twoPrograms();

    // Act
    const act = app.removeDevice(id);

    // Assert
    await expect(act).rejects.toThrow(error);
  });

  it('given an agent device, when it removes a device, then it is refused (AF-04)', async () => {
    // Arrange
    const { files, cliKeys } = await twoPrograms();
    const agent = new FolderRemote(files, { self: () => Promise.resolve(selfOf('agent', cliKeys, null)) });

    // Act
    const act = agent.removeDevice('app');

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
  });
});

describe('FolderRemote moves (UC-55 to and from a folder)', () => {
  it('given a vault in a folder, when the app records its move to a server, then every program finds it and syncing is refused', async () => {
    // Arrange
    const { app, cli } = await twoPrograms();

    // Act
    const move = await app.recordMove({ kind: 'Server', address: 'https://mosaic.example' });
    const again = await app.recordMove({ kind: 'Server', address: 'https://mosaic.example' });

    // Assert
    expect(move).toMatchObject({ kind: 'Server', deviceId: 'app', deviceName: 'Device app', movedAt: START });
    expect(again).toEqual(move);
    expect(await cli.getMove()).toEqual(move);
    await expect(cli.listChanges(null)).rejects.toThrow(VaultMovedError);
    await expect(cli.putItem(upload)).rejects.toThrow(VaultMovedError);
    await expect(app.recordMove({ kind: 'Device', address: null })).rejects.toThrow(VaultMovedElsewhereError);
  });

  it('given a vault moved into a folder with its former devices, when listed, then they are former signers', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const keys = await newDeviceKeys();
    const remote = new FolderRemote(files, {
      self: () => Promise.resolve(selfOf('app', keys, null, { kind: 'Full' })),
    });
    const vaultKey = await randomKey();
    const mover = new FolderRemote(files, { self: () => Promise.resolve(selfOf('app', keys, vaultKey)) });

    // Act
    await mover.createVault({
      ...sampleVault(),
      formerDevices: [{ id: 'phone', kind: 'Full', name: 'Phone', signingPublicKey: keys.signingPublicKey }],
    });
    const list = await mover.listDevices();

    // Assert
    expect(list.removedSigners).toMatchObject([{ id: 'phone', former: true, removedAtRevision: 0 }]);
    expect(remote.kind).toBe('folder');
  });

  it('given a folder, when its storage is asked, then it answers what it holds and no limits', async () => {
    // Arrange
    const { app } = await twoPrograms();
    await app.putItem(upload);

    // Act
    const storage = await app.storage();

    // Assert
    expect(storage.storedBytes).toBeGreaterThan(0);
    expect(storage.quotaBytes).toBeNull();
    expect(storage.itemBytes).toBeNull();
  });
});
