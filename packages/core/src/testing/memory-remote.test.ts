import { describe, expect, it } from 'vitest';

import { RemoteItemDeletedError, RemoteUnavailableError } from '../remotes/errors';
import { MemoryRemote } from './memory-remote';
import { describeRemoteContract } from './remote-contract';

describeRemoteContract('MemoryRemote', () => Promise.resolve(new MemoryRemote()));

describe('MemoryRemote', () => {
  it('given a kind, when created, then reports it', () => {
    // Act
    const remote = new MemoryRemote('folder');

    // Assert
    expect(remote.kind).toBe('folder');
  });

  it('given calls, when made, then records each with its arguments in order', async () => {
    // Arrange
    const remote = new MemoryRemote();

    // Act
    await remote.getItem('item-1');
    await remote.listChanges(null);

    // Assert
    expect(remote.calls).toEqual([
      { method: 'getItem', args: ['item-1'] },
      { method: 'listChanges', args: [null] },
    ]);
  });

  it('given a failure queued for a method, when it is called, then fails once with it', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const failure = new RemoteUnavailableError();
    remote.failNext('getEnvelopes', failure);

    // Act
    const first = remote.getEnvelopes();
    const second = remote.getEnvelopes();

    // Assert
    await expect(first).rejects.toBe(failure);
    await expect(second).resolves.toBeNull();
  });

  it('given stored bytes, when the caller changes its buffers, then the remote keeps what it stored', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const content = new Uint8Array([1, 2]);
    await remote.putItem({
      itemId: 'item-1',
      baseRevision: null,
      contentKeyId: 'key-1',
      deviceId: 'device-1',
      trashedAt: null,
      signature: new Uint8Array([9]),
      content,
    });

    // Act
    content[0] = 7;

    // Assert
    expect((await remote.getItem('item-1'))?.content).toEqual(new Uint8Array([1, 2]));
  });

  it('given a device that uploaded, when it is removed, then it leaves the list as a signer bound to the last revision', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const key = new Uint8Array(32).fill(3);
    const base = {
      name: 'Phone',
      platform: 'Android',
      client: 'App',
      kind: 'Full',
      projects: null,
      signedInAt: new Date(),
      lastActiveAt: new Date(),
      encryptionPublicKey: key,
      signingPublicKey: key,
    } as const;
    remote.addDevice({ ...base, id: 'laptop', current: true });
    remote.addDevice({ ...base, id: 'phone', current: false });
    const upload = {
      baseRevision: null,
      contentKeyId: 'key-1',
      deviceId: 'phone',
      trashedAt: null,
      signature: new Uint8Array(64),
      content: new Uint8Array([1]),
    };
    await remote.putItem({ ...upload, itemId: 'item-1' });
    await remote.putItem({ ...upload, itemId: 'item-2' });

    // Act
    await remote.removeDevice('phone');
    await remote.putItem({ ...upload, itemId: 'item-3', deviceId: 'laptop' });

    // Assert
    const list = await remote.listDevices();
    expect(list.devices.map((device) => device.id)).toEqual(['laptop']);
    expect(list.removedSigners).toEqual([{ id: 'phone', kind: 'Full', signingPublicKey: key, removedAtRevision: 2 }]);
  });

  it('given an item deleted permanently, when the feed is read, then it names the deletion at a revision of its own, as the server does', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const upload = {
      itemId: 'item-1',
      baseRevision: null,
      contentKeyId: 'key-1',
      deviceId: 'device-1',
      trashedAt: new Date('2027-01-14T09:00:00Z'),
      signature: new Uint8Array([9]),
      content: new Uint8Array([1]),
    };
    await remote.putItem(upload);

    // Act
    await remote.deleteItem('item-1');

    // Assert
    expect(await remote.listChanges('1')).toEqual({
      changes: [{ itemId: 'item-1', revision: '2', deleted: true }],
      cursor: '2',
    });
    await expect(remote.putItem({ ...upload, baseRevision: '1' })).rejects.toBeInstanceOf(RemoteItemDeletedError);
    await expect(remote.putItem(upload)).rejects.toBeInstanceOf(RemoteItemDeletedError);
  });

  it('given items in the Trash and out of it, when the server purges, then only those trashed before the bound go, each as a tombstone, and no call is recorded', async () => {
    // Arrange
    const remote = new MemoryRemote();
    const bound = new Date('2027-01-14T09:00:00Z');
    const upload = (itemId: string, trashedAt: Date | null) =>
      remote.putItem({
        itemId,
        baseRevision: null,
        contentKeyId: 'key-1',
        deviceId: 'device-1',
        trashedAt,
        signature: new Uint8Array([9]),
        content: new Uint8Array([1]),
      });
    await upload('expired', new Date(bound.getTime() - 1));
    await upload('exactly', bound);
    await upload('live', null);
    const calls = remote.calls.length;

    // Act
    const purged = remote.purgeTrash(bound);

    // Assert
    expect(purged).toEqual(['expired']);
    expect(await remote.getItem('expired')).toBeNull();
    expect(await remote.getItem('exactly')).not.toBeNull();
    expect(await remote.getItem('live')).not.toBeNull();
    expect(await remote.listChanges('3')).toEqual({
      changes: [{ itemId: 'expired', revision: '4', deleted: true }],
      cursor: '4',
    });
    expect(remote.calls.slice(calls).map((call) => call.method)).toEqual([
      'getItem',
      'getItem',
      'getItem',
      'listChanges',
    ]);
  });
});
