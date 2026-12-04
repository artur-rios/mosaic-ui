import { fromBase64, toBase64 } from '../encoding';
import type { SecureStorage } from '../platform/secure-storage';
import { KEY_BYTES } from './vault-crypto';

/** The name the vault key and the content keys are kept under in secure storage (FR-VK-08). */
export const VAULT_KEYS_SECRET = 'mosaic.vault-keys';

/**
 * The vault's keys as an unlocked full device holds them (UC-09 step 5, UC-10 step 4): the vault key, and every content
 * key by its identifier, with which one is the personal key and which project each other one belongs to. Secret: in
 * secure storage only (System Requirements Document §4.15), never in SQLite or a log.
 */
export interface VaultKeys {
  vaultKey: Uint8Array;
  /** The identifier of the key that encrypts every item outside a project (FR-VK-15). */
  personalKeyId: string;
  /** Every content key, by its identifier. */
  contentKeys: ReadonlyMap<string, Uint8Array>;
  /** Each project's content key identifier, by the project's identifier. */
  projectKeys: ReadonlyMap<string, string>;
}

interface StoredKeys {
  format: 1;
  vaultKey: string;
  personalKeyId: string;
  contentKeys: Record<string, string>;
  projectKeys: Record<string, string>;
}

function key(text: unknown): Uint8Array {
  if (typeof text !== 'string') {
    throw new TypeError('A key is missing.');
  }
  const bytes = fromBase64(text);
  if (bytes.length !== KEY_BYTES) {
    throw new TypeError('A key has the wrong length.');
  }
  return bytes;
}

function entries(value: unknown): [string, unknown][] {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('A list of keys is missing.');
  }
  return Object.entries(value);
}

function read(stored: string): VaultKeys | null {
  try {
    const keys = JSON.parse(stored) as Partial<StoredKeys>;
    if (keys.format !== 1 || typeof keys.personalKeyId !== 'string') {
      return null;
    }
    const contentKeys = new Map(entries(keys.contentKeys).map(([id, value]) => [id, key(value)]));
    const projectKeys = new Map(
      entries(keys.projectKeys).map(([projectId, keyId]) => {
        if (typeof keyId !== 'string' || !contentKeys.has(keyId)) {
          throw new TypeError("A project's key is missing.");
        }
        return [projectId, keyId];
      }),
    );
    if (!contentKeys.has(keys.personalKeyId)) {
      return null;
    }
    return { vaultKey: key(keys.vaultKey), personalKeyId: keys.personalKeyId, contentKeys, projectKeys };
  } catch {
    return null;
  }
}

/** The vault's keys in the device's secure storage, as one secret. */
export class VaultKeyStore {
  constructor(private readonly storage: SecureStorage) {}

  /** The keys the device holds; null when it holds none, or none this build can read. */
  async load(): Promise<VaultKeys | null> {
    const stored = await this.storage.get(VAULT_KEYS_SECRET);
    return stored === null ? null : read(stored);
  }

  async save(keys: VaultKeys): Promise<void> {
    const stored: StoredKeys = {
      format: 1,
      vaultKey: toBase64(keys.vaultKey),
      personalKeyId: keys.personalKeyId,
      contentKeys: Object.fromEntries([...keys.contentKeys].map(([id, value]) => [id, toBase64(value)])),
      projectKeys: Object.fromEntries(keys.projectKeys),
    };
    await this.storage.set(VAULT_KEYS_SECRET, JSON.stringify(stored));
  }

  /** Removes the keys; answers whether there were any. Signing out removes them too (SIGN_OUT_SECRETS). */
  clear(): Promise<boolean> {
    return this.storage.delete(VAULT_KEYS_SECRET);
  }
}
