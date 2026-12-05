import { describe, expect, it } from 'vitest';

import { RemoteUnavailableError } from '../remotes/errors';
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
});
