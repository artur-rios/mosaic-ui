import { loadSodium } from '../crypto/sodium';
import { utf8 } from '../encoding';

// Every revision a device uploads is signed with its Ed25519 key (FR-SY-20), and every device checks the signature
// before it applies one (FR-SY-21). The signature covers the UTF-8 of these lines, joined by "\n":
//
//   mosaic:revision:1
//   <item id>
//   <base revision, or "-" for an item's first>
//   <content key id>
//   <when it was put in the Trash, in milliseconds since 1970, or "-">
//   <the encrypted content's BLAKE2b-256, in lowercase hexadecimal>
//
// The server's revision number is not covered: the server assigns it after the device signed.

const SIGNATURE_BYTES = 64;
const PUBLIC_KEY_BYTES = 32;

/** What a revision's signature covers. */
export interface SignedRevision {
  itemId: string;
  baseRevision: string | null;
  contentKeyId: string;
  trashedAt: Date | null;
  /** The encrypted content. */
  content: Uint8Array;
}

/** The bytes a revision's signature covers. */
export async function revisionSigningInput(revision: SignedRevision): Promise<Uint8Array> {
  const sodium = await loadSodium();
  return utf8(
    [
      'mosaic:revision:1',
      revision.itemId,
      revision.baseRevision ?? '-',
      revision.contentKeyId,
      revision.trashedAt === null ? '-' : String(revision.trashedAt.getTime()),
      sodium.to_hex(sodium.crypto_generichash(32, revision.content, null)),
    ].join('\n'),
  );
}

/** Signs `revision` with the device's 64-byte Ed25519 secret key. */
export async function signRevision(signingPrivateKey: Uint8Array, revision: SignedRevision): Promise<Uint8Array> {
  const sodium = await loadSodium();
  return sodium.crypto_sign_detached(await revisionSigningInput(revision), signingPrivateKey);
}

/** Whether `signature` is the device with `signingPublicKey`'s over `revision`; false for a malformed one. */
export async function verifyRevision(
  signingPublicKey: Uint8Array,
  revision: SignedRevision,
  signature: Uint8Array,
): Promise<boolean> {
  if (signature.length !== SIGNATURE_BYTES || signingPublicKey.length !== PUBLIC_KEY_BYTES) {
    return false;
  }
  const sodium = await loadSodium();
  try {
    return sodium.crypto_sign_verify_detached(signature, await revisionSigningInput(revision), signingPublicKey);
  } catch {
    return false;
  }
}
