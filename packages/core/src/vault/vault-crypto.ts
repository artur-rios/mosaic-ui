import { loadSodium } from '../crypto/sodium';
import type { ContentKeyKind, VaultEnvelope } from '../remotes/remote';
import { VaultSecretWrongError, WrappedKeyUnreadableError } from './errors';

// The vault's key wrapping (System Requirements Document §3.2, Technology Stack Document §6), with libsodium only:
//
// - Keys: the vault key and each content key are 32 random bytes (randombytes_buf), XChaCha20-Poly1305 keys.
// - Key derivation: Argon2id (crypto_pwhash, ALG_ARGON2ID13) makes a 32-byte key from the passphrase or the recovery
//   key with a fresh 16-byte random salt and the envelope's own limits (NFR-06), libsodium's "moderate" ones by
//   default: 3 operations and 256 MiB. A passphrase is normalized to Unicode NFC and encoded as UTF-8 first, so the same
//   passphrase typed on any platform derives the same key; the recovery key's 20 bytes are used as they are.
// - Wrapping: XChaCha20-Poly1305 IETF (crypto_aead_xchacha20poly1305_ietf_encrypt) with a fresh 24-byte random nonce.
//   A wrapped key is one byte of format (1), the nonce, then the ciphertext and its 16-byte tag: 73 bytes for a
//   32-byte key. The additional data binds each wrapped key to what it is: `mosaic:vault-key:passphrase:1` or
//   `mosaic:vault-key:recovery:1` for an envelope, `mosaic:content-key:<kind>:<key id>:1` for a content key (its kind
//   `personal` or `project`, its identifier in lowercase), so no wrapped key opens as another one, even under the same
//   key. A remote that relabels a project's key as the personal one, to have personal items encrypted with a key that
//   project's agents receive, gets a key that no longer opens.
//
// Every function takes and returns bytes; none logs or keeps what it was given.

export const KEY_BYTES = 32;
export const SALT_BYTES = 16;
export const NONCE_BYTES = 24;
const TAG_BYTES = 16;
const FORMAT = 1;

/** The Argon2id limits a key is derived with, kept in its envelope (NFR-06). */
export interface Argon2idLimits {
  opsLimit: number;
  /** In bytes. */
  memLimit: number;
}

/** libsodium's "moderate" limits (crypto_pwhash_OPSLIMIT_MODERATE, crypto_pwhash_MEMLIMIT_MODERATE). */
export const DEFAULT_ARGON2ID_LIMITS: Argon2idLimits = Object.freeze({ opsLimit: 3, memLimit: 256 * 1024 * 1024 });

/**
 * The limits an envelope may ask a device to derive with (NFR-06): from libsodium's minimums (1 operation, 8 KiB) to
 * well past its "sensitive" ones (4 operations, 1 GiB), so they can be raised later, but never so high that an envelope
 * changed on the remote could hold a device's memory or processor for good.
 */
export const ARGON2ID_LIMIT_BOUNDS = Object.freeze({
  minOpsLimit: 1,
  maxOpsLimit: 16,
  minMemLimit: 8 * 1024,
  maxMemLimit: 1024 * 1024 * 1024,
});

function withinBounds({ opsLimit, memLimit }: Argon2idLimits): boolean {
  const bounds = ARGON2ID_LIMIT_BOUNDS;
  return (
    Number.isInteger(opsLimit) &&
    Number.isInteger(memLimit) &&
    opsLimit >= bounds.minOpsLimit &&
    opsLimit <= bounds.maxOpsLimit &&
    memLimit >= bounds.minMemLimit &&
    memLimit <= bounds.maxMemLimit
  );
}

/** Which secret wraps the vault key in an envelope. */
export type EnvelopeKind = 'passphrase' | 'recovery';

const encoder = new TextEncoder();

/**
 * `text` in UTF-8, as this realm's Uint8Array: libsodium refuses another realm's, which a web view's or a test DOM's
 * TextEncoder may answer.
 */
function utf8(text: string): Uint8Array {
  return Uint8Array.from(encoder.encode(text));
}

function envelopeData(kind: EnvelopeKind): Uint8Array {
  return utf8(`mosaic:vault-key:${kind}:${String(FORMAT)}`);
}

function contentKeyData(keyId: string, kind: ContentKeyKind): Uint8Array {
  return utf8(`mosaic:content-key:${kind.toLowerCase()}:${keyId.toLowerCase()}:${String(FORMAT)}`);
}

/** A passphrase as Argon2id reads it: Unicode NFC, then UTF-8. */
export function passphraseBytes(passphrase: string): Uint8Array {
  return utf8(passphrase.normalize('NFC'));
}

/** A new random key: the vault key, or a content key. */
export async function randomKey(): Promise<Uint8Array> {
  return (await loadSodium()).randombytes_buf(KEY_BYTES);
}

