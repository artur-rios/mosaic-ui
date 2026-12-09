import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { NodeVaultStore } from '../../node/node-vault-store';
import { MemoryVaultStore } from '../../testing/memory-vault-store';
import { describeRemoteContract } from '../../testing/remote-contract';
import { NotAvailableYetError } from '../../errors';
import { RemoteBadResponseError, RemoteUnavailableError } from '../errors';
import type { ItemUpload } from '../remote';
import { encodeItemFile } from './folder-files';
import { FolderRemote } from './folder-remote';
import { sampleEnvelopes } from '../../testing/sample-vault';

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

describeRemoteContract('FolderRemote over memory', () => Promise.resolve(new FolderRemote(new MemoryVaultStore())));

describeRemoteContract('FolderRemote over a temporary folder', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-folder-remote-'));
  folders.push(folder);
  return new FolderRemote(new NodeVaultStore(folder));
});

const upload: ItemUpload = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  baseRevision: null,
  contentKeyId: '5d2a9e1c-7b44-4c1a-8f3e-2a6b9c0d1e2f',
  deviceId: 'device-1',
  trashedAt: null,
  signature: new Uint8Array([1]),
  content: new Uint8Array([10, 20, 30]),
};

describe('FolderRemote', () => {
  it('given a folder remote, when asked, then is of the folder kind', () => {
    // Act
    const remote = new FolderRemote(new MemoryVaultStore());

    // Assert
    expect(remote.kind).toBe('folder');
  });

  it.each([
    ['listed', (remote: FolderRemote) => remote.listDevices()],
    ['removed', (remote: FolderRemote) => remote.removeDevice()],
  ])(
    'given a folder vault, when its devices are %s, then it is not available until its signed device list (UC-56)',
    async (_case, act) => {
      // Arrange
      const remote = new FolderRemote(new MemoryVaultStore());

      // Act
      const attempt = act(remote);

      // Assert
      await expect(attempt).rejects.toBeInstanceOf(NotAvailableYetError);
      await expect(attempt).rejects.toThrow(
        "Managing a folder vault's devices is not available yet: it comes with UC-56.",
      );
    },
  );

  it('given uploads, when stored, then each revision is a file under a random name, the older one removed', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);

    // Act
    const first = await remote.putItem(upload);
    const second = await remote.putItem({ ...upload, baseRevision: first });

    // Assert
    const paths = (await files.list()).map((entry) => entry.path);
    expect(paths).toEqual([`items/${second}`]);
    expect(second).toMatch(/^[0-9a-f]{32}$/u);
    expect(paths.join()).not.toContain(upload.itemId);
  });

  it('given a revision left behind by an interrupted upload, when read, then answers the newer one', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    const first = await remote.putItem(upload);
    const second = '00000000000000000000000000000002';
    await files.write(
      `items/${second}`,
      encodeItemFile({ ...upload, baseRevision: first, content: new Uint8Array([9]) }),
    );

    // Act
    const current = await remote.getItem(upload.itemId);
    const feed = await remote.listChanges(null);

    // Assert
    expect(current?.revision).toBe(second);
    expect(feed.changes).toEqual([{ itemId: upload.itemId, revision: second }]);
  });

  it('given two unrelated files for one item, when read, then answers the later one', async () => {
    // Arrange
    let now = new Date('2027-01-14T09:00:00Z');
    const files = new MemoryVaultStore({ now: () => now });
    const remote = new FolderRemote(files);
    await files.write(
      'items/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      encodeItemFile({ ...upload, content: new Uint8Array([1]) }),
    );
    now = new Date('2027-01-14T10:00:00Z');
    await files.write(
      'items/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      encodeItemFile({ ...upload, content: new Uint8Array([2]) }),
    );

    // Act
    const current = await remote.getItem(upload.itemId);

    // Assert
    expect(current?.revision).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  });

  it('given a broken item file, when the items are read, then fails as a bad response', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    await files.write('items/cccccccccccccccccccccccccccccccc', new Uint8Array([1, 2]));

    // Act
    const act = remote.listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(RemoteBadResponseError);
  });

  it('given a content key identifier that could name another file, when stored, then refuses it', async () => {
    // Arrange
    const remote = new FolderRemote(new MemoryVaultStore());

    // Act
    const act = remote.putContentKey({ keyId: '../envelopes', kind: 'Project', wrappedKey: new Uint8Array([1]) });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'invalid-identifier' });
  });

  it('given a folder that cannot be reached, when used, then fails as unavailable', async () => {
    // Arrange
    const folder = await mkdtemp(join(tmpdir(), 'mosaic-folder-remote-'));
    folders.push(folder);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(folder, 'not-a-folder'), 'x');
    const remote = new FolderRemote(new NodeVaultStore(join(folder, 'not-a-folder')));

    // Act
    const act = remote.putEnvelopes(sampleEnvelopes());

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });
});

