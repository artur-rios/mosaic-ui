import { MosaicError } from '../errors';

/** The passphrase is empty (UC-09 AF-01): the app asks again. */
export class PassphraseEmptyError extends MosaicError {
  constructor() {
    super('passphrase-empty', 'Choose a vault passphrase.');
  }
}

/** The current passphrase was not entered (UC-12 step 1): the app asks for it. */
export class CurrentPassphraseEmptyError extends MosaicError {
  constructor() {
    super('current-passphrase-empty', 'Enter the current vault passphrase.');
  }
}

/** The two passphrase entries differ (UC-09 AF-01): the app asks again. */
export class PassphraseMismatchError extends MosaicError {
  constructor() {
    super('passphrase-mismatch', 'The two passphrases are not the same.');
  }
}

/**
 * The passphrase or the recovery key does not open the envelope (UC-10 AF-01, UC-13 AF-01): unwrapping failed, so it is
 * not this vault's, or the envelope was changed.
 */
export class VaultSecretWrongError extends MosaicError {
  constructor() {
    super('vault-secret-wrong', 'This passphrase or recovery key does not open the vault.');
  }
}

/** A wrapped key this build cannot read: an unknown format, or bytes that are not one of Mosaic's wrapped keys. */
export class WrappedKeyUnreadableError extends MosaicError {
  constructor() {
    super('wrapped-key-unreadable', 'A key of the vault is in a form this version of Mosaic cannot read.');
  }
}

/** Typed text that is not a recovery key: not 32 of its characters, or characters it never holds. */
export class RecoveryKeyInvalidError extends MosaicError {
  constructor() {
    super('recovery-key-invalid', 'This is not a recovery key: it has 32 letters and digits, in groups of four.');
  }
}

/** The recovery key was not entered (UC-13 step 1): the app asks for it. */
export class RecoveryKeyEmptyError extends MosaicError {
  constructor() {
    super('recovery-key-empty', 'Enter the recovery key.');
  }
}

/**
 * The recovery key opened the vault and the new passphrase replaced the forgotten one on the remote (UC-13 step 3), but
 * this device could not keep the keys in its secure storage: the vault is recovered, and the device unlocks it with the
 * new passphrase like any other (UC-10).
 */
export class RecoveredKeysNotKeptError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'recovered-keys-not-kept',
      'The new vault passphrase is set, but this device could not keep its keys. Unlock the vault with the new passphrase.',
      options,
    );
  }
}

/**
 * The remote stored the vault's keys, but this device could not keep them in its secure storage (UC-09 step 5): the
 * vault exists, and the device unlocks it with the passphrase like any other (UC-10).
 */
export class VaultKeysNotKeptError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super(
      'vault-keys-not-kept',
      'The vault was created, but this device could not keep its keys. Unlock the vault with its passphrase.',
      options,
    );
  }
}

/** The prepared vault was already stored or discarded: a new one starts from the passphrase. */
export class VaultPreparationSpentError extends MosaicError {
  constructor() {
    super('vault-preparation-spent', 'These keys were already used or discarded. Start again.');
  }
}

/**
 * The remote holds no vault yet (UC-10): there is nothing to unlock, and a full device creates the vault's keys instead
 * (UC-09).
 */
export class VaultNotFoundError extends MosaicError {
  constructor() {
    super('vault-not-found', 'There is no vault to unlock yet: create it in the Mosaic app.');
  }
}

/**
 * The remote marks none of the vault's content keys as the personal one, or more than one (FR-VK-15). Guessing could
 * encrypt personal items with a project's key, which that project's agents receive, so the vault is not unlocked.
 */
export class PersonalKeyUnknownError extends MosaicError {
  constructor() {
    super(
      'personal-key-unknown',
      "The vault's keys do not say which one is the personal key, and Mosaic does not guess. Pair this device from another one instead.",
    );
  }
}
