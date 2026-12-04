import { describe, expect, it } from 'vitest';

import { isMosaicError } from '../errors';
import {
  AlreadyRegisteredError,
  GoogleEmailHasPasswordError,
  GoogleEmailUnverifiedError,
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  InviteOnlyError,
  InvitationUnusableError,
  PasswordResetRefusedError,
  RegistrationRefusedError,
  ResetLinkUnusableError,
  TooManyAttemptsError,
} from './errors';

describe('account errors', () => {
  it('given each refusal, when created, then is a MosaicError with its own code', () => {
    // Act
    const errors = [
      new InvitationUnusableError(),
      new RegistrationRefusedError({ name: 'Enter your name.' }),
      new AlreadyRegisteredError(),
      new TooManyAttemptsError(30),
      new GoogleSignInFailedError(),
      new GoogleSignInCancelledError(),
      new InviteOnlyError(),
      new GoogleEmailHasPasswordError(),
      new GoogleEmailUnverifiedError(),
      new ResetLinkUnusableError(),
      new PasswordResetRefusedError({ password: 'Your password needs at least 8 characters.' }),
    ];

    // Assert
    expect(errors.every(isMosaicError)).toBe(true);
    expect(errors.map((error) => error.code)).toEqual([
      'invitation-unusable',
      'registration-refused',
      'already-registered',
      'too-many-attempts',
      'google-sign-in-failed',
      'google-sign-in-cancelled',
      'invite-only',
      'google-email-has-password',
      'google-email-unverified',
      'reset-link-unusable',
      'password-reset-refused',
    ]);
  });

  it('given refused fields, when created, then keeps them', () => {
    // Act
    const error = new RegistrationRefusedError({ email: 'Enter a valid email address.' });

    // Assert
    expect(error.fields).toEqual({ email: 'Enter a valid email address.' });
  });

  it('given too many attempts, when created, then says how long to wait', () => {
    // Act
    const error = new TooManyAttemptsError(30);

    // Assert
    expect(error.retryAfterSeconds).toBe(30);
    expect(error.message).toBe('Too many attempts. Wait 30 seconds and try again.');
  });
});
