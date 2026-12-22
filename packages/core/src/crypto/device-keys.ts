import { fromBase64, toBase64 } from '../encoding';
import type { SecureStorage } from '../platform/secure-storage';
import { loadSodium } from './sodium';

/** The name the device's private keys are kept under in secure storage. */
export const DEVICE_KEYS_SECRET = 'mosaic.device-keys';

/**
 * The device's own keys (FR-AC-09): an X25519 key pair, to which other devices seal the vault's keys, and an
 * Ed25519 key pair, which signs every change the device makes. The public halves go to the server when the device
 * signs in; the private halves never leave the device's secure storage.
 */
export interface DeviceKeys {
  encryptionPublicKey: Uint8Array;
  encryptionPrivateKey: Uint8Array;
  signingPublicKey: Uint8Array;
  /** libsodium's 64-byte Ed25519 secret key (its seed followed by its public key). */
  signingPrivateKey: Uint8Array;
}

interface StoredKeys {
  encryptionPrivateKey: string;
  signingSeed: string;
}

const KEY_BYTES = 32;

async function derive(encryptionPrivateKey: Uint8Array, signingSeed: Uint8Array): Promise<DeviceKeys> {
  const sodium = await loadSodium();
  const signing = sodium.crypto_sign_seed_keypair(signingSeed);
  return {
    encryptionPublicKey: sodium.crypto_scalarmult_base(encryptionPrivateKey),
    encryptionPrivateKey,
    signingPublicKey: signing.publicKey,
    signingPrivateKey: signing.privateKey,
  };
}

function read(stored: string): StoredKeys | null {
  try {
    const keys = JSON.parse(stored) as Partial<StoredKeys>;
    if (typeof keys.encryptionPrivateKey !== 'string' || typeof keys.signingSeed !== 'string') {
      return null;
    }
    const lengths = [fromBase64(keys.encryptionPrivateKey).length, fromBase64(keys.signingSeed).length];
    return lengths.every((length) => length === KEY_BYTES) ? (keys as StoredKeys) : null;
  } catch {
    return null;
  }
}

/**
 * The device's keys: the ones in secure storage, or new ones, stored before they are returned, when there are
 * none. A registration that fails and is tried again therefore offers the server the same public keys.
 */
export async function loadOrCreateDeviceKeys(storage: SecureStorage): Promise<DeviceKeys> {
  const stored = await storage.get(DEVICE_KEYS_SECRET);
  const existing = stored === null ? null : read(stored);
  if (existing !== null) {
    return derive(fromBase64(existing.encryptionPrivateKey), fromBase64(existing.signingSeed));
  }

  const sodium = await loadSodium();
  const encryptionPrivateKey = sodium.randombytes_buf(KEY_BYTES);
  const signingSeed = sodium.randombytes_buf(KEY_BYTES);
  await storage.set(
    DEVICE_KEYS_SECRET,
    JSON.stringify({ encryptionPrivateKey: toBase64(encryptionPrivateKey), signingSeed: toBase64(signingSeed) }),
  );
  return derive(encryptionPrivateKey, signingSeed);
}
