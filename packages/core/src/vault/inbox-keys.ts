import { loadSodium } from '../crypto/sodium';
import type { NewContentKey } from './content-keys';
import { wrapContentKey } from './vault-crypto';

// The Inbox (FR-PJ-03) is the one project every device of a vault may make on its own: at the vault's creation, and on
// unlocking a vault made before it existed. Two devices doing so at once, online or not, must end with one Inbox, so
// every device derives the same identifiers for its items and the same content key from the vault key, which only the
// vault's full devices hold: their items are then one item each, merged as records, and their key one key.
//
// libsodium's crypto_kdf (BLAKE2b) under the context `MosInbx1`: the subkey identifiers below are fixed forever, as
// the items they name are. The vault key never changes for the vault's life (a new passphrase rewraps it), and no
// subkey tells anything of it, or of another subkey.
const CONTEXT = 'MosInbx1';
const CONTENT_KEY = 1;
const KEY_ID = 2;
const PROJECT_ID = 3;
const COLUMN_IDS = [4, 5, 6] as const;
const VIEW_ID = 7;

/** The identifiers of the Inbox's items and of its content key. */
export interface InboxIdentity {
  projectId: string;
  /** Its columns *To do*, *Doing* and *Done* (FR-PJ-04), first to last. */
  columnIds: readonly [string, string, string];
  /** Its *Board* view (FR-VW-02). */
  viewId: string;
  keyId: string;
}

/** 16 derived bytes as a UUID of version 8, RFC 9562's for UUIDs made in a way of one's own. */
export function uuidOf(bytes: Uint8Array): string {
  const copy = bytes.slice(0, 16);
  copy[6] = ((copy[6] ?? 0) & 0x0f) | 0x80;
  copy[8] = ((copy[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...copy].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The Inbox's identifiers in the vault of `vaultKey`: the same on every device. */
export async function inboxIdentity(vaultKey: Uint8Array): Promise<InboxIdentity> {
  const sodium = await loadSodium();
  const id = (subkey: number) => uuidOf(sodium.crypto_kdf_derive_from_key(16, subkey, CONTEXT, vaultKey));
  return {
    projectId: id(PROJECT_ID),
    columnIds: [id(COLUMN_IDS[0]), id(COLUMN_IDS[1]), id(COLUMN_IDS[2])],
    viewId: id(VIEW_ID),
    keyId: id(KEY_ID),
  };
}

/**
 * The Inbox's content key (FR-VK-15), derived from `vaultKey`, under its derived identifier, and wrapped by the vault
 * key for the remote as any project's key is. Each wrapping is new: two devices store the same key under two wrappings,
 * which the remote tells apart, so a device finding its Inbox key taken opens the remote's to see it is the same.
 */
export async function inboxContentKey(vaultKey: Uint8Array): Promise<NewContentKey> {
  const sodium = await loadSodium();
  const { keyId } = await inboxIdentity(vaultKey);
  const key = sodium.crypto_kdf_derive_from_key(32, CONTENT_KEY, CONTEXT, vaultKey);
  return {
    keyId,
    key,
    wrapped: { keyId, kind: 'Project', wrappedKey: await wrapContentKey(vaultKey, keyId, 'Project', key) },
  };
}
