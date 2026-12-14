import { describe, expect, it } from 'vitest';

import { toBase64 } from '../encoding';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { latestKeyOf, VAULT_KEYS_SECRET, VaultKeyStore, type VaultKeys } from './vault-keys';

const PERSONAL = 'a1111111-0000-4000-8000-000000000000';
const PROJECT_KEY = 'b2222222-0000-4000-8000-000000000000';

function keys(): VaultKeys {
  return {
    vaultKey: new Uint8Array(32).fill(1),
    personalKeyId: PERSONAL,
    contentKeys: new Map([
      [PERSONAL, new Uint8Array(32).fill(2)],
      [PROJECT_KEY, new Uint8Array(32).fill(3)],
    ]),
    projectKeys: new Map([['project-1', PROJECT_KEY]]),
  };
}

describe('VaultKeyStore', () => {
  it('given no keys, when loaded, then answers null', async () => {
    // Act
    const loaded = await new VaultKeyStore(new MemorySecureStorage()).load();

    // Assert
    expect(loaded).toBeNull();
  });

  it('given keys saved, when loaded, then answers the same keys from one secret', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new VaultKeyStore(storage);

    // Act
    await store.save(keys());
    const loaded = await store.load();

    // Assert
    expect(loaded).toEqual(keys());
    expect(await storage.get(VAULT_KEYS_SECRET)).not.toBeNull();
  });

  it('given keys replaced (UC-59), when saved and loaded, then the vault key version and the successors stay', async () => {
    // Arrange
    const store = new VaultKeyStore(new MemorySecureStorage());
    const replaced = {
      ...keys(),
      vaultKeyVersion: 3,
      successors: new Map([[PROJECT_KEY, 'c3333333-0000-4000-8000-000000000000']]),
    };

    // Act
    await store.save(replaced);
    const loaded = await store.load();

    // Assert
    expect(loaded).toEqual(replaced);
  });

  it('given a chain of successors, when the latest key of the first is asked, then it is the last', () => {
    // Act
    const latest = latestKeyOf(
      'a',
      new Map([
        ['a', 'b'],
        ['b', 'c'],
      ]),
    );

    // Assert
    expect(latest).toBe('c');
    expect(latestKeyOf('x', new Map([['a', 'b']]))).toBe('x');
  });

  it('given keys saved, when cleared, then answers true once and none are left', async () => {
    // Arrange
    const store = new VaultKeyStore(new MemorySecureStorage());
    await store.save(keys());

    // Act
    const cleared = await store.clear();
    const clearedAgain = await store.clear();

    // Assert
    expect(cleared).toBe(true);
    expect(clearedAgain).toBe(false);
    expect(await store.load()).toBeNull();
  });

  const key = toBase64(new Uint8Array(32));
  it.each([
    ['not JSON', 'nope'],
    ['another format', JSON.stringify({ format: 2 })],
    ['no personal key id', JSON.stringify({ format: 1, vaultKey: key, contentKeys: {}, projectKeys: {} })],
    [
      'a personal key it does not hold',
      JSON.stringify({ format: 1, vaultKey: key, personalKeyId: PERSONAL, contentKeys: {}, projectKeys: {} }),
    ],
    [
      'a vault key of the wrong length',
      JSON.stringify({
        format: 1,
        vaultKey: 'AAAA',
        personalKeyId: PERSONAL,
        contentKeys: { [PERSONAL]: key },
        projectKeys: {},
      }),
    ],
    [
      'no vault key',
      JSON.stringify({ format: 1, personalKeyId: PERSONAL, contentKeys: { [PERSONAL]: key }, projectKeys: {} }),
    ],
    ['no content keys', JSON.stringify({ format: 1, vaultKey: key, personalKeyId: PERSONAL, projectKeys: {} })],
    [
      "a project's key it does not hold",
      JSON.stringify({
        format: 1,
        vaultKey: key,
        personalKeyId: PERSONAL,
        contentKeys: { [PERSONAL]: key },
        projectKeys: { project: PROJECT_KEY },
      }),
    ],
  ])('given %s stored, when loaded, then answers null', async (_case, stored) => {
    // Arrange
    const storage = new MemorySecureStorage();
    await storage.set(VAULT_KEYS_SECRET, stored);

    // Act
    const loaded = await new VaultKeyStore(storage).load();

    // Assert
    expect(loaded).toBeNull();
  });
});
