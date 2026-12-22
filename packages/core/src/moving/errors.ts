import { MosaicError } from '../errors';
import { formatBytes } from '../sizes';

// What stops a move of the vault to another remote (UC-55). None of them changes the vault: the device goes on with the
// remote it has, and the move can be tried again.

/**
 * The account on the new server already holds a vault (AF-01): Mosaic never uploads into a vault it did not make there,
 * so nothing is sent. Moving back to a server that still holds an old copy of this vault is refused the same way, until
 * that account is closed there.
 */
export class VaultExistsThereError extends MosaicError {
  constructor() {
    super(
      'vault-exists-there',
      'That account already holds a vault, so nothing was uploaded. Move to another account, or close that account on that server first.',
    );
  }
}

/** The vault is larger than the new remote's quota leaves room for (AF-03): nothing more is sent, nor recorded. */
export class MoveOverQuotaError extends MosaicError {
  constructor(
    readonly neededBytes: number,
    readonly availableBytes: number,
  ) {
    super(
      'move-over-quota',
      `The vault needs ${formatBytes(neededBytes)} more than that account has room for (${formatBytes(availableBytes)} free). Free some room there, or choose another remote.`,
    );
  }

  /** How much is missing. */
  get overBytes(): number {
    return this.neededBytes - this.availableBytes;
  }
}

/**
 * The new server takes payments and the account there has no plan (UC-55 with UC-72): it would store none of the
 * vault, so nothing is sent. Subscribing there first lets the move go on.
 */
export class MoveSubscriptionRequiredError extends MosaicError {
  constructor() {
    super(
      'move-subscription-required',
      'That server needs a plan to store the vault, and the account there has none, so nothing was sent. Subscribe to a plan there first, or choose another remote.',
    );
  }
}

/** An item is larger than the new remote's item limit (AF-03): the move stops before recording. */
export class MoveItemTooLargeError extends MosaicError {
  constructor(
    readonly itemName: string,
    readonly sizeBytes: number,
    readonly itemBytes: number,
  ) {
    super(
      'move-item-too-large',
      `“${itemName}” (${formatBytes(sizeBytes)}) is larger than that server's item limit (${formatBytes(itemBytes)}). Make it smaller, or choose another remote.`,
    );
  }
}

/** A device-only vault moving to a server needs the vault passphrase (UC-09 around its keys): none was given. */
export class MovePassphraseRequiredError extends MosaicError {
  constructor() {
    super('move-passphrase-required', 'Choose a vault passphrase: the vault needs one on a server.');
  }
}

/** Only a full device moves the vault, unlocked (an agent device never does). */
export class MoveNotPossibleError extends MosaicError {
  constructor(reason: string) {
    super('move-not-possible', reason);
  }
}

/** No move is under way on this device. */
export class NoMoveError extends MosaicError {
  constructor() {
    super('no-move', 'No move of the vault is under way on this device.');
  }
}

/** The server holds the vault (UC-76): it was not deleted, or another device uploaded it again already. */
export class VaultNotDeletedError extends MosaicError {
  constructor() {
    super('vault-not-deleted', 'The server holds this vault: there is nothing to upload again.');
  }
}

/** Another device uploaded the deleted vault again first (UC-76): this device syncs with that one, and nothing was sent. */
export class VaultUploadedElsewhereError extends MosaicError {
  constructor() {
    super(
      'vault-uploaded-elsewhere',
      'Another device uploaded the vault again first, so nothing was sent: this device syncs with it.',
    );
  }
}

/** Uploading the deleted vault again needs a subscription that accepts uploads (UC-76 AF-01): nothing was sent. */
export class UploadAgainSubscriptionRequiredError extends MosaicError {
  constructor() {
    super(
      'upload-again-subscription-required',
      'Uploading the vault again needs an active subscription, so nothing was sent. Subscribe first.',
    );
  }
}
