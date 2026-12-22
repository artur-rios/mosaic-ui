import { describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import { fromBase64 } from '../encoding';
import { VaultSecretWrongError, WrappedKeyUnreadableError } from './errors';
import {
  ARGON2ID_LIMIT_BOUNDS,
  DEFAULT_ARGON2ID_LIMITS,
  KEY_BYTES,
  NONCE_BYTES,
  passphraseBytes,
  randomKey,
  SALT_BYTES,
  unwrapContentKey,
  unwrapVaultKey,
  wipe,
  wrapContentKey,
  wrapVaultKey,
  type Argon2idLimits,
} from './vault-crypto';

// libsodium's minimums, so Argon2id takes milliseconds here; the envelope carries its limits, so unwrapping uses them.
const LIGHT: Argon2idLimits = { opsLimit: 1, memLimit: 8192 };
const PASSPHRASE = 'correct horse battery staple';

function sequence(length: number, start: number): Uint8Array {
  return new Uint8Array(length).map((_, index) => start + index);
}

describe('vault key envelopes', () => {
  it("given the defaults, when read, then are libsodium's moderate Argon2id limits", async () => {
    // Arrange
    const sodium = await loadSodium();

    // Assert
    expect(DEFAULT_ARGON2ID_LIMITS).toEqual({
      opsLimit: sodium.crypto_pwhash_OPSLIMIT_MODERATE,
      memLimit: sodium.crypto_pwhash_MEMLIMIT_MODERATE,
    });
  });

  it('given a vault key, when wrapped with a passphrase and unwrapped with it, then is the same key', async () => {
    // Arrange
    const vaultKey = await randomKey();

    // Act
    const envelope = await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);
    const unwrapped = await unwrapVaultKey(envelope, passphraseBytes(PASSPHRASE), 'passphrase');

    // Assert
    expect(unwrapped).toEqual(vaultKey);
    expect(envelope.salt).toHaveLength(SALT_BYTES);
    expect(envelope.wrappedKey).toHaveLength(1 + NONCE_BYTES + KEY_BYTES + 16);
    expect(envelope.wrappedKey[0]).toBe(1);
    expect({ opsLimit: envelope.opsLimit, memLimit: envelope.memLimit }).toEqual(LIGHT);
  });

  it("given a vault key, when wrapped with the recovery key's bytes, then unwraps with them", async () => {
    // Arrange
    const vaultKey = await randomKey();
    const recovery = sequence(20, 7);

    // Act
    const envelope = await wrapVaultKey(vaultKey, recovery, 'recovery', LIGHT);

    // Assert
    expect(await unwrapVaultKey(envelope, recovery, 'recovery')).toEqual(vaultKey);
  });

  it('given an envelope, when unwrapped with a wrong passphrase, then fails as a wrong secret', async () => {
    // Arrange
    const envelope = await wrapVaultKey(await randomKey(), passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);

    // Act
    const act = unwrapVaultKey(envelope, passphraseBytes('Correct horse battery staple'), 'passphrase');

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
  });

  it('given a passphrase envelope, when unwrapped as the recovery envelope, then fails as a wrong secret', async () => {
    // Arrange
    const secret = sequence(20, 1);
    const envelope = await wrapVaultKey(await randomKey(), secret, 'passphrase', LIGHT);

    // Act
    const act = unwrapVaultKey(envelope, secret, 'recovery');

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
  });

  it('given the same vault key wrapped twice, when compared, then salts and wrapped keys differ', async () => {
    // Arrange
    const vaultKey = await randomKey();

    // Act
    const first = await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);
    const second = await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);

    // Assert
    expect(first.salt).not.toEqual(second.salt);
    expect(first.wrappedKey).not.toEqual(second.wrappedKey);
  });

  it('given a fixed envelope, when unwrapped with its passphrase, then answers its known vault key (known answer)', async () => {
    // Arrange: Argon2id (1 operation, 8 KiB) of the passphrase over the salt 00..0f, and XChaCha20-Poly1305 of the key
    // 40..5f under the nonce 80..97 with the additional data `mosaic:vault-key:passphrase:1`, after the format byte.
    const envelope = {
      wrappedKey: fromBase64(
        'AYCBgoOEhYaHiImKi4yNjo+QkZKTlJWWl1/dASdAWBsNvbv50jQ/5OCmc+v6vt7yrkx1+MQWwDQ37FZjr6yNyV8FaCJj4mp8gg==',
      ),
      salt: sequence(16, 0),
      ...LIGHT,
    };

    // Act
    const vaultKey = await unwrapVaultKey(envelope, passphraseBytes(PASSPHRASE), 'passphrase');

    // Assert
    expect(vaultKey).toEqual(sequence(32, 0x40));
  });

  it('given a wrapped envelope, when opened with libsodium directly as documented, then holds the vault key', async () => {
    // Arrange
    const sodium = await loadSodium();
    const vaultKey = await randomKey();
    const envelope = await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);

    // Act
    const derived = sodium.crypto_pwhash(
      32,
      passphraseBytes(PASSPHRASE),
      envelope.salt,
      LIGHT.opsLimit,
      LIGHT.memLimit,
      sodium.crypto_pwhash_ALG_ARGON2ID13,
    );
    const opened = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      envelope.wrappedKey.subarray(25),
      new TextEncoder().encode('mosaic:vault-key:passphrase:1'),
      envelope.wrappedKey.subarray(1, 25),
      derived,
    );

    // Assert
    expect(opened).toEqual(vaultKey);
  });

  it('given a passphrase in two Unicode forms, when encoded, then both are the same bytes (NFC)', () => {
    // Act
    const composed = passphraseBytes('café');
    const decomposed = passphraseBytes('café');

    // Assert
    expect(decomposed).toEqual(composed);
  });

  it.each([
    ['another format', (wrapped: Uint8Array) => wrapped.map((byte, index) => (index === 0 ? 2 : byte))],
    ['a short one', (wrapped: Uint8Array) => wrapped.subarray(0, 40)],
  ])('given %s, when unwrapped, then fails as unreadable', async (_case, change) => {
    // Arrange
    const envelope = await wrapVaultKey(await randomKey(), passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);

    // Act
    const act = unwrapVaultKey(
      { ...envelope, wrappedKey: change(envelope.wrappedKey) },
      passphraseBytes(PASSPHRASE),
      'passphrase',
    );

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
  });

  it.each<[string, Partial<{ salt: Uint8Array; opsLimit: number; memLimit: number }>]>([
    ['a salt of 15 bytes', { salt: new Uint8Array(15) }],
    ['an operations limit past the bounds', { opsLimit: ARGON2ID_LIMIT_BOUNDS.maxOpsLimit + 1 }],
    ['a memory limit past the bounds', { memLimit: ARGON2ID_LIMIT_BOUNDS.maxMemLimit + 1 }],
    ['a memory limit that is not whole', { memLimit: 8192.5 }],
  ])('given an envelope with %s, when unwrapped, then fails as unreadable before deriving', async (_case, change) => {
    // Arrange
    const envelope = await wrapVaultKey(await randomKey(), passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);

    // Act
    const act = unwrapVaultKey({ ...envelope, ...change }, passphraseBytes(PASSPHRASE), 'passphrase');

    // Assert
    await expect(act).rejects.toThrow(WrappedKeyUnreadableError);
  });

  it('given an envelope at the bounds, when unwrapped, then opens', async () => {
    // Arrange
    const vaultKey = await randomKey();
    const limits = { opsLimit: ARGON2ID_LIMIT_BOUNDS.minOpsLimit, memLimit: ARGON2ID_LIMIT_BOUNDS.minMemLimit };
    const envelope = await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', limits);

    // Act
    const opened = await unwrapVaultKey(envelope, passphraseBytes(PASSPHRASE), 'passphrase');

    // Assert
    expect(opened).toEqual(vaultKey);
  });

  it('given an envelope changed by one bit, when unwrapped, then fails as a wrong secret', async () => {
    // Arrange
    const envelope = await wrapVaultKey(await randomKey(), passphraseBytes(PASSPHRASE), 'passphrase', LIGHT);
    const changed = envelope.wrappedKey.slice();
    changed[40] = (changed[40] ?? 0) ^ 1;

    // Act
    const act = unwrapVaultKey({ ...envelope, wrappedKey: changed }, passphraseBytes(PASSPHRASE), 'passphrase');

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
  });
});

