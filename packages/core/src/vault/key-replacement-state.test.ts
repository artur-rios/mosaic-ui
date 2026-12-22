import { describe, expect, it } from 'vitest';

import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { sampleEnvelopes } from '../testing/sample-vault';
import { KEY_REPLACEMENT_SECRET, KeyReplacementStore, type KeyReplacementState } from './key-replacement-state';

const STATE: KeyReplacementState = {
  phase: 'storing',
  vault: { fromVersion: 1, vaultKey: new Uint8Array(32).fill(7), envelopes: sampleEnvelopes() },
  successors: [
    {
      replaces: 'c3333333-0000-4000-8000-000000000000',
      keyId: 'd4444444-0000-4000-8000-000000000000',
      kind: 'Personal',
      key: new Uint8Array(32).fill(9),
    },
  ],
};

describe('KeyReplacementStore (UC-59 AF-01)', () => {
  it('given a replacement confirmed, when kept and read again, then it is the same, in secure storage only', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new KeyReplacementStore(storage);

    // Act
    await store.save(STATE);
    const read = await store.load();

    // Assert
    expect(read).toEqual(STATE);
    expect(await storage.get(KEY_REPLACEMENT_SECRET)).not.toBeNull();
  });

  it("given an agent device's keys alone, when kept, then it holds no vault key", async () => {
    // Arrange
    const store = new KeyReplacementStore(new MemorySecureStorage());

    // Act
    await store.save({ ...STATE, phase: 're-encrypting', vault: null });

    // Assert
    expect(await store.load()).toMatchObject({ phase: 're-encrypting', vault: null });
  });

  it('given a replacement done, when cleared, then none is under way', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new KeyReplacementStore(storage);
    await store.save(STATE);

    // Act
    await store.clear();

    // Assert
    expect(await store.load()).toBeNull();
    expect(await storage.get(KEY_REPLACEMENT_SECRET)).toBeNull();
  });

  it.each(['not json', '{"format":2}', '{"format":1,"phase":"storing","vault":null,"successors":[{"keyId":1}]}'])(
    'given a record this build cannot read (%s), when loaded, then none is under way',
    async (stored) => {
      // Arrange
      const storage = new MemorySecureStorage();
      await storage.set(KEY_REPLACEMENT_SECRET, stored);

      // Act
      const read = await new KeyReplacementStore(storage).load();

      // Assert
      expect(read).toBeNull();
    },
  );
});
