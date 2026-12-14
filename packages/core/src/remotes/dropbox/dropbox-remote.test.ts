import { describe, expect, it } from 'vitest';

import { FakeClock } from '../../testing/fake-clock';
import { FakeDropbox } from '../../testing/fake-dropbox';
import { fakeDropboxClient } from '../../testing/fake-dropbox-client';
import { describeRemoteContract } from '../../testing/remote-contract';
import { sampleEnvelopes } from '../../testing/sample-vault';
import {
  DriveFullError,
  DriveNotConnectedError,
  DriveRateLimitedError,
  DriveSignInExpiredError,
  RemoteConflictError,
  RemoteUnavailableError,
} from '../errors';
import { LOCK_FILE } from '../folder/folder-lock';
import type { ItemUpload } from '../remote';
import { DropboxClient, SecureDropboxTokens } from './dropbox-client';
import { DropboxRemote } from './dropbox-remote';
import { MemorySecureStorage } from '../../testing/memory-secure-storage';

describeRemoteContract('DropboxRemote over the fake Dropbox', async () => {
  const { client } = await fakeDropboxClient(new FakeDropbox());
  return new DropboxRemote(client);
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

/** A vault in a new Dropbox account of the fake, and a device connected to it. */
async function connected(fake = new FakeDropbox(), clock?: FakeClock) {
  const device = await fakeDropboxClient(fake, undefined, { clock });
  const remote = new DropboxRemote(device.client, clock === undefined ? {} : { clock });
  await remote.createVault({ envelopes: sampleEnvelopes(), contentKeys: [] });
  return { fake, remote, ...device };
}

describe('DropboxRemote (UC-57)', () => {
  it('given a Dropbox remote, when asked, then is of the dropbox kind', async () => {
    // Arrange
    const { client } = await fakeDropboxClient(new FakeDropbox());

    // Act
    const remote = new DropboxRemote(client);

    // Assert
    expect(remote.kind).toBe('dropbox');
  });

  it('given uploads, when stored, then the app folder holds layout 1: one revision file under a random name, nothing in clear (step 2)', async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();

    // Act
    const first = await remote.putItem(upload);
    const second = await remote.putItem({ ...upload, baseRevision: first });

    // Assert
    expect(fake.paths(accountId)).toEqual([`/items/${second}`, '/vault/envelopes']);
    expect(second).toMatch(/^2-[0-9a-f]{32}$/u);
    expect(fake.paths(accountId).join()).not.toContain(upload.itemId);
  });

  it('given an upload, when stored, then the lock and the revision are made in add mode and nothing is updated in place (step 3)', async () => {
    // Arrange
    const { fake, remote } = await connected();
    fake.requests.length = 0;

    // Act
    await remote.putItem(upload);

    // Assert
    const uploads = fake.requests.filter((request) => request.path === 'files/upload').map((request) => request.arg);
    expect(uploads).toEqual([
      expect.objectContaining({ path: `/${LOCK_FILE}`, mode: { '.tag': 'add' }, autorename: false }),
      expect.objectContaining({
        path: expect.stringMatching(/^\/items\/1-/u) as string,
        mode: { '.tag': 'add' },
        autorename: false,
      }),
    ]);
  });

  it('given two devices on one base, when both upload, then the second is refused as a conflict naming the first (AF-01)', async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();
    const other = new DropboxRemote((await fakeDropboxClient(fake, accountId)).client);
    const base = await remote.putItem(upload);

    // Act
    const won = await remote.putItem({ ...upload, baseRevision: base, content: new Uint8Array([1]) });
    const lost = other.putItem({ ...upload, baseRevision: base, content: new Uint8Array([2]) });

    // Assert
    await expect(lost).rejects.toThrow(RemoteConflictError);
    await expect(lost).rejects.toMatchObject({ currentRevision: won });
  });

  it("given another device's upload, when this device lists the changes, then the cursor brings it", async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();
    const other = new DropboxRemote((await fakeDropboxClient(fake, accountId)).client);
    await remote.listChanges(null);

    // Act
    const revision = await other.putItem(upload);
    const feed = await remote.listChanges(null);

    // Assert
    expect(feed.changes).toEqual([{ itemId: upload.itemId, revision }]);
    expect(feed.complete).toBe(true);
  });

  it("given another device's permanent deletion, when this device lists again, then the item is gone from a complete feed", async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();
    const other = new DropboxRemote((await fakeDropboxClient(fake, accountId)).client);
    await remote.putItem({ ...upload, trashedAt: new Date('2026-12-01T00:00:00Z') });
    await remote.listChanges(null);

    // Act
    await other.deleteItem(upload.itemId);
    const feed = await remote.listChanges(null);

    // Assert
    expect(feed).toMatchObject({ changes: [], complete: true });
    expect(await remote.getItem(upload.itemId)).toBeNull();
  });

  it('given the account, when its storage is asked, then the quota is what the vault holds and the space left (UC-55 AF-03)', async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();
    await remote.putItem(upload);
    const stored = fake.paths(accountId).reduce((sum, path) => sum + (fake.file(accountId, path)?.length ?? 0), 0);
    fake.setAllocation(accountId, stored + 1000);

    // Act
    const storage = await remote.storage();

    // Assert
    expect(storage).toEqual({ storedBytes: stored, quotaBytes: stored + 1000, itemBytes: null });
  });
});

