import { VaultLockedError } from '../pairing/errors';
import type { Remote } from '../remotes/remote';
import {
  CurrentPassphraseEmptyError,
  PassphraseEmptyError,
  PassphraseMismatchError,
  VaultNotFoundError,
} from './errors';
import {
  DEFAULT_ARGON2ID_LIMITS,
  passphraseBytes,
  unwrapVaultKey,
  wipe,
  wrapVaultKey,
  type Argon2idLimits,
} from './vault-crypto';
import type { VaultKeyStore } from './vault-keys';

export interface VaultPassphraseChangeOptions {
  /** Where the vault's envelopes are: the server, a folder or a drive. */
  remote: () => Remote;
  /** The vault's keys this device holds: only an unlocked device changes the passphrase. */
  keys: () => Promise<VaultKeyStore>;
  /** The Argon2id limits of the new envelope: libsodium's moderate ones, or lighter ones in tests. */
  limits?: Argon2idLimits;
}

/**
 * Changing the vault passphrase (UC-12, FR-VK-11), the same in the app and in the CLI: the current passphrase and the
 * new one twice (step 1, AF-02), the current one checked by opening the passphrase envelope the remote holds now (step
 * 2, AF-01), the vault key wrapped again with a key derived from the new one, with a fresh salt and the limits this
 * build derives new envelopes with (step 3, NFR-06), and the remote's passphrase envelope replaced, if it is still the
 * one opened (step 4). Nothing is re-encrypted: the recovery envelope, the content keys and every item stay as they
 * are, and every device keeps the vault key it holds (step 5).
 *
 * Only the new envelope reaches the remote (FR-VK-14): both passphrases and the vault key stay in this device's memory
 * for as long as the change needs them, are overwritten once it is done, and are never logged.
 */
export class VaultPassphraseChange {
  private readonly limits: Argon2idLimits;

  constructor(private readonly options: VaultPassphraseChangeOptions) {
    this.limits = options.limits ?? DEFAULT_ARGON2ID_LIMITS;
  }

  /** Whether this device holds the vault's keys: only then is it an unlocked device that may change the passphrase. */
  async holdsKeys(): Promise<boolean> {
    return (await (await this.options.keys()).load()) !== null;
  }

  /**
   * Changes the passphrase from `current` to `next`, typed twice as `next` and `repeated`. CurrentPassphraseEmptyError,
   * PassphraseEmptyError and PassphraseMismatchError (AF-02) without reaching the remote; VaultLockedError when this
   * device holds no vault key; VaultNotFoundError when the remote holds no vault; VaultSecretWrongError when `current`
   * does not open the passphrase envelope (AF-01); RemoteEnvelopeChangedError when another device changed the passphrase
   * between the read and the write. The remote's own errors, offline ones included (AF-03), pass through. Nothing
   * changes unless the new envelope was stored.
   */
  async change(current: string, next: string, repeated: string): Promise<void> {
    if (current === '') {
      throw new CurrentPassphraseEmptyError();
    }
    if (next.trim() === '') {
      throw new PassphraseEmptyError();
    }
    if (next !== repeated) {
      throw new PassphraseMismatchError();
    }
    if (!(await this.holdsKeys())) {
      throw new VaultLockedError();
    }

    const remote = this.options.remote();
    const envelopes = await remote.getEnvelopes();
    if (envelopes === null) {
      throw new VaultNotFoundError();
    }
    const currentSecret = passphraseBytes(current);
    let vaultKey: Uint8Array;
    try {
      vaultKey = await unwrapVaultKey(envelopes.passphrase, currentSecret, 'passphrase');
    } finally {
      wipe(currentSecret);
    }
    const nextSecret = passphraseBytes(next);
    try {
      const envelope = await wrapVaultKey(vaultKey, nextSecret, 'passphrase', this.limits);
      await remote.replacePassphraseEnvelope(envelope, envelopes.passphrase);
    } finally {
      wipe(vaultKey, nextSecret);
    }
  }
}