describe('content keys wrapped by the vault key', () => {
  const KEY_ID = 'a1111111-0000-4000-8000-000000000000';

  it.each(['Personal', 'Project'] as const)(
    'given a %s content key, when wrapped and unwrapped with the vault key as that kind, then is the same key',
    async (kind) => {
      // Arrange
      const vaultKey = await randomKey();
      const contentKey = await randomKey();

      // Act
      const wrapped = await wrapContentKey(vaultKey, KEY_ID, kind, contentKey);

      // Assert
      expect(await unwrapContentKey(vaultKey, KEY_ID, kind, wrapped)).toEqual(contentKey);
    },
  );

  it.each([
    ['Project', 'Personal'],
    ['Personal', 'Project'],
  ] as const)(
    'given a content key wrapped as %s, when unwrapped as %s, then fails as a wrong secret: a relabelled key never opens',
    async (wrappedAs, readAs) => {
      // Arrange
      const vaultKey = await randomKey();
      const wrapped = await wrapContentKey(vaultKey, KEY_ID, wrappedAs, await randomKey());

      // Act
      const act = unwrapContentKey(vaultKey, KEY_ID, readAs, wrapped);

      // Assert
      await expect(act).rejects.toThrow(VaultSecretWrongError);
    },
  );

  it('given a content key, when unwrapped under another identifier, then fails as a wrong secret', async () => {
    // Arrange
    const vaultKey = await randomKey();
    const wrapped = await wrapContentKey(vaultKey, KEY_ID, 'Personal', await randomKey());

    // Act
    const act = unwrapContentKey(vaultKey, 'b2222222-0000-4000-8000-000000000000', 'Personal', wrapped);

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
  });

  it('given a content key, when unwrapped under its identifier in capitals, then opens: the identifier is lowercased', async () => {
    // Arrange
    const vaultKey = await randomKey();
    const contentKey = await randomKey();
    const wrapped = await wrapContentKey(vaultKey, KEY_ID, 'Project', contentKey);

    // Act
    const opened = await unwrapContentKey(vaultKey, KEY_ID.toUpperCase(), 'Project', wrapped);

    // Assert
    expect(opened).toEqual(contentKey);
  });

  it('given a content key, when unwrapped with another vault key, then fails as a wrong secret', async () => {
    // Arrange
    const wrapped = await wrapContentKey(await randomKey(), KEY_ID, 'Personal', await randomKey());

    // Act
    const act = unwrapContentKey(await randomKey(), KEY_ID, 'Personal', wrapped);

    // Assert
    await expect(act).rejects.toThrow(VaultSecretWrongError);
  });

  it('given a fixed personal content key, when unwrapped, then answers its known key, and fails as a project key (known answer)', async () => {
    // Arrange: XChaCha20-Poly1305 of the key 40..5f under the vault key 00..1f and the nonce 80..97, with the
    // additional data `mosaic:content-key:personal:a1111111-0000-4000-8000-000000000000:1`, after the format byte.
    const wrapped = fromBase64(
      'AYCBgoOEhYaHiImKi4yNjo+QkZKTlJWWlwKvGxqj0QUtVFFpsAPwVp4pwA6C167srrgzMIHrj0IudcStwYE4TzoU++d4Dkjmyg==',
    );

    // Act
    const contentKey = await unwrapContentKey(sequence(32, 0), KEY_ID, 'Personal', wrapped);
    const asProject = unwrapContentKey(sequence(32, 0), KEY_ID, 'Project', wrapped);

    // Assert
    expect(contentKey).toEqual(sequence(32, 0x40));
    await expect(asProject).rejects.toThrow(VaultSecretWrongError);
  });

  it.each([
    ['Personal', 'personal'],
    ['Project', 'project'],
  ] as const)(
    'given a %s content key, when opened with libsodium directly as documented, then holds the key',
    async (kind, name) => {
      // Arrange
      const sodium = await loadSodium();
      const vaultKey = await randomKey();
      const contentKey = await randomKey();
      const wrapped = await wrapContentKey(vaultKey, KEY_ID.toUpperCase(), kind, contentKey);

      // Act
      const opened = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
        null,
        wrapped.subarray(25),
        new TextEncoder().encode(`mosaic:content-key:${name}:${KEY_ID}:1`),
        wrapped.subarray(1, 25),
        vaultKey,
      );

      // Assert
      expect(wrapped[0]).toBe(1);
      expect(opened).toEqual(contentKey);
    },
  );
});

describe('wipe', () => {
  it('given keys and nothing, when wiped, then the keys are zeros', () => {
    // Arrange
    const first = sequence(4, 1);
    const second = sequence(2, 9);

    // Act
    wipe(first, null, undefined, second);

    // Assert
    expect(first).toEqual(new Uint8Array(4));
    expect(second).toEqual(new Uint8Array(2));
  });
});
