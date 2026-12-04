import { MosaicError } from '../errors';
import type { RegistrationField } from './server-messages';

/** The invitation is invalid, used, revoked or expired (UC-01 AF-01): no account can be made with it. */
export class InvitationUnusableError extends MosaicError {
  constructor() {
    super('invitation-unusable', 'This invitation cannot be used.');
  }
}

/** Fields the server refused (UC-01 AF-02), each with the server's message for it, in Mosaic's words. */
export class RegistrationRefusedError extends MosaicError {
  readonly fields: Readonly<Partial<Record<RegistrationField, string>>>;

  constructor(fields: Partial<Record<RegistrationField, string>>) {
    super('registration-refused', 'Some of the registration fields need to be corrected.');
    this.fields = fields;
  }
}

/** The email already has an account on the server (UC-01 AF-03): sign in instead. */
export class AlreadyRegisteredError extends MosaicError {
  constructor() {
    super('already-registered', 'This email already has a Mosaic account. Sign in instead.');
  }
}

/** Too many attempts (HTTP 429, UC-01 AF-05), with how many seconds to wait. */
export class TooManyAttemptsError extends MosaicError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('too-many-attempts', `Too many attempts. Wait ${retryAfterSeconds} seconds and try again.`);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
