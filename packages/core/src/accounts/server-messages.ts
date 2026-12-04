/**
 * The messages of mosaic-api's identity endpoints (its `IdentityMessages`), which say which refusal an answer is.
 * They are the server's contract: change them only together with the server.
 */
export const SERVER_MESSAGES = {
  invitationUnusable: 'This invitation cannot be used.',
  alreadyRegistered: 'This email already has a Mosaic account. Sign in instead.',
  registrationUnavailable: 'Registration is unavailable right now. Try again later.',
  tooManyAttempts: 'Too many attempts. Wait a moment and try again.',
  nameRequired: 'Enter your name.',
  nameTooLong: 'Your name can have at most 200 characters.',
  emailRequired: 'Enter your email address.',
  emailInvalid: 'Enter a valid email address.',
  emailTooLong: 'Your email address can have at most 256 characters.',
  passwordRequired: 'Enter a password.',
  passwordTooShort: 'Your password needs at least 8 characters.',
  credentialsWrong: 'The email or password is wrong.',
  signInUnavailable: 'Sign-in is unavailable right now. Try again later.',
  codeRequired: 'Enter the code, or one of your recovery codes.',
  codeWrong: 'The code is wrong or was already used.',
  challengeExpired: 'This sign-in has expired. Sign in again.',
  codeResent: 'If this sign-in is still waiting for a code, a new one is on its way to your email.',
} as const;

/** The registration's fields that the server can refuse, and the messages that name each one. */
export const FIELD_MESSAGES: Readonly<Record<RegistrationField, readonly string[]>> = {
  name: [SERVER_MESSAGES.nameRequired, SERVER_MESSAGES.nameTooLong],
  email: [SERVER_MESSAGES.emailRequired, SERVER_MESSAGES.emailInvalid, SERVER_MESSAGES.emailTooLong],
  password: [SERVER_MESSAGES.passwordRequired, SERVER_MESSAGES.passwordTooShort],
};

export type RegistrationField = 'name' | 'email' | 'password';

/** The sign-in's fields that the server can refuse (UC-02), and the messages that name each one. */
export const SIGN_IN_FIELD_MESSAGES: Readonly<Record<SignInField, readonly string[]>> = {
  email: [SERVER_MESSAGES.emailRequired, SERVER_MESSAGES.emailInvalid, SERVER_MESSAGES.emailTooLong],
  password: [SERVER_MESSAGES.passwordRequired],
  code: [SERVER_MESSAGES.codeRequired],
};

export type SignInField = 'email' | 'password' | 'code';
