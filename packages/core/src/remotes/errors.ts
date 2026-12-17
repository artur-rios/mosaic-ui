import type { KeyReplacementClaim, VaultMove } from './remote';
import { MosaicError } from '../errors';

// What a remote answers when it does not do what was asked. A message never quotes a request or a response:
// both carry ciphertext, signatures or tokens.

/** The upload's base revision is not the item's current one (FR-SY-02, FR-SY-24): fetch, merge and retry. */
export class RemoteConflictError extends MosaicError {
  /** The item's current revision, or null when the remote has no such item. */
  readonly currentRevision: string | null;

  constructor(currentRevision: string | null) {
    super('remote-conflict', 'The item changed on the remote since this change was based on it.');
    this.currentRevision = currentRevision;
  }
}

/**
 * The remote already holds a vault's keys (UC-09 AF-03): another device created the vault meanwhile, so this one
 * unlocks it (UC-10) rather than creating a second.
 */
export class RemoteVaultExistsError extends MosaicError {
  constructor() {
    super('remote-vault-exists', "The remote already holds this vault's keys.");
  }
}

/**
 * The passphrase envelope is no longer the one the device read and opened (UC-12): another device changed the vault
 * passphrase meanwhile. Nothing was replaced; the device asks for the passphrase now current and starts again.
 */
export class RemoteEnvelopeChangedError extends MosaicError {
  constructor() {
    super(
      'remote-envelope-changed',
      'The vault passphrase was changed on another device meanwhile. Nothing changed here: enter the current passphrase again.',
    );
  }
}

/**
 * The remote holds another content key under the identifier a device made for a new project's key (UC-28): it never
 * replaces a key items may already be encrypted with. A device makes a key's identifier at random, so this does not
 * happen in use; the key stays on the device, waiting.
 */
export class RemoteContentKeyTakenError extends MosaicError {
  constructor() {
    super('remote-content-key-taken', 'The remote already holds another content key with this identifier.');
  }
}

/**
 * Only an item in the Trash is deleted permanently (UC-52), and this one is not on the remote: another device restored
 * it, or changed it, before the deletion arrived, and that change wins. Nothing was deleted.
 */
export class RemoteItemNotTrashedError extends MosaicError {
  /** The item's current revision on the remote, or null when it did not say. */
  readonly currentRevision: string | null;

  constructor(currentRevision: string | null) {
    super('remote-item-not-trashed', 'The item is not in the Trash on the remote: it was restored on another device.');
    this.currentRevision = currentRevision;
  }
}

/**
 * The item was deleted permanently (UC-52), on another device or by the Trash's purge (UC-53): the remote keeps no
 * revision of it and takes none, so the change waiting for it is dropped.
 */
export class RemoteItemDeletedError extends MosaicError {
  constructor() {
    super('remote-item-deleted', 'The item was deleted permanently on the remote.');
  }
}

/** The remote could not be reached: offline, refused connection, a folder that is gone, a server error. */
export class RemoteUnavailableError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('remote-unavailable', 'The remote cannot be reached.', options);
  }
}

export class RemoteTimeoutError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('remote-timeout', 'The remote did not answer in time.', options);
  }
}

/** The session is missing, expired or ended (HTTP 401): the device has to sign in again. */
export class RemoteUnauthorizedError extends MosaicError {
  constructor() {
    super('remote-unauthorized', 'The remote refused the session: sign in again.');
  }
}

/**
 * Any other refusal (403, 404, 413, 429, a 401 to an anonymous request...), with the HTTP status, the server's own messages and, when it said, how
 * many seconds to wait before trying again (its `Retry-After`).
 */
export class RemoteRefusedError extends MosaicError {
  readonly status: number;
  readonly serverErrors: readonly string[];
  readonly retryAfterSeconds: number | null;

  constructor(status: number, serverErrors: readonly string[] = [], retryAfterSeconds: number | null = null) {
    super('remote-refused', `The remote refused the request (${status}).`);
    this.status = status;
    this.serverErrors = serverErrors;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The remote answered, but not with what its contract says: unreadable JSON, a missing field, a broken file. */
export class RemoteBadResponseError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('remote-bad-response', 'The remote answered with something unexpected.', options);
  }
}

/**
 * The upload would take the account past its storage quota (UC-15 AF-04, FR-SY-14): the change stays on the device.
 * The hosted server's app offers a bigger plan (UC-73) when `paymentsEnabled`.
 */
export class QuotaExceededError extends MosaicError {
  readonly storedBytes: number | null;
  readonly quotaBytes: number | null;
  readonly paymentsEnabled: boolean;

