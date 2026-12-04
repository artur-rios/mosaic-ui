import { describe, expect, it } from 'vitest';

import { DEVICE_FINGERPRINT_ALPHABET, deviceFingerprint } from './fingerprint';

const X25519 = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const ED25519 = Uint8Array.from({ length: 32 }, (_, index) => index + 33);

describe('deviceFingerprint', () => {
  it('given known public keys, when fingerprinted, then answers the vector BLAKE2b-128 of the domain-separated keys gives', async () => {
    // Act
    const fingerprint = await deviceFingerprint(X25519, ED25519);

    // Assert
    expect(fingerprint).toBe('E3J1 BB6A VS7A YMN8');
  });

  it('given zero keys, when fingerprinted, then answers its own vector', async () => {
    // Act
    const fingerprint = await deviceFingerprint(new Uint8Array(32), new Uint8Array(32));

    // Assert
    expect(fingerprint).toBe('2369 5J7G 5G54 4BJY');
  });

  it('given the same keys swapped, when fingerprinted, then answers a different fingerprint', async () => {
    // Act
    const fingerprint = await deviceFingerprint(ED25519, X25519);

    // Assert
    expect(fingerprint).toBe('8B3C KDFK VYDR PQ7Y');
    expect(fingerprint).not.toBe(await deviceFingerprint(X25519, ED25519));
  });

  it('given one byte of either key changed, when fingerprinted, then the fingerprint changes', async () => {
    // Arrange
    const otherX = X25519.slice();
    otherX.set([(X25519.at(31) ?? 0) ^ 1], 31);
    const otherEd = ED25519.slice();
    otherEd.set([(ED25519.at(0) ?? 0) ^ 1], 0);

    // Act
    const fingerprints = new Set([
      await deviceFingerprint(X25519, ED25519),
      await deviceFingerprint(otherX, ED25519),
      await deviceFingerprint(X25519, otherEd),
    ]);

    // Assert
    expect(fingerprints.size).toBe(3);
  });

  it('given any keys, when fingerprinted, then answers four groups of four Crockford base32 characters (80 bits)', async () => {
    // Act
    const fingerprint = await deviceFingerprint(X25519, ED25519);

    // Assert
    expect(DEVICE_FINGERPRINT_ALPHABET).toBe('0123456789ABCDEFGHJKMNPQRSTVWXYZ');
    expect(fingerprint).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}( [0-9A-HJKMNP-TV-Z]{4}){3}$/u);
  });

  it('given a key that is not 32 bytes, when fingerprinted, then it is refused', async () => {
    // Act
    const fingerprinting = deviceFingerprint(new Uint8Array(31), ED25519);

    // Assert
    await expect(fingerprinting).rejects.toThrow(TypeError);
  });
});