describe('Dropbox limiting the requests (AF-02, FR-SY-26)', () => {
  it('given Dropbox answers 429, when a device lists, then it fails as delayed until Dropbox asked, and asks nothing before', async () => {
    // Arrange
    const clock = new FakeClock(new Date('2026-12-14T10:00:00.000Z'));
    const { fake, remote } = await connected(new FakeDropbox(), clock);
    fake.limitRequests(1, 30);

    // Act
    const first = remote.listChanges(null);
    await expect(first).rejects.toThrow(DriveRateLimitedError);
    const asked = fake.requests.length;
    clock.advance(29_000);
    const early = remote.listChanges(null);

    // Assert
    await expect(first).rejects.toMatchObject({ retryAt: new Date('2026-12-14T10:00:30.000Z') });
    await expect(early).rejects.toThrow(DriveRateLimitedError);
    expect(fake.requests.length).toBe(asked);
    clock.advance(1_000);
    await expect(remote.listChanges(null)).resolves.toMatchObject({ complete: true });
  });
});

describe('the Dropbox sign-in (AF-03, AF-04)', () => {
  it('given an expired access token, when a device lists, then the SDK refreshes it silently and keeps the new one', async () => {
    // Arrange
    const { fake, remote, tokens } = await connected();
    const before = await tokens.load();
    fake.expireAccessTokens();

    // Act
    const feed = await remote.listChanges(null);

    // Assert
    expect(feed.complete).toBe(true);
    expect((await tokens.load())?.accessToken).not.toBe(before?.accessToken);
    expect((await tokens.load())?.refreshToken).toBe(before?.refreshToken);
  });

  it('given the tokens revoked in Dropbox, when a device lists, then it fails as signed out, asking to connect again', async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();
    fake.revokeTokens(accountId);

    // Act
    const act = remote.listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(DriveSignInExpiredError);
    await expect(act).rejects.toMatchObject({ code: 'drive-signed-out' });
  });

  it('given Dropbox failing while the token is refreshed, when a device lists, then it is unavailable, never signed out', async () => {
    // Arrange
    const { fake, remote } = await connected();
    fake.expireAccessTokens();
    fake.failRequests(1, 503, ['oauth']);

    // Act
    const act = remote.listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
    await expect(act).rejects.not.toThrow(DriveSignInExpiredError);
  });

  it('given no tokens on the device (disconnected), when a device lists, then it fails as not connected', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const storage = new MemorySecureStorage();
    const client = new DropboxClient({
      appKey: fake.appKey,
      tokens: new SecureDropboxTokens(() => Promise.resolve(storage)),
      fetch: fake.fetch,
    });

    // Act
    const act = new DropboxRemote(client).listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(DriveNotConnectedError);
  });
});

describe('Dropbox full or unreachable (AF-05)', () => {
  it('given a full Dropbox account, when a device uploads, then it fails with the drive storage error', async () => {
    // Arrange
    const { fake, remote, accountId } = await connected();
    fake.setAllocation(accountId, 1);

    // Act
    const act = remote.putItem(upload);

    // Assert
    await expect(act).rejects.toThrow(DriveFullError);
    await expect(act).rejects.toMatchObject({ code: 'drive-full' });
  });

  it('given the network down, when a device lists, then it fails as unavailable', async () => {
    // Arrange
    const fake = new FakeDropbox();
    const storage = new MemorySecureStorage();
    const tokens = new SecureDropboxTokens(() => Promise.resolve(storage));
    await tokens.save(fake.issueTokens());
    const client = new DropboxClient({
      appKey: fake.appKey,
      tokens,
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });

    // Act
    const act = new DropboxRemote(client).listChanges(null);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });

  it('given Dropbox answering 500, when a device reads an item, then it fails as unavailable', async () => {
    // Arrange
    const { fake, remote } = await connected();
    fake.failRequests(5, 500);

    // Act
    const act = remote.getItem(upload.itemId);

    // Assert
    await expect(act).rejects.toThrow(RemoteUnavailableError);
  });
});
