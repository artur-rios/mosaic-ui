import { loadSodium } from '../crypto/sodium';

// A device's fingerprint (UC-11 steps 4–5): what the new device and the device approving it both show, so the User
// approves only when they match, and a server that swapped the new device's public keys for its own is caught. It is
// BLAKE2b (libsodium's crypto_generichash, unkeyed, 16-byte output) of the UTF-8 `mosaic:device-fingerprint:1`, then
// the device's 32-byte X25519 public key, then its 32-byte Ed25519 public key; the first 10 bytes (80 bits) are written
// big-endian as 16 Crockford base32 characters, in four groups of four separated by spaces.

export const DEVICE_FINGERPRINT_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const DOMAIN = new TextEncoder().encode('mosaic:device-fingerprint:1');
const HASH_BYTES = 16;
const FINGERPRINT_BYTES = 10;
const PUBLIC_KEY_BYTES = 32;

/** The fingerprint of the device whose public keys are `encryptionPublicKey` (X25519) and `signingPublicKey` (Ed25519). */
export async function deviceFingerprint(
  encryptionPublicKey: Uint8Array,
  signingPublicKey: Uint8Array,
): Promise<string> {
  if (encryptionPublicKey.length !== PUBLIC_KEY_BYTES || signingPublicKey.length !== PUBLIC_KEY_BYTES) {
    throw new TypeError('A device fingerprint is made of two 32-byte public keys.');
  }
  const sodium = await loadSodium();
  const message = new Uint8Array(DOMAIN.length + PUBLIC_KEY_BYTES * 2);
  message.set(DOMAIN, 0);
  message.set(encryptionPublicKey, DOMAIN.length);
  message.set(signingPublicKey, DOMAIN.length + PUBLIC_KEY_BYTES);
  const hash = sodium.crypto_generichash(HASH_BYTES, message, null).subarray(0, FINGERPRINT_BYTES);
  let characters = '';
  let bits = 0;
  let value = 0;
  for (const byte of hash) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      characters += DEVICE_FINGERPRINT_ALPHABET.charAt((value >> bits) & 31);
    }
    value &= (1 << bits) - 1;
  }
  return characters.replace(/(.{4})(?=.)/gu, '$1 ');
}
