import { loadSodium } from '../crypto/sodium';
import { SealedKeyUnreadableError } from '../pairing/errors';
import type { ContentKeyKind } from '../remotes/remote';
import { KEY_BYTES, wipe } from './vault-crypto';

// Keys handed from one device to another (FR-VK-18, UC-11 step 5): each sealed with libsodium's sealed box
// (crypto_box_seal: an ephemeral X25519 key pair, XSalsa20-Poly1305) to the receiving device's X25519 public key, so only
// the holder of its private key opens it, and neither the server nor anyone on the way can. Format 1 seals the 32-byte
// key followed by what binds it, in UTF-8: `mosaic:sealed-key:vault-key:1` for the vault key, and
// `mosaic:sealed-key:content-key:<kind>:<key id>:1` for a content key, so a sealed box relabelled as another key, or as
// the vault key, is refused rather than used as one.

export const SEALED_KEY_FORMAT = 1;

/** What a sealed key holds: the vault key, or the content key `keyId` of `kind`. */
export type SealedKeyTarget =
  { kind: 'VaultKey' } | { kind: 'ContentKey'; keyId: string; contentKeyKind: ContentKeyKind };

const encoder = new TextEncoder();

function binding(target: SealedKeyTarget): Uint8Array {
  const text =
    target.kind === 'VaultKey'
      ? `mosaic:sealed-key:vault-key:${String(SEALED_KEY_FORMAT)}`
      : `mosaic:sealed-key:content-key:${target.contentKeyKind.toLowerCase()}:${target.keyId.toLowerCase()}:${String(SEALED_KEY_FORMAT)}`;
  return Uint8Array.from(encoder.encode(text));
}

/** Seals `key`, which `target` names, to the device whose X25519 public key is `recipientPublicKey`. */
export async function sealKey(
  key: Uint8Array,
  target: SealedKeyTarget,
  recipientPublicKey: Uint8Array,
): Promise<Uint8Array> {
  if (key.length !== KEY_BYTES) {
    throw new TypeError('A key has the wrong length.');
  }
  const sodium = await loadSodium();
  const bound = binding(target);
  const message = new Uint8Array(KEY_BYTES + bound.length);
  message.set(key);
  message.set(bound, KEY_BYTES);
  try {
    return sodium.crypto_box_seal(message, Uint8Array.from(recipientPublicKey));
  } finally {
    wipe(message);
  }
}

/**
 * The key `sealed` holds, opened with this device's X25519 key pair; SealedKeyUnreadableError when it does not open, or
 * does not hold the key `target` names.
 */
export async function openSealedKey(
  sealed: Uint8Array,
  target: SealedKeyTarget,
  keys: { publicKey: Uint8Array; privateKey: Uint8Array },
): Promise<Uint8Array> {
  const sodium = await loadSodium();
  let message: Uint8Array;
  try {
    message = sodium.crypto_box_seal_open(
      Uint8Array.from(sealed),
      Uint8Array.from(keys.publicKey),
      Uint8Array.from(keys.privateKey),
    );
  } catch {
    throw new SealedKeyUnreadableError();
  }
  const expected = binding(target);
  const bound = message.subarray(KEY_BYTES);
  const matches =
    message.length === KEY_BYTES + expected.length && bound.every((byte, index) => byte === expected[index]);
  if (!matches) {
    wipe(message);
    throw new SealedKeyUnreadableError();
  }
  const key = message.slice(0, KEY_BYTES);
  wipe(message);
  return key;
}
