import { MosaicError } from '../errors';
import type { PasswordResetField, RegistrationField, SignInField } from './server-messages';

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

/**
 * Google sign-in did not work (UC-03 AF-02): Google's token was invalid, expired or already used, or Google's own
 * answer was not one Mosaic could use. A new attempt gets a new token.
 */
export class GoogleSignInFailedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('google-sign-in-failed', 'Google sign-in did not work. Try again.', options);
  }
}

/** The person closed Google's prompt or said no to it (UC-03 AF-03): back to the sign-in screen, nothing said. */
export class GoogleSignInCancelledError extends MosaicError {
  constructor() {
    super('google-sign-in-cancelled', 'Google sign-in was cancelled.');
  }
}

/** The Google account has no identity on the server, and no valid invitation came with it (UC-03 AF-01). */
export class InviteOnlyError extends MosaicError {
  constructor() {
    super('invite-only', 'Mosaic is invite-only for now. Use the link in your invitation to register.');
  }
}

/** The Google account's email already has a password identity on the server: sign in with the password (UC-02). */
export class GoogleEmailHasPasswordError extends MosaicError {
  constructor() {
    super('google-email-has-password', 'This email already has an account. Sign in with your password.');
  }
}

/** Google has not verified the Google account's email, so no account is made for it yet. */
export class GoogleEmailUnverifiedError extends MosaicError {
  constructor() {
    super('google-email-unverified', "Verify your Google account's email address first, then try again.");
  }
}

/**
 * The password-reset link no longer works (UC-04 AF-01): Heimdall does not know its token, or it was used or expired.
 * A new link is asked for with the email.
 */
export class ResetLinkUnusableError extends MosaicError {
  constructor() {
    super('reset-link-unusable', 'This link no longer works. Ask for a new one.');
  }
}

/** Fields of a password reset the server refused (UC-04 AF-02), each with its message, in Mosaic's words. */
export class PasswordResetRefusedError extends MosaicError {
  readonly fields: Readonly<Partial<Record<PasswordResetField, string>>>;

  constructor(fields: Partial<Record<PasswordResetField, string>>) {
    super('password-reset-refused', Object.values(fields).join(' '));
    this.fields = fields;
  }
}

/**
 * The device session has ended (UC-05 AF-01, AF-02): its renewal token is unknown, already used or expired, or the
 * identity is no longer active. The device signs in again.
 */
export class SessionEndedError extends MosaicError {
  constructor() {
    super('session-ended', "This device's session has ended. Sign in again.");
  }
}

/** The device holds no session: it has not signed in, or has signed out. */
export class NotSignedInError extends MosaicError {
  constructor() {
    super('not-signed-in', 'This device is not signed in. Sign in first.');
  }
}

/**
 * Changes made on this device have not been uploaded yet (UC-06 AF-01): signing out now could lose them, so nothing is
 * signed out unless the User chooses to discard them.
 */
export class PendingChangesError extends MosaicError {
  readonly count: number;

  constructor(count: number) {
    super(
      'pending-changes',
      count === 1 ? '1 change has not been uploaded yet.' : `${count} changes have not been uploaded yet.`,
    );
    this.count = count;
  }
}

/**
 * An agent device asked for the account (UC-07): only the account's full devices may read it (System Requirements
 * Document §7, FR-CL-12).
 */
export class AgentDeviceRefusedError extends MosaicError {
  constructor(message = 'An agent device cannot read the account. Use a full device.') {
    super('agent-device-refused', message);
  }
}

/**
 * Why a re-authentication to close the account (UC-08 AF-01) failed: a wrong password or code, a confirmation that
 * has expired, Google sign-in that did not work, the identity of someone else, or none given.
 */
export type ReauthenticationFailure =
  | 'password-wrong'
  | 'code-wrong'
  | 'code-required'
  | 'challenge-expired'
  | 'google-failed'
  | 'wrong-identity'
  | 'required';

/** The re-authentication to close the account failed (UC-08 AF-01): nothing was deleted, and the message says why. */
export class ReauthenticationFailedError extends MosaicError {
  readonly reason: ReauthenticationFailure;

  constructor(reason: ReauthenticationFailure, message: string) {
    super('reauthentication-failed', message);
    this.reason = reason;
  }
}

/**
 * The server does not know the account's email yet, which a password re-authenticates under (UC-08): the account was
 * opened before sign-ins copied it, and has not signed in since. Signing in again copies it. Nothing was deleted.
 */
export class AccountEmailUnknownError extends MosaicError {
  constructor() {
    super(
      'account-email-unknown',
      "Mosaic does not know this account's email yet. Sign in again, then close the account. Nothing was deleted.",
    );
  }
}