/**
 * Overwrites `bytes` with zeros, once a key or a secret is no longer needed. JavaScript may have copied them
 * meanwhile, so this shortens how long they stay in memory rather than promising they are gone.
 */
export function wipe(...bytes: (Uint8Array | null | undefined)[]): void {
  for (const each of bytes) {
    each?.fill(0);
  }
}

async function derive(secret: Uint8Array, salt: Uint8Array, limits: Argon2idLimits): Promise<Uint8Array> {
  const sodium = await loadSodium();
  return sodium.crypto_pwhash(
    KEY_BYTES,
    secret,
    salt,
    limits.opsLimit,
    limits.memLimit,
    sodium.crypto_pwhash_ALG_ARGON2ID13,
  );
}

async function seal(key: Uint8Array, wrapping: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const sodium = await loadSodium();
  const nonce = sodium.randombytes_buf(NONCE_BYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(key, data, null, nonce, wrapping);
  const wrapped = new Uint8Array(1 + NONCE_BYTES + ciphertext.length);
  wrapped[0] = FORMAT;
  wrapped.set(nonce, 1);
  wrapped.set(ciphertext, 1 + NONCE_BYTES);
  return wrapped;
}

/** The key `wrapped` holds; null when `wrapping` does not open it. */
async function open(wrapped: Uint8Array, wrapping: Uint8Array, data: Uint8Array): Promise<Uint8Array | null> {
  if (wrapped.length !== 1 + NONCE_BYTES + KEY_BYTES + TAG_BYTES || wrapped[0] !== FORMAT) {
    throw new WrappedKeyUnreadableError();
  }
  const sodium = await loadSodium();
  try {
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      wrapped.subarray(1 + NONCE_BYTES),
      data,
      wrapped.subarray(1, 1 + NONCE_BYTES),
      wrapping,
    );
  } catch {
    return null;
  }
}

/**
 * Wraps the vault key in an envelope (FR-VK-02, FR-VK-04): derives a key from `secret` (the passphrase's bytes, or the
 * recovery key's) with a fresh salt and `limits`, and encrypts the vault key with it. Only the envelope may leave the
 * device; the secret and the derived key never do (FR-VK-14).
 */
export async function wrapVaultKey(
  vaultKey: Uint8Array,
  secret: Uint8Array,
  kind: EnvelopeKind,
  limits: Argon2idLimits = DEFAULT_ARGON2ID_LIMITS,
): Promise<VaultEnvelope> {
  const salt = (await loadSodium()).randombytes_buf(SALT_BYTES);
  const derived = await derive(secret, salt, limits);
  try {
    return {
      wrappedKey: await seal(vaultKey, derived, envelopeData(kind)),
      salt,
      opsLimit: limits.opsLimit,
      memLimit: limits.memLimit,
    };
  } finally {
    wipe(derived);
  }
}

/**
 * The vault key in `envelope`, derived with the envelope's own salt and limits (FR-VK-07, NFR-06); VaultSecretWrongError
 * when `secret` does not open it, WrappedKeyUnreadableError when it is not an envelope this build can read: a salt that
 * is not 16 bytes, or limits outside ARGON2ID_LIMIT_BOUNDS, refused before anything is derived.
 */
export async function unwrapVaultKey(
  envelope: VaultEnvelope,
  secret: Uint8Array,
  kind: EnvelopeKind,
): Promise<Uint8Array> {
  if (envelope.salt.length !== SALT_BYTES || !withinBounds(envelope)) {
    throw new WrappedKeyUnreadableError();
  }
  const derived = await derive(secret, envelope.salt, envelope);
  try {
    const vaultKey = await open(envelope.wrappedKey, derived, envelopeData(kind));
    if (vaultKey === null) {
      throw new VaultSecretWrongError();
    }
    return vaultKey;
  } finally {
    wipe(derived);
  }
}

/** Wraps a content key with the vault key, bound to its identifier and its kind (FR-VK-15). */
export function wrapContentKey(
  vaultKey: Uint8Array,
  keyId: string,
  kind: ContentKeyKind,
  contentKey: Uint8Array,
): Promise<Uint8Array> {
  return seal(contentKey, vaultKey, contentKeyData(keyId, kind));
}

/**
 * The content key `wrapped` holds; VaultSecretWrongError when `vaultKey` does not open it or it is not the key named
 * `keyId` of `kind`, WrappedKeyUnreadableError when it is not a wrapped key this build can read.
 */
export async function unwrapContentKey(
  vaultKey: Uint8Array,
  keyId: string,
  kind: ContentKeyKind,
  wrapped: Uint8Array,
): Promise<Uint8Array> {
  const contentKey = await open(wrapped, vaultKey, contentKeyData(keyId, kind));
  if (contentKey === null) {
    throw new VaultSecretWrongError();
  }
  return contentKey;
}
