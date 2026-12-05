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
