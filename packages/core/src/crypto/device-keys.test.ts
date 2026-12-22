import { describe, expect, it } from 'vitest';

import { toBase64 } from '../encoding';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { DEVICE_KEYS_SECRET, loadOrCreateDeviceKeys } from './device-keys';
import { loadSodium } from './sodium';

describe('loadOrCreateDeviceKeys', () => {
  it('given no keys, when loaded, then makes an X25519 and an Ed25519 key pair and stores only the private halves', async () => {
    // Arrange
    const storage = new MemorySecureStorage();

    // Act
    const keys = await loadOrCreateDeviceKeys(storage);

    // Assert
    const sodium = await loadSodium();
    expect(keys.encryptionPublicKey).toHaveLength(32);
    expect(keys.signingPublicKey).toHaveLength(32);
    expect(sodium.crypto_scalarmult_base(keys.encryptionPrivateKey)).toEqual(keys.encryptionPublicKey);
    const signature = sodium.crypto_sign_detached(new Uint8Array([1, 2, 3]), keys.signingPrivateKey);
    expect(sodium.crypto_sign_verify_detached(signature, new Uint8Array([1, 2, 3]), keys.signingPublicKey)).toBe(true);
    const stored = await storage.get(DEVICE_KEYS_SECRET);
    expect(stored).not.toBeNull();
    expect(stored).not.toContain(toBase64(keys.encryptionPublicKey));
  });

  it('given keys already stored, when loaded again, then are the same keys', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const first = await loadOrCreateDeviceKeys(storage);

    // Act
    const second = await loadOrCreateDeviceKeys(storage);

    // Assert
    expect(second).toEqual(first);
  });

  it('given two devices, when each makes its keys, then they differ', async () => {
    // Act
    const first = await loadOrCreateDeviceKeys(new MemorySecureStorage());
    const second = await loadOrCreateDeviceKeys(new MemorySecureStorage());

    // Assert
    expect(second.encryptionPublicKey).not.toEqual(first.encryptionPublicKey);
    expect(second.signingPublicKey).not.toEqual(first.signingPublicKey);
  });

  it.each([
    ['not JSON', 'not json'],
    [
      'a key of the wrong length',
      JSON.stringify({ encryptionPrivateKey: toBase64(new Uint8Array(16)), signingSeed: toBase64(new Uint8Array(32)) }),
    ],
    ['a missing key', JSON.stringify({ encryptionPrivateKey: toBase64(new Uint8Array(32)) })],
    ['a key that is not base64', JSON.stringify({ encryptionPrivateKey: '!!', signingSeed: '!!' })],
  ])('given %s stored, when loaded, then makes new keys and replaces it', async (_case, stored) => {
    // Arrange
    const storage = new MemorySecureStorage();
    await storage.set(DEVICE_KEYS_SECRET, stored);

    // Act
    const keys = await loadOrCreateDeviceKeys(storage);

    // Assert
    expect(keys.encryptionPublicKey).toHaveLength(32);
    expect(await storage.get(DEVICE_KEYS_SECRET)).not.toBe(stored);
  });
});
