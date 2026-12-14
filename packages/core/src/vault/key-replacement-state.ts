import { fromBase64, toBase64 } from '../encoding';
import type { SecureStorage } from '../platform/secure-storage';
import { isContentKeyKind, type ContentKeyKind, type VaultEnvelope, type VaultEnvelopes } from '../remotes/remote';
import { KEY_BYTES } from './vault-crypto';

// A key replacement under way on this device (UC-59 AF-01, AF-04; System Requirements Document §4.15 KeyReplacement):
// the new vault key and its envelopes, and the successor of each key replaced, kept from the moment the User confirmed
// (step 2) until the old keys are retired (step 5), so a replacement interrupted, the app quitting included, resumes
// with the same keys: nothing is sent twice, and no key is lost. Secret: in secure storage only, never in SQLite or a log.

/** The name the replacement under way is kept under in secure storage. */
export const KEY_REPLACEMENT_SECRET = 'mosaic.key-replacement';

/** A new key replacing one a removed device held (UC-59 step 3). */
export interface SuccessorKey {
  /** The key it replaces. */
  replaces: string;
  keyId: string;
  kind: ContentKeyKind;
  key: Uint8Array;
}

/** The vault key's replacement (step 2): the version it replaces, the new key, and both envelopes around it. */
export interface NewVaultKey {
  fromVersion: number;
  vaultKey: Uint8Array;
  envelopes: VaultEnvelopes;
}

export interface KeyReplacementState {
  /**
   * `storing`: the new keys are made and confirmed, and may not have reached the remote yet; `re-encrypting`: they are
   * stored there and held here, and the items are re-encrypted, then the old keys retired.
   */
  phase: 'storing' | 're-encrypting';
  /** The vault key's replacement, when a full device was removed; null for an agent device's keys alone. */
  vault: NewVaultKey | null;
  successors: SuccessorKey[];
}

function bytes(text: unknown, length?: number): Uint8Array {
  if (typeof text !== 'string') {
    throw new TypeError('A key is missing.');
  }
  const value = fromBase64(text);
  if (length !== undefined && value.length !== length) {
    throw new TypeError('A key has the wrong length.');
  }
  return value;
}

function envelopeJson(envelope: VaultEnvelope) {
  return {
    wrappedKey: toBase64(envelope.wrappedKey),
    salt: toBase64(envelope.salt),
    opsLimit: envelope.opsLimit,
    memLimit: envelope.memLimit,
  };
}

function readEnvelope(value: unknown): VaultEnvelope {
  const envelope = (value ?? {}) as Record<string, unknown>;
  if (typeof envelope.opsLimit !== 'number' || typeof envelope.memLimit !== 'number') {
    throw new TypeError("An envelope's limits are missing.");
  }
  return {
    wrappedKey: bytes(envelope.wrappedKey),
    salt: bytes(envelope.salt),
    opsLimit: envelope.opsLimit,
    memLimit: envelope.memLimit,
  };
}

function read(stored: string): KeyReplacementState | null {
  try {
    const value = JSON.parse(stored) as Record<string, unknown>;
    if (value.format !== 1 || (value.phase !== 'storing' && value.phase !== 're-encrypting')) {
      return null;
    }
    const vault = value.vault as Record<string, unknown> | null;
    const successors = value.successors;
    if (!Array.isArray(successors)) {
      return null;
    }
    return {
      phase: value.phase,
      vault:
        vault === null
          ? null
          : {
              fromVersion: Number(vault.fromVersion),
              vaultKey: bytes(vault.vaultKey, KEY_BYTES),
              envelopes: {
                passphrase: readEnvelope((vault.envelopes as Record<string, unknown>).passphrase),
                recovery: readEnvelope((vault.envelopes as Record<string, unknown>).recovery),
              },
            },
      successors: successors.map((each: unknown) => {
        const key = (each ?? {}) as Record<string, unknown>;
        if (typeof key.replaces !== 'string' || typeof key.keyId !== 'string' || !isContentKeyKind(key.kind)) {
          throw new TypeError('A successor is not one Mosaic makes.');
        }
        return { replaces: key.replaces, keyId: key.keyId, kind: key.kind, key: bytes(key.key, KEY_BYTES) };
      }),
    };
  } catch {
    return null;
  }
}

/** The key replacement under way, in the device's secure storage, as one secret. */
export class KeyReplacementStore {
  constructor(private readonly storage: SecureStorage) {}

  /** The replacement under way; null when there is none, or none this build can read. */
  async load(): Promise<KeyReplacementState | null> {
    const stored = await this.storage.get(KEY_REPLACEMENT_SECRET);
    return stored === null ? null : read(stored);
  }

  async save(state: KeyReplacementState): Promise<void> {
    await this.storage.set(
      KEY_REPLACEMENT_SECRET,
      JSON.stringify({
        format: 1,
        phase: state.phase,
        vault:
          state.vault === null
            ? null
            : {
                fromVersion: state.vault.fromVersion,
                vaultKey: toBase64(state.vault.vaultKey),
                envelopes: {
                  passphrase: envelopeJson(state.vault.envelopes.passphrase),
                  recovery: envelopeJson(state.vault.envelopes.recovery),
                },
              },
        successors: state.successors.map((key) => ({
          replaces: key.replaces,
          keyId: key.keyId,
          kind: key.kind,
          key: toBase64(key.key),
        })),
      }),
    );
  }

  /** Forgets the replacement: done, or given up before anything was sent. */
  clear(): Promise<boolean> {
    return this.storage.delete(KEY_REPLACEMENT_SECRET);
  }
}
