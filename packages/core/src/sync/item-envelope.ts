import { loadSodium } from '../crypto/sodium';
import { utf8 } from '../encoding';
import { MosaicError } from '../errors';
import { NONCE_BYTES } from '../vault/vault-crypto';

// An item as it leaves the device (FR-SY-03, FR-VK-16): its kind, its name and its body, encrypted together with its
// content key, so the remote sees neither the content nor the name (NFR-07). The format:
//
//   0x01 ‖ nonce (24 bytes) ‖ XChaCha20-Poly1305-IETF(plaintext, additional data, nonce, content key)
//   plaintext       = header length (4 bytes, big-endian) ‖ header (UTF-8 JSON {"kind","name"}) ‖ body
//
// The header adds "overruledDeletion": true to a change that brought the item back out of another device's Trash
// (FR-SY-27), so the devices holding it there tell a change that won over the deletion from a restoring (UC-51);
// a reader that knows nothing of it ignores it, and the format stays 1. It adds "changedAt", in milliseconds since the
// epoch, when the device that made the revision knows when the item's content or name last changed (UC-38: the recent
// notes, the same on every device); it travels unchanged through applying, merging and re-encrypting, and the remote
// never sees it. A revision written before it has none.
//   additional data = UTF-8 of "mosaic:item:<item id>:<content key id>:1", the identifiers in lowercase
//
// The additional data binds the ciphertext to its item and its content key: a remote that moved one item's content
// under another item, or named another key, makes it unreadable rather than wrong.

const FORMAT = 1;
const TAG_BYTES = 16;
const HEADER_LENGTH_BYTES = 4;

/** What an item holds, in the clear, on the device only. */
export interface ItemPlaintext {
  /** Its kind, such as `note`, `record` or `file`, which says how it merges (FR-SY-04). */
  kind: string;
  /** Its name, as the User sees it: encrypted with the content (FR-SY-03). */
  name: string;
  body: Uint8Array;
  /** Whether this change brought the item back out of another device's Trash (FR-SY-27). Absent: it did not. */
  overruledDeletion?: boolean;
  /**
   * When its content or name last changed, on whichever device changed it, in milliseconds since the epoch (UC-38).
   * Absent when unknown: a revision written before change times travelled.
   */
  changedAt?: number;
}

/** Whether `value` is a change time a header may carry: a whole number of milliseconds, not before the epoch. */
function isChangeTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The header's bytes: the kind and the name, whether the change overruled a deletion only when it did, and the change
 * time when it is known.
 */
function headerOf(item: ItemPlaintext): Uint8Array {
  return utf8(
    JSON.stringify({
      kind: item.kind,
      name: item.name,
      ...(item.overruledDeletion === true ? { overruledDeletion: true } : {}),
      ...(isChangeTime(item.changedAt) ? { changedAt: item.changedAt } : {}),
    }),
  );
}

/** An item's content that its content key does not open: tampered with, moved under another item, or not Mosaic's. */
export class ItemUnreadableError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('item-unreadable', "The item's content cannot be read with its content key.", options);
  }
}

/** The additional data that binds an item's ciphertext to the item and its content key. */
export function itemAdditionalData(itemId: string, contentKeyId: string): Uint8Array {
  return utf8(`mosaic:item:${itemId.toLowerCase()}:${contentKeyId.toLowerCase()}:${FORMAT}`);
}

/**
 * The size of `item`'s content once encrypted, without encrypting it: what a remote counts against its item limit and
 * quota (FR-SY-13, FR-SY-14).
 */
export function encryptedItemSize(item: ItemPlaintext): number {
  const header = headerOf(item);
  return 1 + NONCE_BYTES + TAG_BYTES + HEADER_LENGTH_BYTES + header.length + item.body.length;
}

/** Encrypts `item` with its content key `key` (the key `contentKeyId` names) as the item `itemId`. */
export async function encryptItem(
  key: Uint8Array,
  itemId: string,
  contentKeyId: string,
  item: ItemPlaintext,
): Promise<Uint8Array> {
  const sodium = await loadSodium();
  const header = headerOf(item);
  const plaintext = new Uint8Array(HEADER_LENGTH_BYTES + header.length + item.body.length);
  new DataView(plaintext.buffer).setUint32(0, header.length, false);
  plaintext.set(header, HEADER_LENGTH_BYTES);
  plaintext.set(item.body, HEADER_LENGTH_BYTES + header.length);
  const nonce = sodium.randombytes_buf(NONCE_BYTES);
  const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(
    plaintext,
    itemAdditionalData(itemId, contentKeyId),
    null,
    nonce,
    key,
  );
  plaintext.fill(0);
  const content = new Uint8Array(1 + NONCE_BYTES + ciphertext.length);
  content[0] = FORMAT;
  content.set(nonce, 1);
  content.set(ciphertext, 1 + NONCE_BYTES);
  return content;
}

/** Decrypts an item's `content`; ItemUnreadableError when `key` does not open it as the item `itemId`. */
export async function decryptItem(
  key: Uint8Array,
  itemId: string,
  contentKeyId: string,
  content: Uint8Array,
): Promise<ItemPlaintext> {
  if (content.length < 1 + NONCE_BYTES + TAG_BYTES + HEADER_LENGTH_BYTES || content[0] !== FORMAT) {
    throw new ItemUnreadableError();
  }
  const sodium = await loadSodium();
  let plaintext: Uint8Array;
  try {
    plaintext = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(
      null,
      content.subarray(1 + NONCE_BYTES),
      itemAdditionalData(itemId, contentKeyId),
      content.subarray(1, 1 + NONCE_BYTES),
      key,
    );
  } catch (error) {
    throw new ItemUnreadableError({ cause: error });
  }
  try {
    const length = new DataView(plaintext.buffer, plaintext.byteOffset).getUint32(0, false);
    const header = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        plaintext.subarray(HEADER_LENGTH_BYTES, HEADER_LENGTH_BYTES + length),
      ),
    ) as { kind?: unknown; name?: unknown; overruledDeletion?: unknown; changedAt?: unknown };
    if (
      typeof header.kind !== 'string' ||
      typeof header.name !== 'string' ||
      HEADER_LENGTH_BYTES + length > plaintext.length
    ) {
      throw new TypeError("The item's header is not Mosaic's.");
    }
    const body = plaintext.slice(HEADER_LENGTH_BYTES + length);
    return {
      kind: header.kind,
      name: header.name,
      body,
      ...(header.overruledDeletion === true ? { overruledDeletion: true } : {}),
      ...(isChangeTime(header.changedAt) ? { changedAt: header.changedAt } : {}),
    };
  } catch (error) {
    throw new ItemUnreadableError({ cause: error });
  }
}
