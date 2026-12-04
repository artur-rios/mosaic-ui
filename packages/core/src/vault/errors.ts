import { MosaicError } from '../errors';

/** The passphrase is empty (UC-09 AF-01): the app asks again. */
export class PassphraseEmptyError extends MosaicError {
  constructor() {
    super('passphrase-empty', 'Choose a vault passphrase.');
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
 * The vault's content keys opened, but this device cannot tell which one is the personal key (FR-VK-15): every key but
 * one belongs to a project it knows, or there is none. Guessing could encrypt personal items with a project's key, so
 * the vault is not unlocked.
 */
export class PersonalKeyUnknownError extends MosaicError {
  constructor() {
    super(
      'personal-key-unknown',
      "This version of Mosaic cannot tell which of the vault's keys is the personal one. Pair this device from another one instead.",
    );
  }
}
