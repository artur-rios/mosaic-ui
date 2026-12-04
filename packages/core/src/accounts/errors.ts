import { MosaicError } from '../errors';
import type { RegistrationField, SignInField } from './server-messages';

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

/**
 * The email or the password is wrong (UC-02 AF-02), without saying which. A locked identity (AF-03) and one of
 * another scope (AF-04) are answered the same way.
 */
export class CredentialsWrongError extends MosaicError {
  constructor() {
    super('credentials-wrong', 'The email or password is wrong.');
  }
}

/** Fields of a sign-in or of a challenge's answer the server refused (UC-02), each with its message. */
export class SignInRefusedError extends MosaicError {
  readonly fields: Readonly<Partial<Record<SignInField, string>>>;

  constructor(fields: Partial<Record<SignInField, string>>) {
    super('sign-in-refused', 'Some of the sign-in fields need to be corrected.');
    this.fields = fields;
  }
}

/** The two-factor code or recovery code is wrong or was already used (UC-02 AF-05): try again. */
export class TwoFactorCodeWrongError extends MosaicError {
  constructor() {
    super('two-factor-code-wrong', 'The code is wrong or was already used.');
  }
}

/** The two-factor challenge expired or was spent (UC-02 AF-05): sign in again from the start. */
export class ChallengeExpiredError extends MosaicError {
  constructor() {
    super('challenge-expired', 'This sign-in has expired. Sign in again.');
  }
}

/** Too many attempts (HTTP 429, UC-01 AF-05, UC-02 AF-07), with how many seconds to wait. */
export class TooManyAttemptsError extends MosaicError {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('too-many-attempts', `Too many attempts. Wait ${retryAfterSeconds} seconds and try again.`);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