  constructor(storedBytes: number | null, quotaBytes: number | null, paymentsEnabled: boolean) {
    super('quota-exceeded', "The vault's storage quota is full: the change stays on this device.");
    this.storedBytes = storedBytes;
    this.quotaBytes = quotaBytes;
    this.paymentsEnabled = paymentsEnabled;
  }
}

/** The item is larger than the item limit (UC-15 AF-05, FR-SY-13): it stays on the device. */
export class ItemTooLargeError extends MosaicError {
  readonly size: number | null;
  readonly itemBytes: number | null;
  readonly paymentsEnabled: boolean;

  constructor(size: number | null, itemBytes: number | null, paymentsEnabled: boolean) {
    super('item-too-large', 'The item is larger than the item limit: it stays on this device.');
    this.size = size;
    this.itemBytes = itemBytes;
    this.paymentsEnabled = paymentsEnabled;
  }
}

/**
 * The hosted server syncs only for an active subscription (UC-15 AF-10, FR-BL-02): changes stay on the device, and the
 * app offers the plans (UC-72).
 */
export class SubscriptionRequiredError extends MosaicError {
  readonly paymentsEnabled: boolean;

  constructor(paymentsEnabled = true) {
    super(
      'subscription-required',
      'Syncing through this server needs an active subscription: changes stay on this device.',
    );
    this.paymentsEnabled = paymentsEnabled;
  }
}

/**
 * The payment provider suspended the account's subscription for a payment overdue (FR-BL-15, BR-70): uploads are
 * refused until it is paid in the customer area, changes stay on the device, and nothing is deleted. Sync pauses, and
 * goes on when the subscription is live again.
 */
export class PaymentOverdueError extends MosaicError {
  constructor() {
    super(
      'payment-overdue',
      'A payment of the subscription is overdue: syncing is paused until it is paid in the customer area. Changes stay on this device.',
    );
  }
}

/**
 * The vault was moved to another remote (UC-55 step 5): this one takes no change and answers no feed any more. The
 * device stops syncing here, keeps its data, and connects to where `move` says.
 */
export class VaultMovedError extends MosaicError {
  readonly move: VaultMove;

  constructor(move: VaultMove) {
    super('vault-moved', 'The vault was moved to another remote.');
    this.move = move;
  }
}

/**
 * The server deleted the vault 30 days after its subscription ended (UC-76 step 3): it answers no feed and no envelopes
 * until a device that holds the vault uploads it again. The device keeps its data, and stops syncing until then.
 */
export class VaultDeletedError extends MosaicError {
  /** When the server deleted it. */
  readonly deletedAt: Date | null;

  constructor(deletedAt: Date | null) {
    super(
      'vault-deleted',
      'The server deleted this vault after its subscription ended. Upload it again from a device that holds it.',
    );
    this.deletedAt = deletedAt;
  }
}

/** Another move of the vault was recorded already (UC-55): a vault moves from a remote once. */
export class VaultMovedElsewhereError extends MosaicError {
  readonly move: VaultMove;

  constructor(move: VaultMove) {
    super('vault-moved-elsewhere', 'The vault was already moved to another remote.');
    this.move = move;
  }
}

/**
 * Why a folder remote cannot be reached (UC-56 AF-03): the folder is gone (deleted, moved, a drive no longer mounted), it
 * cannot be read, it is no longer permitted, or it no longer holds the vault (an empty mount point).
 */
export type FolderUnreachableReason = 'missing' | 'unreadable' | 'no-permission' | 'no-vault';

/**
 * A folder remote that cannot be reached (UC-56 AF-03): unavailable, as an offline server is, so the changes wait; the
 * sync state says why, and nothing of the folder is read as deleted.
 */
export class FolderUnreachableError extends RemoteUnavailableError {
  readonly reason: FolderUnreachableReason;

  constructor(reason: FolderUnreachableReason, options?: ErrorOptions) {
    super(options);
    this.reason = reason;
    this.message = folderUnreachableText(reason);
  }
}

/** What the User reads of a folder remote that cannot be reached. */
export function folderUnreachableText(reason: FolderUnreachableReason): string {
  switch (reason) {
    case 'missing':
      return 'The remote folder is gone: it was moved or deleted, or its drive is not mounted.';
    case 'unreadable':
      return 'The remote folder cannot be read.';
    case 'no-permission':
      return 'Mosaic is no longer allowed to read the remote folder.';
    case 'no-vault':
      return 'The remote folder no longer holds the vault: is its drive mounted?';
  }
}

