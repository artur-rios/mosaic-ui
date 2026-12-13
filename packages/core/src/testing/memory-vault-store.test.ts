import { describe, expect, it } from 'vitest';

import { FakeClock } from './fake-clock';
import { MemoryVaultStore } from './memory-vault-store';
import { describeVaultStoreContract } from './vault-store-contract';

describeVaultStoreContract('MemoryVaultStore', () => Promise.resolve(new MemoryVaultStore()));

describe('MemoryVaultStore', () => {
  it('given a clock, when a file is written, then it is modified at the clock time', async () => {
    // Arrange
    const clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));
    const store = new MemoryVaultStore(clock);

    // Act
    await store.write('note.md', new Uint8Array([1]));

    // Assert
    expect((await store.stat('note.md'))?.modifiedAt.toISOString()).toBe('2027-01-14T09:00:00.000Z');
  });

  it('given a written file, when the caller changes its buffer, then the stored bytes stay the same', async () => {
    // Arrange
    const store = new MemoryVaultStore();
    const bytes = new Uint8Array([1, 2, 3]);
    await store.write('file.bin', bytes);

    // Act
    bytes[0] = 9;
    (await store.read('file.bin'))[1] = 9;

    // Assert
    expect([...(await store.read('file.bin'))]).toEqual([1, 2, 3]);
  });

  it('given a file, when read in pieces of its size, then they join into its bytes (UC-17)', async () => {
    // Arrange
    const store = new MemoryVaultStore(new FakeClock(new Date('2027-01-14T09:00:00Z')), 2);
    await store.write('a.bin', new Uint8Array([1, 2, 3, 4, 5]));

    // Act
    const pieces: number[][] = [];
    for await (const piece of store.chunks('a.bin')) {
      pieces.push([...piece]);
    }

    // Assert
    expect(pieces).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('given a file made unreadable, when read whole or in pieces, then fails with the error until readable again (UC-17 AF-02)', async () => {
    // Arrange
    const store = new MemoryVaultStore();
    await store.write('a.md', new Uint8Array([1]));
    store.makeUnreadable('a.md');

    // Act
    const whole = store.read('a.md');
    const pieces = (async () => {
      for await (const piece of store.chunks('a.md')) {
        expect(piece).toBeUndefined();
      }
    })();
    await expect(whole).rejects.toMatchObject({ code: 'EACCES' });
    await expect(pieces).rejects.toMatchObject({ code: 'EACCES' });
    store.readable('a.md');

    // Assert
    expect([...(await store.read('a.md'))]).toEqual([1]);
  });

  it('given files, folders and a state set, when asked, then it answers its folders and that state (UC-17 AF-03)', async () => {
    // Arrange
    const clock = new FakeClock(new Date('2027-01-14T09:00:00Z'));
    const store = new MemoryVaultStore(clock);
    store.writeOutside('a/b/c.md', new Uint8Array([1]), new Date('2027-01-01T00:00:00Z'));
    await store.makeFolder('empty');
    store.touch('a/b/c.md', new Date('2027-01-02T00:00:00Z'));

    // Act
    const before = await store.folderState();
    store.setFolderState('no-permission');

    // Assert
    expect(await store.folders()).toEqual(['a', 'a/b', 'empty']);
    expect(before).toBe('ready');
    expect(await store.folderState()).toBe('no-permission');
    expect((await store.stat('a/b/c.md'))?.modifiedAt).toEqual(new Date('2027-01-02T00:00:00Z'));
  });
});
