import { readSuccessors, storedSuccessors } from './vault-keys';
import { fromBase64, toBase64 } from '../encoding';
import type { SecureStorage } from '../platform/secure-storage';
import { KEY_BYTES } from './vault-crypto';

/** The name an agent device keeps its projects' content keys under in secure storage (FR-VK-08). */
export const AGENT_KEYS_SECRET = 'mosaic.agent-keys';

/**
 * The keys an agent device holds (UC-11, FR-DV-05): its projects' content keys, by identifier, and nothing else; it never
 * holds the vault key or the personal key. Secret: in secure storage only, never in SQLite or a log.
 */
export interface AgentKeys {
  contentKeys: ReadonlyMap<string, Uint8Array>;
  /** Each of its keys a key replacement replaced, with the successor sealed to it (UC-59). Absent: none. */
  successors?: ReadonlyMap<string, string>;
  /**
   * Given a project since it last read its feed whole (UC-60 step 2): its next sync reads the feed from the start, for
   * the project's items older than its cursor, and clears the mark only once it read the last page. Absent: false.
   */
  catchingUp?: boolean;
  /**
   * The keys of projects taken from it (UC-60 step 5), forgotten already, whose items it still has to drop: they stay
   * named here until the sync dropped them. Absent: none.
   */
  lost?: readonly string[];
}

interface StoredKeys {
  format: 1;
  contentKeys: Record<string, string>;
  successors?: Record<string, string>;
  catchingUp?: true;
  lost?: string[];
}

function read(stored: string): AgentKeys | null {
  try {
    const keys = JSON.parse(stored) as {
      format?: unknown;
      contentKeys?: unknown;
      successors?: unknown;
      catchingUp?: unknown;
      lost?: unknown;
    };
    if (keys.format !== 1 || typeof keys.contentKeys !== 'object' || keys.contentKeys === null) {
      return null;
    }
    const contentKeys = new Map(
      Object.entries(keys.contentKeys).map(([id, value]) => {
        const key = typeof value === 'string' ? fromBase64(value) : new Uint8Array();
        if (key.length !== KEY_BYTES) {
          throw new TypeError('A key has the wrong length.');
        }
        return [id, key] as const;
      }),
    );
    const successors = readSuccessors(keys.successors);
    const lost = Array.isArray(keys.lost) ? keys.lost.filter((id): id is string => typeof id === 'string') : [];
    return contentKeys.size === 0
      ? null
      : {
          contentKeys,
          ...(successors.size === 0 ? {} : { successors }),
          ...(keys.catchingUp === true ? { catchingUp: true } : {}),
          ...(lost.length === 0 ? {} : { lost }),
        };
  } catch {
    return null;
  }
}

/** An agent device's keys in its secure storage, as one secret. */
export class AgentKeyStore {
  constructor(private readonly storage: SecureStorage) {}

  /** The keys the device holds; null when it holds none, or none this build can read. */
  async load(): Promise<AgentKeys | null> {
    const stored = await this.storage.get(AGENT_KEYS_SECRET);
    return stored === null ? null : read(stored);
  }

  async save(keys: AgentKeys): Promise<void> {
    const stored: StoredKeys = {
      format: 1,
      contentKeys: Object.fromEntries([...keys.contentKeys].map(([id, value]) => [id, toBase64(value)])),
      ...(storedSuccessors(keys.successors) === undefined ? {} : { successors: storedSuccessors(keys.successors) }),
      ...(keys.catchingUp === true ? { catchingUp: true as const } : {}),
      ...(keys.lost === undefined || keys.lost.length === 0 ? {} : { lost: [...keys.lost].sort() }),
    };
    await this.storage.set(AGENT_KEYS_SECRET, JSON.stringify(stored));
  }

  /** Removes the keys; answers whether there were any. Signing out removes them too (SIGN_OUT_SECRETS). */
  clear(): Promise<boolean> {
    return this.storage.delete(AGENT_KEYS_SECRET);
  }
}
