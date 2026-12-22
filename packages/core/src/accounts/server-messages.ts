/**
 * The messages of mosaic-api's identity, account, vault and pairing endpoints (its `IdentityMessages`,
 * `AccountMessages`, `VaultMessages` and `PairingMessages`), and of a payment overdue (`ItemMessages`,
 * `SubscriptionMessages`), which say which refusal an answer is.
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
  googleSignInFailed: 'Google sign-in did not work. Try again.',
  inviteOnly: 'Mosaic is invite-only for now. Use the link in your invitation to register.',
  googleEmailHasPassword: 'This email already has an account. Sign in with your password.',
  googleEmailUnverified: "Verify your Google account's email address first, then try again.",
  passwordResetRequested: 'If this email has a Mosaic account, a link to reset its password is on its way.',
  passwordChanged: 'Your password has changed. Your vault passphrase has not: unlock your vault with it as before.',
  resetLinkUnusable: 'This link no longer works. Ask for a new one.',
  passwordResetUnavailable: 'Password reset is unavailable right now. Try again later.',
  sessionRenewed: "This device's session was renewed.",
  sessionEnded: "This device's session has ended. Sign in again.",
  renewalUnavailable: 'The session cannot be renewed right now. Try again later.',
  signedOut: 'This device is signed out.',
  signOutUnavailable: 'Signing out is unavailable right now. Try again later.',
  accountRead: "Here are the account's details.",
  agentDeviceRefused: 'An agent device cannot read the account. Use a full device.',
  accountNotFound: 'This account no longer exists.',
  accountClosed: "The account is closed: everything Mosaic's server kept for it is deleted.",
  closeTwoFactorRequired:
    'Enter the code from your authenticator app or your email, or one of your recovery codes, to close the account.',
  agentDeviceCannotClose: 'An agent device cannot close the account. Use a full device.',
  reauthenticationRequired: 'Enter your password, or sign in with Google, to close the account.',
  closeCodeRequired: 'Enter the code, or one of your recovery codes, to close the account.',
  closePasswordWrong: 'The password is wrong. Nothing was deleted.',
  closeCodeWrong: 'The code is wrong or was already used. Nothing was deleted.',
  closeChallengeExpired: 'This confirmation has expired. Enter your password again. Nothing was deleted.',
  closeGoogleFailed: 'Google sign-in did not work. Try again. Nothing was deleted.',
  closeWrongIdentity: 'That is not the identity this account belongs to. Nothing was deleted.',
  closeEmailUnknown:
    "Mosaic does not know this account's email yet. Sign in again, then close the account. Nothing was deleted.",
  closeUnavailable: 'The account cannot be closed right now. Nothing was deleted. Try again later.',
  agentDeviceCannotCreateVault: 'An agent device cannot create the vault. Use a full device.',
  vaultNotFound: 'This account has no vault yet. Create it in the Mosaic app.',
  vaultDeleted:
    'The server deleted this vault after its subscription ended. Upload it again from a device that holds it.',
  subscriptionRequiredToUpload: 'Uploading the vault again needs an active subscription. Subscribe first.',
  // A subscription the payment provider suspended for a payment overdue (FR-BL-15): items, the vault, and a checkout.
  paymentOverdue:
    'A payment of the subscription is overdue: pay it in the customer area to sync again. Changes stay on your devices.',
  paymentOverdueToUpload:
    'A payment of the subscription is overdue: pay it in the customer area before uploading the vault again.',
  subscriptionUnpaid: 'The subscription is suspended for a payment overdue: pay it in the customer area first.',
  agentDeviceCannotReadVault:
    "An agent device cannot read the vault's envelopes. It receives only its projects' keys, through pairing.",
  passphraseEnvelopeReplaced:
    'The vault passphrase changed. Every device keeps its vault key: use the new passphrase on a new device.',
  agentDeviceCannotChangePassphrase: 'An agent device cannot change the vault passphrase. Use a full device.',
  passphraseEnvelopeChanged:
    'The vault passphrase was changed on another device meanwhile. Nothing changed here: enter the current passphrase again.',
  passphraseChangeUnavailable: 'The vault passphrase cannot be changed right now. Nothing changed. Try again later.',
  agentDeviceCannotPair: 'An agent device cannot add devices. Use a full device.',
  projectsRequired: 'Choose at least one project for an agent device.',
  pairingNotFound: 'This code does not work. Check it, or start again on the device you pair from.',
  pairingExpired: 'This pairing has expired. Start again on the device you pair from.',
  pairingAlreadyRequested:
    'Another device already asked to pair with this code. Start again on the device you pair from.',
  agentDeviceMustBeCli: 'Only the Mosaic CLI can join as an agent device.',
  pairingNotRequested: 'No device has asked to pair yet.',
  pairingFinished: 'This pairing is finished: it was approved, declined, used or has expired.',
  pairingDeclined: 'The device you pair from declined this pairing.',
  agentDeviceCannotRemove: 'An agent device cannot remove devices. Use a full device.',
  agentDeviceCannotCreateKey:
    'An agent device cannot create content keys: it cannot create projects. Use a full device.',
  contentKeyTaken: 'The vault already has another content key with this identifier.',
  // UC-59: replacing the keys a removed device held.
  keyReplacementHeldElsewhere: "Another device of the account is replacing the vault's keys. Wait until it is done.",
  keyReplacementNotClaimed:
    'Claim the key replacement first: only the device replacing the keys stores, seals or retires them.',
  agentDeviceCannotReplaceKeys: "An agent device cannot replace the vault's keys. Use a full device.",
  vaultKeyVersionChanged:
    'The vault key was replaced meanwhile by another device. Nothing changed: read the keys again.',
  contentKeysChanged:
    "The vault's content keys changed meanwhile. Nothing changed: read them again and wrap every one.",
  vaultKeyNotDue:
    'The vault key is not due to be replaced: no full device was removed. Replace the content keys due instead.',
  contentKeyNotDue: 'That content key is not due to be replaced, or has a successor already.',
  contentKeyNotFound: 'The vault has no such content key.',
  contentKeyNotReplaced: 'Only a content key that has a successor is retired.',
  contentKeyInUse: 'The content key still encrypts an item the vault keeps: re-encrypt it with its successor first.',
  currentDeviceCannotBeRemoved:
    "This is the device you are using. Sign it out instead: removing is for the account's other devices.",
  deviceNotFound: 'This account has no such device.',
  sealedKeysInvalid: 'A sealed key is not one Mosaic makes, or is for a device that may not hold it.',
  // UC-60: changing an agent device's projects.
  agentDeviceCannotChangeProjects: "An agent device cannot change devices' projects. Use a full device.",
  fullDeviceHasNoProjects: "A full device holds every project: only an agent device's projects change.",
  agentLastProject: 'An agent device keeps at least one project: remove the device instead of taking its last project.',
  projectKeyReplaced: "That project's key was replaced meanwhile. Nothing changed: read the device's projects again.",
  projectsUnavailable: "The device's projects cannot be changed right now. Nothing changed. Try again later.",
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

/**
 * The fields of a password reset (UC-04) that the server can refuse, and the messages that name each one: the email a
 * link is asked for with, and the new password.
 */
export const PASSWORD_RESET_FIELD_MESSAGES: Readonly<Record<PasswordResetField, readonly string[]>> = {
  email: [SERVER_MESSAGES.emailRequired, SERVER_MESSAGES.emailInvalid, SERVER_MESSAGES.emailTooLong],
  password: [SERVER_MESSAGES.passwordRequired, SERVER_MESSAGES.passwordTooShort],
};

export type PasswordResetField = 'email' | 'password';
