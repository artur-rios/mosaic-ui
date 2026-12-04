import type { Remote } from '../remotes/remote';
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

/**
 * Which content key each project of the vault uses, by the project's identifier, as far as this device knows: the
 * projects' records name their key (System Requirements Document §4.10, `Project.ContentKeyId`). Every other key is the
 * personal one.
 */
export type ProjectKeys = () => Promise<ReadonlyMap<string, string>>;

/** Until projects exist (M-04), the device knows none: the vault holds only its personal key. */
export const noProjectKeys: ProjectKeys = () => Promise.resolve(new Map());

export interface VaultUnlockOptions {
  /** Where the vault's keys are: the server, a folder or a drive. */
  remote: () => Remote;
  /** Where this device keeps the vault's keys once unlocked (step 4). */
  keys: () => Promise<VaultKeyStore>;
  projectKeys?: ProjectKeys;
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
  private readonly projectKeys: ProjectKeys;
  private readonly sync: VaultSyncHandOff;

  constructor(private readonly options: VaultUnlockOptions) {
    this.projectKeys = options.projectKeys ?? noProjectKeys;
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
   * the personal key cannot be told apart from the projects' keys. The remote's own errors, offline ones included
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
    const contentKeys = new Map<string, Uint8Array>();
    try {
      for (const wrapped of await remote.listContentKeys()) {
        contentKeys.set(wrapped.keyId, await openContentKey(vaultKey, wrapped.keyId, wrapped.wrappedKey));
      }
      const keys: VaultKeys = { vaultKey, ...(await this.assign(contentKeys)), contentKeys };
      await (await this.options.keys()).save(keys);
    } finally {
      wipe(vaultKey, ...contentKeys.values());
    }
    this.sync.vaultUnlocked();
  }

  /** The personal key and each project's key: the one key no project names is the personal one. */
  private async assign(
    contentKeys: ReadonlyMap<string, Uint8Array>,
  ): Promise<Pick<VaultKeys, 'personalKeyId' | 'projectKeys'>> {
    const projectKeys = new Map([...(await this.projectKeys())].filter(([, keyId]) => contentKeys.has(keyId)));
    const named = new Set(projectKeys.values());
    const unnamed = [...contentKeys.keys()].filter((keyId) => !named.has(keyId));
    const [personalKeyId] = unnamed;
    if (unnamed.length !== 1 || personalKeyId === undefined) {
      throw new PersonalKeyUnknownError();
    }
    return { personalKeyId, projectKeys };
  }
}

/** A content key the vault key does not open, once the passphrase opened the vault key, was changed on the remote. */
async function openContentKey(vaultKey: Uint8Array, keyId: string, wrapped: Uint8Array): Promise<Uint8Array> {
  try {
    return await unwrapContentKey(vaultKey, keyId, wrapped);
  } catch (error) {
    throw error instanceof VaultSecretWrongError ? new WrappedKeyUnreadableError() : error;
  }
}
