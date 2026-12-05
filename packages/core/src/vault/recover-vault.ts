import type { Remote, VaultEnvelope } from '../remotes/remote';
import { checkNewPassphrase, noVaultSync, type VaultSyncHandOff } from './create-vault';
import { RecoveredKeysNotKeptError, RecoveryKeyEmptyError, VaultNotFoundError } from './errors';
import { parseRecoveryKey } from './recovery-key';
import { openVaultKeys } from './unlock-vault';
import {
  DEFAULT_ARGON2ID_LIMITS,
  passphraseBytes,
  unwrapVaultKey,
  wipe,
  wrapVaultKey,
  type Argon2idLimits,
} from './vault-crypto';
import type { VaultKeys, VaultKeyStore } from './vault-keys';

export interface VaultRecoveryOptions {
  /** Where the vault's envelopes and content keys are: the server, a folder or a drive. */
  remote: () => Remote;
  /** Where this device keeps the vault's keys once recovered (step 4). */
  keys: () => Promise<VaultKeyStore>;
  sync?: VaultSyncHandOff;
  /** The Argon2id limits of the new passphrase envelope: libsodium's moderate ones, or lighter ones in tests. */
  limits?: Argon2idLimits;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Recovering the vault when its passphrase is forgotten (UC-13, FR-VK-12), the same in the app and in the CLI: the
 * recovery key typed back (step 1), read ignoring case, spaces and hyphens with O, I and L as 0, 1 and 1, and refused
 * as not a recovery key before anything is asked of the remote when it cannot be one; the recovery envelope opened
 * with it on the device (step 2); the new passphrase typed twice, the vault key wrapped with a key derived from it with
 * a fresh salt and the limits this build derives new envelopes with, and the remote's passphrase envelope replaced
 * (step 3); then the vault key and every content key kept in secure storage, and sync told (step 4), as unlocking does.
 *
 * The order keeps the two postconditions together. Every content key is opened before anything changes, so a key that
 * does not open leaves the remote as it was. The keys are kept only once the remote holds the new envelope, so a device
 * never ends up unlocked by a recovery whose new passphrase was not set (FR-VK-12): when the replacement fails, offline
 * or because another device replaced the passphrase envelope meanwhile, nothing changed anywhere and the same recovery
 * key works again. If the device cannot keep the keys after the replacement, the vault is recovered all the same and
 * the new passphrase unlocks it (UC-10). The recovery envelope is never replaced, so the recovery key stays the same.
 *
 * Only the new passphrase envelope reaches the remote, naming the passphrase envelope it replaces, which the device read
 * but cannot open (FR-VK-14): the recovery key, the passphrase and every key stay in this device's memory for as long as
 * recovery needs them, are overwritten once it is done, and are never logged.
 */
export class VaultRecovery {
  private readonly sync: VaultSyncHandOff;
  private readonly limits: Argon2idLimits;

  constructor(private readonly options: VaultRecoveryOptions) {
    this.sync = options.sync ?? noVaultSync;
    this.limits = options.limits ?? DEFAULT_ARGON2ID_LIMITS;
  }

  /** Whether this device already holds the vault's keys (FR-VK-08). */
  async holdsKeys(): Promise<boolean> {
    return (await (await this.options.keys()).load()) !== null;
  }

  /**
   * Recovers the vault with `recoveryKey` and sets `next`, typed twice as `next` and `repeated`, as its passphrase.
   * RecoveryKeyEmptyError, RecoveryKeyInvalidError (text that cannot be a recovery key), PassphraseEmptyError and
   * PassphraseMismatchError (AF-02) without reaching the remote; VaultNotFoundError when the remote holds no vault;
   * VaultSecretWrongError when the recovery key does not open the recovery envelope (AF-01); WrappedKeyUnreadableError
   * or PersonalKeyUnknownError when the vault's keys cannot be opened or told apart; RemoteEnvelopeChangedError when
   * another device replaced the passphrase envelope between the read and the write; RecoveredKeysNotKeptError when the
   * new passphrase is set but secure storage refused the keys. The remote's own errors, offline ones included (AF-03),
   * pass through. Nothing changes unless the new envelope was stored.
   *
   * A device that already holds this vault's keys keeps them as they are, with what it knows of the projects' keys:
   * only the passphrase is replaced, for a User who forgot it on an unlocked device.
   */
  async recover(recoveryKey: string, next: string, repeated: string): Promise<void> {
    if (recoveryKey.replace(/[\s-]+/gu, '') === '') {
      throw new RecoveryKeyEmptyError();
    }
    const secret = parseRecoveryKey(recoveryKey);
    let vaultKey: Uint8Array;
    let remote: Remote;
    let replaced: VaultEnvelope;
    try {
      checkNewPassphrase(next, repeated);
      remote = this.options.remote();
      const envelopes = await remote.getEnvelopes();
      if (envelopes === null) {
        throw new VaultNotFoundError();
      }
      replaced = envelopes.passphrase;
      vaultKey = await unwrapVaultKey(envelopes.recovery, secret, 'recovery');
    } finally {
      wipe(secret);
    }

    const nextSecret = passphraseBytes(next);
    let opened: VaultKeys | null = null;
    try {
      const store = await this.options.keys();
      const held = await store.load();
      const holdsThisVault = held !== null && sameBytes(held.vaultKey, vaultKey);
      if (held !== null) {
        wipe(held.vaultKey, ...held.contentKeys.values());
      }
      opened = holdsThisVault ? null : await openVaultKeys(remote, vaultKey);
      const envelope = await wrapVaultKey(vaultKey, nextSecret, 'passphrase', this.limits);
      await remote.replacePassphraseEnvelope(envelope, replaced);
      if (opened !== null) {
        try {
          await store.save(opened);
        } catch (error) {
          throw new RecoveredKeysNotKeptError({ cause: error });
        }
      }
    } finally {
      wipe(vaultKey, nextSecret, ...(opened?.contentKeys.values() ?? []));
    }
    if (opened !== null) {
      this.sync.vaultUnlocked();
    }
  }
}
