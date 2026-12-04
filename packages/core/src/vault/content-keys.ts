import type { ContentKeyKind, WrappedContentKey } from '../remotes/remote';
import { randomKey, wrapContentKey } from './vault-crypto';

/** A random UUID (version 4), from the platform's cryptographic random numbers, in any context. */
export function randomUuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A new content key: its identifier, the key, and the key wrapped by the vault key for the remote. */
export interface NewContentKey {
  keyId: string;
  key: Uint8Array;
  wrapped: WrappedContentKey;
}

/**
 * Makes a content key of `kind` (FR-VK-01, FR-VK-15): 32 random bytes under a new UUID, which every item it encrypts
 * names (FR-VK-16), wrapped by `vaultKey`. The vault's creation makes the personal one and one per project; creating a
 * project (UC-28) makes its own the same way and stores it with Remote.putContentKey.
 */
export async function createContentKey(vaultKey: Uint8Array, kind: ContentKeyKind): Promise<NewContentKey> {
  const keyId = randomUuid();
  const key = await randomKey();
  return { keyId, key, wrapped: { keyId, kind, wrappedKey: await wrapContentKey(vaultKey, keyId, kind, key) } };
}
