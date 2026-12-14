import type { Remote, WrappedContentKey } from '../remotes/remote';
import { noVaultSync, type VaultSyncHandOff } from './create-vault';
import {
  PassphraseEmptyError,
  PersonalKeyUnknownError,
  VaultNotFoundError,
  VaultSecretWrongError,
  WrappedKeyUnreadableError,
} from './errors';
import { passphraseBytes, unwrapContentKey, unwrapVaultKey, wipe } from './vault-crypto';
import type { VaultKeys, VaultKeyStore } from './vault-keys';

export interface VaultUnlockOptions {
  /** Where the vault's keys are: the server, a folder or a drive. */
  remote: () => Remote;
  /** Where this device keeps the vault's keys once unlocked (step 4). */
  keys: () => Promise<VaultKeyStore>;
  sync?: VaultSyncHandOff;
}

/**
 * Unlocking a vault that exists on a device that holds none of its keys (UC-10), the same in the app and in the CLI:
 * the envelopes from the remote (step 2), the vault key derived and unwrapped on the device with the envelope's own salt
 * and limits, then every content key (step 3), all kept in secure storage (step 4), and the hand-off to sync (step 6).
 *
 * The device's own key pairs are not made here: the device made them when it connected to the remote, and with a
 * server registered their public keys at sign-in (step 5). Only the envelopes and the wrapped keys come from the
 * remote, and nothing goes back to it (FR-VK-14): the passphrase and every unwrapped key stay in this device's memory
 * for as long as unlocking needs them, are overwritten once it is done, and are never logged.
 */
export class VaultUnlock {
  private readonly sync: VaultSyncHandOff;

  constructor(private readonly options: VaultUnlockOptions) {
    this.sync = options.sync ?? noVaultSync;
  }

  /** Whether this device already holds the vault's keys (FR-VK-08): then the passphrase is not asked again. */
  async holdsKeys(): Promise<boolean> {
    return (await (await this.options.keys()).load()) !== null;
  }

  /**
   * Unlocks the vault with `passphrase` (FR-VK-07). PassphraseEmptyError for an empty one, without reaching the remote;
   * VaultNotFoundError when the remote holds no vault; VaultSecretWrongError when the passphrase does not open the
   * passphrase envelope (AF-01: the recovery key, UC-13, is the way in then); WrappedKeyUnreadableError when an envelope
   * or a content key is not one this build can open, as when it was changed on the remote; PersonalKeyUnknownError when
   * the remote marks no key, or more than one, as the personal one. The remote's own errors, offline ones included
   * (AF-04), pass through. Nothing is kept unless every key opened.
   */
  async unlock(passphrase: string): Promise<void> {
    if (passphrase.trim() === '') {
      throw new PassphraseEmptyError();
    }
    const remote = this.options.remote();
    const envelopes = await remote.getEnvelopes();
    if (envelopes === null) {
      throw new VaultNotFoundError();
    }
    const secret = passphraseBytes(passphrase);
    let vaultKey: Uint8Array;
    try {
      vaultKey = await unwrapVaultKey(envelopes.passphrase, secret, 'passphrase');
    } finally {
      wipe(secret);
    }
    try {
      const keys = await openVaultKeys(remote, vaultKey);
      try {
        await (await this.options.keys()).save(keys);
      } finally {
        wipe(...keys.contentKeys.values());
      }
    } finally {
      wipe(vaultKey);
    }
    this.sync.vaultUnlocked();
  }
}

/**
 * Every content key the remote holds, opened with the vault key on the device (UC-10 step 3, UC-13 step 4), with the one
 * marked Personal as the personal key: the keys a full device keeps. PersonalKeyUnknownError when the remote marks none,
 * or more than one, as personal; WrappedKeyUnreadableError when one does not open. Nothing is returned, and every key
 * opened so far is overwritten, unless all of them opened. The vault key is the caller's to wipe; the content keys are
 * the caller's to wipe once kept.
 */
export async function openVaultKeys(remote: Remote, vaultKey: Uint8Array): Promise<VaultKeys> {
  const contentKeys = new Map<string, Uint8Array>();
  try {
    const wrappedKeys = await remote.listContentKeys();
    const personalKeyId = personalKeyOf(wrappedKeys);
    for (const wrapped of wrappedKeys) {
      contentKeys.set(wrapped.keyId, await openContentKey(vaultKey, wrapped));
    }
    // Which project uses which key, the projects' own records say (System Requirements Document §4.10,
    // `Project.ContentKeyId`) once they sync (UC-15): the remote's keys do not.
    const successors = successorsOf(wrappedKeys);
    return {
      vaultKey,
      personalKeyId,
      contentKeys,
      projectKeys: new Map(),
      ...(successors.size === 0 ? {} : { successors }),
    };
  } catch (error) {
    wipe(...contentKeys.values());
    throw error;
  }
}

/** Each key a key replacement replaced (UC-59), with its successor, as the remote's keys name them. */
export function successorsOf(keys: readonly WrappedContentKey[]): Map<string, string> {
  return new Map(
    keys.flatMap((key) => (key.replaces === undefined ? [] : [[key.replaces, key.keyId] as [string, string]])),
  );
}

/**
 * The personal key's identifier: the one key the remote marks Personal. None, or more than one, and the device does not
 * guess: taking a project's key for the personal one would let that project's agents read the personal items.
 */
function personalKeyOf(keys: readonly WrappedContentKey[]): string {
  // A personal key a key replacement replaced (UC-59) stays listed until it is retired: its successor is the one.
  const personal = keys.filter((key) => key.kind === 'Personal' && !keys.some((other) => other.replaces === key.keyId));
  const [only] = personal;
  if (personal.length !== 1 || only === undefined) {
    throw new PersonalKeyUnknownError();
  }
  return only.keyId;
}

/**
 * A content key the vault key does not open, once the passphrase opened the vault key, was changed on the remote: its
 * bytes, its identifier or its kind, which the wrapping binds, so a key relabelled Personal is never used as one.
 */
export async function openContentKey(vaultKey: Uint8Array, wrapped: WrappedContentKey): Promise<Uint8Array> {
  try {
    return await unwrapContentKey(vaultKey, wrapped.keyId, wrapped.kind, wrapped.wrappedKey);
  } catch (error) {
    throw error instanceof VaultSecretWrongError ? new WrappedKeyUnreadableError() : error;
  }
}
