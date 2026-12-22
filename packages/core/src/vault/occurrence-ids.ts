import { loadSodium } from '../crypto/sodium';
import { uuidOf } from './inbox-keys';

// A repeating task's next occurrence (UC-36, FR-TK-15) keeps one open occurrence at a time across devices: two devices
// completing one occurrence before they sync must make one next occurrence, not two (AF-01). So the next occurrence's
// item identifier is derived from the completed one's, as the Inbox's are derived (inbox-keys.ts): both devices make the
// same item, which merges as one record. It is keyed by the content key the completed occurrence is encrypted with, its
// project's (FR-VK-15), which every device that can read and complete it holds, an agent device of the project included
// (which never holds the vault key), and the server never does: it cannot tell which items are occurrences of one task.
//
// libsodium's crypto_kdf (BLAKE2b) under the context `MosOccr1` gives a subkey of the content key for this use alone,
// subkey 1, fixed forever as the items it names are; a keyed BLAKE2b of the completed occurrence's identifier, written
// lowercase, under it gives the 16 bytes of the next one's.
const CONTEXT = 'MosOccr1';
const NEXT_OCCURRENCE = 1;

/** The item identifier of the occurrence that follows `completedId`, derived under the content key `contentKey`. */
export async function nextOccurrenceId(contentKey: Uint8Array, completedId: string): Promise<string> {
  const sodium = await loadSodium();
  const subkey = sodium.crypto_kdf_derive_from_key(32, NEXT_OCCURRENCE, CONTEXT, contentKey);
  try {
    // Copied into this realm's Uint8Array, which libsodium checks the message against.
    const message = Uint8Array.from(new TextEncoder().encode(completedId.toLowerCase()));
    return uuidOf(sodium.crypto_generichash(16, message, subkey));
  } finally {
    sodium.memzero(subkey);
  }
}
