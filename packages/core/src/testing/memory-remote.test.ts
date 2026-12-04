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
});
