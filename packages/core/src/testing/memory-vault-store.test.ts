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
});
