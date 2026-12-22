import { describe, expect, it } from 'vitest';

import { createContentKey, randomUuid } from './content-keys';
import { VaultSecretWrongError } from './errors';
import { randomKey, unwrapContentKey } from './vault-crypto';

describe('createContentKey', () => {
  it('given a vault key, when a content key is made, then it has a new UUID and unwraps with the vault key under it', async () => {
    // Arrange
    const vaultKey = await randomKey();

    // Act
    const made = await createContentKey(vaultKey, 'Personal');

    // Assert
    expect(made.keyId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(made.key).toHaveLength(32);
    expect(made.wrapped.keyId).toBe(made.keyId);
    expect(made.wrapped.kind).toBe('Personal');
    expect(made.wrapped.wrappedKey).not.toEqual(made.key);
    expect(await unwrapContentKey(vaultKey, made.keyId, 'Personal', made.wrapped.wrappedKey)).toEqual(made.key);
    await expect(unwrapContentKey(vaultKey, made.keyId, 'Project', made.wrapped.wrappedKey)).rejects.toThrow(
      VaultSecretWrongError,
    );
  });

  it('given two content keys, when made, then differ', async () => {
    // Arrange
    const vaultKey = await randomKey();

    // Act
    const first = await createContentKey(vaultKey, 'Project');
    const second = await createContentKey(vaultKey, 'Project');

    // Assert
    expect(first.keyId).not.toBe(second.keyId);
    expect(first.key).not.toEqual(second.key);
  });
});

describe('randomUuid', () => {
  it('given many, when made, then each is a version 4 UUID and all differ', () => {
    // Act
    const uuids = Array.from({ length: 50 }, () => randomUuid());

    // Assert
    expect(new Set(uuids).size).toBe(50);
    for (const uuid of uuids) {
      expect(uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    }
  });
});