// A drive's own answers (UC-57, UC-58): the drive limits the requests (AF-02), its sign-in ended (AF-03), the User
// disconnected it (AF-04), or the account is full (AF-05). Each fails the sync as a whole with the changes queued, and
// none is ever read as an item deleted: nothing is listed when they are raised.

/** The drives Mosaic syncs through, by the name the User reads. */
export type DriveName = 'Dropbox' | 'OneDrive';

/**
 * The drive limits the requests (FR-SY-26, AF-02): nothing is asked of it again before `retryAt`, at least as long as it
 * asked to wait, and the sync state shows the sync as delayed. Unavailable, as an offline remote is: the changes wait.
 */
export class DriveRateLimitedError extends RemoteUnavailableError {
  constructor(
    readonly drive: DriveName,
    readonly retryAt: Date,
  ) {
    super();
    // Its own code, so the CLI and the app tell it from being offline; it stays unavailable to the sync engine.
    (this as { code: string }).code = 'drive-rate-limited';
    this.message = `${drive} asked Mosaic to slow down: syncing goes on at ${retryAt.toISOString()}.`;
  }
}

/** The drive's sign-in expired or was revoked (AF-03): the User connects it again; the changes wait on the device. */
export class DriveSignInExpiredError extends MosaicError {
  constructor(
    readonly drive: DriveName,
    options?: ErrorOptions,
  ) {
    super(
      'drive-signed-out',
      `The ${drive} sign-in expired or was revoked: connect ${drive} again. Your changes wait on this device.`,
      options,
    );
  }
}

/** The User disconnected the drive (AF-04, FR-RM-07): the vault stays on the device, unsynced, until it is connected again. */
export class DriveNotConnectedError extends MosaicError {
  constructor(readonly drive: DriveName) {
    super(
      'drive-not-connected',
      `${drive} is not connected on this device: connect it again to sync. Your changes wait on this device.`,
    );
  }
}

/** The drive's account is full (AF-05): its storage error, the sync failing, the changes waiting. */
export class DriveFullError extends MosaicError {
  constructor(readonly drive: DriveName) {
    super(
      'drive-full',
      `Your ${drive} is full: free some space there, and Mosaic syncs again. Your changes wait on this device.`,
    );
  }
}

/** Another full device is replacing the vault's keys (UC-59, FR-VK-21): this one waits until it is done. */
export class KeyReplacementHeldError extends MosaicError {
  constructor(readonly claim: KeyReplacementClaim) {
    super(
      'key-replacement-held',
      `${claim.deviceName ?? 'Another device'} is replacing the vault's keys. Wait until it is done, then try again.`,
    );
  }
}

/** This device no longer holds the key replacement's claim (UC-59): it expired, and another device may hold it. */
export class KeyReplacementNotClaimedError extends MosaicError {
  constructor() {
    super('key-replacement-not-claimed', "This device no longer holds the key replacement's claim. Start it again.");
  }
}

/** The vault key was replaced meanwhile by another device (UC-59): nothing of this replacement was stored. */
export class VaultKeyVersionChangedError extends MosaicError {
  constructor() {
    super('vault-key-version-changed', 'The vault key was replaced meanwhile on another device. Nothing changed here.');
  }
}

/**
 * The vault's content keys or devices changed since the device read them (UC-59): a key was made, or a device paired.
 * Nothing of this replacement was stored; the device reads them again.
 */
export class ContentKeysChangedError extends MosaicError {
  constructor() {
    super('content-keys-changed', "The vault's keys or devices changed meanwhile. Nothing changed: read them again.");
  }
}

/** The content key is not due to be replaced, or has a successor already (UC-59). */
export class ContentKeyNotDueError extends MosaicError {
  constructor() {
    super('content-key-not-due', 'That content key is not due to be replaced, or has a successor already.');
  }
}

/** An item the vault keeps is still encrypted with the content key (UC-59 step 5): it is re-encrypted first. */
export class ContentKeyInUseError extends MosaicError {
  constructor() {
    super('content-key-in-use', 'An item the vault keeps is still encrypted with this content key.');
  }
}

/**
 * The remote does not take an item under this content key (UC-59): a key replacement gave it a successor, which the
 * device reads, and the change goes up under that one.
 */
export class RemoteContentKeyUnknownError extends MosaicError {
  constructor() {
    super('remote-content-key-unknown', 'The remote no longer takes items under this content key: it was replaced.');
  }
}
