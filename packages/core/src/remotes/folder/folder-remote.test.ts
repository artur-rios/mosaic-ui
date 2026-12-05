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