describe('FolderRemote purging the Trash (UC-53 AF-03, FR-TR-07)', () => {
  const DAY = 86_400_000;
  const NOW = new Date('2027-02-14T09:00:00.000Z');
  const ago = (days: number, milliseconds = 0) => new Date(NOW.getTime() - days * DAY - milliseconds);
  const id = (n: number) => `0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e9${n}`;
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

  async function stored(remote: FolderRemote, n: number, trashedAt: Date | null) {
    return remote.putItem({ ...upload, itemId: id(n), trashedAt });
  }

  it('given items in the Trash for more than 30 days, exactly 30, a few, or out of it, when the first purge of the day runs, then only the expired ones go and the day is recorded', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    await stored(remote, 1, ago(30, 1));
    await stored(remote, 2, ago(30));
    await stored(remote, 3, ago(2));
    await stored(remote, 4, null);
    const restored = await stored(remote, 5, ago(40));
    await remote.putItem({ ...upload, itemId: id(5), baseRevision: restored, trashedAt: null });
    await stored(remote, 6, ago(45));

    // Act
    const purged = await remote.purgeExpiredTrash(NOW);

    // Assert
    expect(purged).toEqual([id(1), id(6)]);
    expect(await remote.getItem(id(1))).toBeNull();
    expect(await remote.getItem(id(6))).toBeNull();
    for (const kept of [2, 3, 4, 5]) {
      expect(await remote.getItem(id(kept))).not.toBeNull();
    }
    expect((await files.list('items')).length).toBe(4);
    expect(text(await files.read('vault/purged'))).toBe('2027-02-14');
  });

  it('given the day recorded by another device, when a purge runs the same day by UTC, then it skips and deletes nothing', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    await stored(remote, 1, ago(31));
    await files.write('vault/purged', new TextEncoder().encode('2027-02-14'));

    // Act: late that evening west of UTC, still the 14th by UTC.
    const purged = await remote.purgeExpiredTrash(new Date('2027-02-14T18:59:00.000-05:00'));

    // Assert
    expect(purged).toBeNull();
    expect(await remote.getItem(id(1))).not.toBeNull();
  });

  it('given the day before recorded, when a purge runs past midnight UTC, then it runs and records the new day', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    await stored(remote, 1, ago(31));
    await files.write('vault/purged', new TextEncoder().encode('2027-02-14'));

    // Act
    const purged = await remote.purgeExpiredTrash(new Date('2027-02-14T19:01:00.000-05:00'));

    // Assert
    expect(purged).toEqual([id(1)]);
    expect(text(await files.read('vault/purged'))).toBe('2027-02-15');
  });

  it('given an expired item with a file left behind by an interrupted upload, when it is purged, then both files go and it does not come back', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    const first = await stored(remote, 1, ago(31));
    await files.write(
      'items/00000000000000000000000000000002',
      encodeItemFile({ ...upload, itemId: id(1), baseRevision: first, trashedAt: ago(31) }),
    );

    // Act
    const purged = await remote.purgeExpiredTrash(NOW);

    // Assert
    expect(purged).toEqual([id(1)]);
    expect(await files.list('items')).toEqual([]);
    expect(await remote.getItem(id(1))).toBeNull();
  });

  it('given a file the folder fails to delete, when a purge runs, then it fails as unavailable and records no day, so the next sync tries again', async () => {
    // Arrange
    let failing = true;
    const files = new (class extends MemoryVaultStore {
      override delete(path: string): Promise<boolean> {
        return failing && path.startsWith('items/') ? Promise.reject(new Error('EACCES')) : super.delete(path);
      }
    })();
    const remote = new FolderRemote(files);
    await stored(remote, 1, ago(31));

    // Act
    const failed = remote.purgeExpiredTrash(NOW);
    await expect(failed).rejects.toThrow(RemoteUnavailableError);
    failing = false;
    const again = await remote.purgeExpiredTrash(NOW);

    // Assert
    expect(again).toEqual([id(1)]);
    expect(text(await files.read('vault/purged'))).toBe('2027-02-14');
  });

  it('given a folder vault, when the expired items are purged, then the day record names no item, path or content', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const remote = new FolderRemote(files);
    await stored(remote, 1, ago(31));

    // Act
    await remote.purgeExpiredTrash(NOW);

    // Assert
    expect((await files.list()).map((entry) => entry.path)).toEqual(['vault/purged']);
    expect(await files.read('vault/purged')).toEqual(new TextEncoder().encode('2027-02-14'));
  });
});
