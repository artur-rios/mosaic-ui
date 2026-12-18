import { toBase64 } from '../encoding';
import { RemoteRefusedError } from '../remotes/errors';
import type { ServerClient } from '../remotes/server/server-client';
import { parseAccount, type AccountDetails } from './account';
import {
  AccountEmailUnknownError,
  AgentDeviceRefusedError,
  AlreadyRegisteredError,
  ChallengeExpiredError,
  CredentialsWrongError,
  GoogleEmailHasPasswordError,
  GoogleEmailUnverifiedError,
  GoogleSignInFailedError,
  InviteOnlyError,
  InvitationUnusableError,
  PasswordResetRefusedError,
  ReauthenticationFailedError,
  RegistrationRefusedError,
  ResetLinkUnusableError,
  SessionEndedError,
  SignInRefusedError,
  TooManyAttemptsError,
  TwoFactorCodeWrongError,
} from './errors';
import {
  FIELD_MESSAGES,
  PASSWORD_RESET_FIELD_MESSAGES,
  SERVER_MESSAGES,
  SIGN_IN_FIELD_MESSAGES,
} from './server-messages';

/** Where a device runs, in the server's words. */
export type DevicePlatform = 'Android' | 'Linux' | 'Windows' | 'Web';

/** Which of Mosaic's clients a device is. */
export type DeviceClient = 'App' | 'Cli';

/** What a device says about itself when it signs in (FR-AC-09): the private halves of its keys never leave it. */
export interface DeviceDescription {
  /** Shown in the device list; empty lets the server name it after its platform. */
  name: string;
  platform: DevicePlatform;
  client: DeviceClient;
  /** The X25519 public key, 32 bytes. */
  encryptionPublicKey: Uint8Array;
  /** The Ed25519 public key, 32 bytes. */
  signingPublicKey: Uint8Array;
}

export interface Registration {
  invitationCode: string;
  name: string;
  email: string;
  password: string;
  device: DeviceDescription;
}

/**
 * A device session (FR-AC-09): the short-lived access token every request carries, and the single-use renewal
 * token that gets the next one. Both are secrets: kept in secure storage, never logged.
 */
export interface DeviceSession {
  accountId: string;
  deviceId: string;
  accessToken: string;
  accessTokenExpiresAt: string;
  renewalToken: string;
  renewalTokenExpiresAt: string;
}

export interface SignIn {
  email: string;
  password: string;
  device: DeviceDescription;
  /**
   * Sign in as the server's owner (UC-77): the server asks Heimdall without a scope and accepts a Scope Admin of
   * Mosaic's scope only. An explicit choice, never tried after a User's sign-in fails.
   */
  owner?: boolean;
}

/**
 * A sign-in through Google (UC-03): a Google ID token obtained for this attempt only, since the server accepts each
 * once; the nonce it was asked for with; and the invitation code when the person came through an invitation link.
 */
export interface GoogleSignIn {
  idToken: string;
  nonce: string;
  invitationCode: string | null;
  device: DeviceDescription;
}

/** The second factors a challenge can be answered with: the authenticator app's code, or the one emailed. */
export type TwoFactorMethod = 'App' | 'Email';

const TWO_FACTOR_METHODS: readonly TwoFactorMethod[] = ['App', 'Email'];

/** A device signed in: its session, and whether the account has a vault to unlock (UC-10) or one to create (UC-09). */
export interface SignedIn {
  kind: 'signed-in';
  session: DeviceSession;
  hasVault: boolean;
}

/** Heimdall asked for a second factor (UC-02 AF-01): the challenge to answer, and how it can be answered. */
export interface TwoFactorChallenge {
  kind: 'challenge';
  /**
   * A secret for the length of the sign-in, never printed or logged: kept in memory only, except by a CLI signing in
   * without a terminal, which keeps it in secure storage until the challenge is answered or ends (PendingChallengeStore,
   * the owner's decision of 2026-12-14).
   */
  challengeToken: string;
  methods: TwoFactorMethod[];
}

export type SignInResult = SignedIn | TwoFactorChallenge;

/** The answer to a challenge: its code, or one of the identity's recovery codes, and the device signing in. */
export interface ChallengeAnswer {
  challengeToken: string;
  code?: string;
  recoveryCode?: string;
  device: DeviceDescription;
  /** Whether the challenge is the owner's sign-in's (`SignIn.owner`), whose token the server then accepts. */
  owner?: boolean;
}

/** `owner: true` for the owner's sign-in and recovery, and nothing at all otherwise, as before UC-77. */
function ownerFlag(owner: boolean | undefined): { owner?: true } {
  return owner === true ? { owner: true } : {};
}

/** How long to wait when the server refused for too many attempts without saying. */
export const DEFAULT_RETRY_AFTER_SECONDS = 60;

/**
 * How the User proves, fresh, that they are the account's identity before it is closed (UC-08 step 2): the password,
 * then the code or a recovery code of the challenge it may be answered with, or a new Google ID token with its nonce.
 * Sent once, never kept.
 */
export type CloseReauthentication =
  | { password: string }
  | { challengeToken: string; code?: string; recoveryCode?: string }
  | { idToken: string; nonce: string };

/** The account closed (UC-08 step 4), or the challenge its password was answered with, to answer next. */
export type CloseAccountResult = { kind: 'closed' } | TwoFactorChallenge;

function record(json: unknown): Record<string, unknown> {
  if (typeof json !== 'object' || json === null) {
    throw new TypeError('The answer is not an object.');
  }
  return json as Record<string, unknown>;
}

function text(object: Record<string, unknown>, name: string): string {
  const value = object[name];
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(`The answer has no ${name}.`);
  }
  return value;
}

function parseCheck(json: unknown): boolean {
  const valid = record(record(json).data).valid;
  if (typeof valid !== 'boolean') {
    throw new TypeError('The answer has no validity.');
  }
  return valid;
}

/** A device session as the server answers one: its account, its device and both tokens with their expiries. */
export function sessionOf(data: Record<string, unknown>): DeviceSession {
  return {
    accountId: text(data, 'accountId'),
    deviceId: text(data, 'deviceId'),
    accessToken: text(data, 'accessToken'),
    accessTokenExpiresAt: text(data, 'accessTokenExpiresAt'),
    renewalToken: text(data, 'renewalToken'),
    renewalTokenExpiresAt: text(data, 'renewalTokenExpiresAt'),
  };
}

function parseSession(json: unknown): DeviceSession {
  return sessionOf(record(record(json).data));
}

function parseSignedIn(data: Record<string, unknown>): SignedIn {
  const { hasVault } = data;
  if (typeof hasVault !== 'boolean') {
    throw new TypeError('The answer does not say whether there is a vault.');
  }
  return { kind: 'signed-in', session: sessionOf(data), hasVault };
}

function parseSignIn(json: unknown): SignInResult {
  const data = record(record(json).data);
  if (data.requiresTwoFactor !== true) {
    return parseSignedIn(data);
  }
  const methods = Array.isArray(data.twoFactorMethods) ? (data.twoFactorMethods as unknown[]) : [];
  return {
    kind: 'challenge',
    challengeToken: text(data, 'challengeToken'),
    methods: TWO_FACTOR_METHODS.filter((method) => methods.includes(method)),
  };
}

function parseClosed(json: unknown): CloseAccountResult {
  const data = record(record(json).data);
  if (data.requiresTwoFactor === true) {
    const result = parseSignIn(json);
    if (result.kind === 'challenge') {
      return result;
    }
  }
  if (data.closed !== true) {
    throw new TypeError('The answer does not say the account is closed.');
  }
  return { kind: 'closed' };
}

function closeBody(reauth: CloseReauthentication): Record<string, string | null> {
  if ('password' in reauth) {
    return { password: reauth.password };
  }
  if ('idToken' in reauth) {
    return { idToken: reauth.idToken, nonce: reauth.nonce };
  }
  return {
    challengeToken: reauth.challengeToken,
    code: reauth.code ?? null,
    recoveryCode: reauth.recoveryCode ?? null,
  };
}

function parseVerified(json: unknown): SignedIn {
  return parseSignedIn(record(record(json).data));
}

/** A device as the server registers it: its name, platform, client and public keys, in base64. */
export function deviceBody(device: DeviceDescription) {
  return {
    name: device.name,
    platform: device.platform,
    client: device.client,
    encryptionPublicKey: toBase64(device.encryptionPublicKey),
    signingPublicKey: toBase64(device.signingPublicKey),
  };
}

/** The refused fields, when every message names one of `fieldMessages`; null when any message is something else. */
function refusedFields<F extends string>(
  messages: readonly string[],
  fieldMessages: Readonly<Record<F, readonly string[]>>,
): Partial<Record<F, string>> | null {
  const fields: Partial<Record<F, string>> = {};
  for (const message of messages) {
    const field = (Object.keys(fieldMessages) as F[]).find((name) => fieldMessages[name].includes(message));
    if (field === undefined) {
      return null;
    }
    fields[field] ??= message;
  }
  return messages.length === 0 ? null : fields;
}

/** The refusals the registration (UC-01) answers with its own errors. */
function registrationRefusal(error: RemoteRefusedError): Error | null {
  if (error.status === 409 && error.serverErrors.includes(SERVER_MESSAGES.alreadyRegistered)) {
    return new AlreadyRegisteredError();
  }
  if (error.status === 400 && error.serverErrors.includes(SERVER_MESSAGES.invitationUnusable)) {
    return new InvitationUnusableError();
  }
  const fields = error.status === 400 ? refusedFields(error.serverErrors, FIELD_MESSAGES) : null;
  return fields === null ? null : new RegistrationRefusedError(fields);
}

/**
 * The refusals a sign-in and a challenge's answer (UC-02) answer with their own errors: wrong credentials (AF-02,
 * and AF-03 and AF-04, which read the same), a wrong code or an expired challenge (AF-05), and refused fields.
 */
function signInRefusal(error: RemoteRefusedError): Error | null {
  if (error.status !== 400 && error.status !== 401) {
    return null;
  }
  const said = (message: string) => error.serverErrors.includes(message);
  if (said(SERVER_MESSAGES.credentialsWrong)) {
    return new CredentialsWrongError();
  }
  if (said(SERVER_MESSAGES.challengeExpired)) {
    return new ChallengeExpiredError();
  }
  if (said(SERVER_MESSAGES.codeWrong)) {
    return new TwoFactorCodeWrongError();
  }
  const fields = error.status === 400 ? refusedFields(error.serverErrors, SIGN_IN_FIELD_MESSAGES) : null;
  return fields === null ? null : new SignInRefusedError(fields);
}

/**
 * The refusals a Google sign-in (UC-03) answers with its own errors: a token not accepted (AF-02), no valid
 * invitation (AF-01), and an address that already has a password identity or that Google has not verified.
 */
function googleSignInRefusal(error: RemoteRefusedError): Error | null {
  const said = (message: string) => error.serverErrors.includes(message);
  if (error.status === 401 && said(SERVER_MESSAGES.googleSignInFailed)) {
    return new GoogleSignInFailedError();
  }
  if (error.status === 403 && said(SERVER_MESSAGES.inviteOnly)) {
    return new InviteOnlyError();
  }
  if (error.status === 403 && said(SERVER_MESSAGES.googleEmailUnverified)) {
    return new GoogleEmailUnverifiedError();
  }
  if (error.status === 409 && said(SERVER_MESSAGES.googleEmailHasPassword)) {
    return new GoogleEmailHasPasswordError();
  }
  return null;
}

/**
 * The refusals a password reset (UC-04) answers with its own errors: a link that no longer works (AF-01), and the
 * refused fields, the email a link is asked for with and the new password (AF-02).
 */
function passwordResetRefusal(error: RemoteRefusedError): Error | null {
  if (error.status !== 400) {
    return null;
  }
  if (error.serverErrors.includes(SERVER_MESSAGES.resetLinkUnusable)) {
    return new ResetLinkUnusableError();
  }
  const fields = refusedFields(error.serverErrors, PASSWORD_RESET_FIELD_MESSAGES);
  return fields === null ? null : new PasswordResetRefusedError(fields);
}

/**
 * The refusal a renewal (UC-05) answers with its own error: the session has ended (AF-01, AF-02), whichever of an
 * unknown, used or expired renewal token or an identity no longer active it was.
 */
function renewalRefusal(error: RemoteRefusedError): Error | null {
  return error.status === 401 ? new SessionEndedError() : null;
}

/** The refusal reading the account (UC-07) answers with its own error: an agent device may not read it. */
function accountRefusal(error: RemoteRefusedError): Error | null {
  return error.status === 403 && error.serverErrors.includes(SERVER_MESSAGES.agentDeviceRefused)
    ? new AgentDeviceRefusedError()
    : null;
}

/** The server's refusals of a re-authentication to close the account (UC-08 AF-01), by their messages. */
const REAUTHENTICATION_FAILURES: readonly (readonly [string, ReauthenticationFailedError['reason']])[] = [
  [SERVER_MESSAGES.closePasswordWrong, 'password-wrong'],
  [SERVER_MESSAGES.closeCodeWrong, 'code-wrong'],
  [SERVER_MESSAGES.closeCodeRequired, 'code-required'],
  [SERVER_MESSAGES.closeChallengeExpired, 'challenge-expired'],
  [SERVER_MESSAGES.closeGoogleFailed, 'google-failed'],
  [SERVER_MESSAGES.closeWrongIdentity, 'wrong-identity'],
  [SERVER_MESSAGES.reauthenticationRequired, 'required'],
];

/**
 * The refusals closing the account (UC-08) answers with its own errors: a failed re-authentication (AF-01), which the
 * server answers 403 or 400 and never 401, so that it is not taken for a refused session; an agent device; and an
 * account whose email the server does not know yet.
 */
function closeRefusal(error: RemoteRefusedError): Error | null {
  const said = (message: string) => error.serverErrors.includes(message);
  if (error.status === 403 && said(SERVER_MESSAGES.agentDeviceCannotClose)) {
    return new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotClose);
  }
  if (error.status === 409 && said(SERVER_MESSAGES.closeEmailUnknown)) {
    return new AccountEmailUnknownError();
  }
  if (error.status !== 400 && error.status !== 403) {
    return null;
  }
  const failure = REAUTHENTICATION_FAILURES.find(([message]) => said(message));
  return failure === undefined ? null : new ReauthenticationFailedError(failure[1], failure[0]);
}

/**
 * Turns a refusal into the error a screen can act on: too many attempts (UC-01 AF-05, UC-02 AF-07) from any endpoint,
 * and the endpoint's own refusals, which `refusal` names. Anything else stays what the server client made of it, and
 * a 503 is its RemoteUnavailableError (UC-01 AF-04, UC-02 AF-06).
 */
function translate(error: unknown, refusal: (error: RemoteRefusedError) => Error | null = () => null): unknown {
  if (!(error instanceof RemoteRefusedError)) {
    return error;
  }
  if (error.status === 429) {
    return new TooManyAttemptsError(error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS);
  }
  return refusal(error) ?? error;
}

/**
 * The server's account endpoints (System Requirements Document §5.1), which it relays to Heimdall: anonymous, and
 * answered in Mosaic's words. A password is sent once, over the server client's HTTPS, and never kept.
 */
export class AccountsClient {
  constructor(private readonly client: ServerClient) {}

  /** Whether an invitation code can be used now (UC-01 step 2); nothing else about it. */
  async checkInvitation(code: string): Promise<boolean> {
    try {
      return await this.client.request('POST', 'api/auth/invitations/check', {
        authenticated: false,
        body: { code },
        parse: parseCheck,
      });
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * Registers with an invitation and signs this device in with its public keys (UC-01 steps 4–5); answers the new
   * device session.
   */
  async register(registration: Registration): Promise<DeviceSession> {
    const { device } = registration;
    try {
      return await this.client.request('POST', 'api/auth/register', {
        authenticated: false,
        body: {
          invitationCode: registration.invitationCode,
          name: registration.name,
          email: registration.email,
          password: registration.password,
          device: deviceBody(device),
        },
        parse: parseSession,
      });
    } catch (error) {
      throw translate(error, registrationRefusal);
    }
  }

  /**
   * Signs this device in with an email and a password (UC-02 steps 1–3): answers its session, or the two-factor
   * challenge Heimdall asked for (AF-01).
   */
  async signIn(signIn: SignIn): Promise<SignInResult> {
    try {
      return await this.client.request('POST', 'api/auth/login', {
        authenticated: false,
        body: {
          email: signIn.email,
          password: signIn.password,
          device: deviceBody(signIn.device),
          ...ownerFlag(signIn.owner),
        },
        parse: parseSignIn,
      });
    } catch (error) {
      throw translate(error, signInRefusal);
    }
  }

  /**
   * Signs this device in with a Google ID token (UC-03 steps 2–4), registering the Google account on its first sign-in
   * with the invitation code; answers the device's session. Google identities are never challenged for a second
   * factor.
   */
  async signInWithGoogle(signIn: GoogleSignIn): Promise<SignedIn> {
    try {
      return await this.client.request('POST', 'api/auth/google', {
        authenticated: false,
        body: {
          idToken: signIn.idToken,
          nonce: signIn.nonce,
          invitationCode: signIn.invitationCode,
          device: deviceBody(signIn.device),
        },
        parse: parseVerified,
      });
    } catch (error) {
      throw translate(error, googleSignInRefusal);
    }
  }

  /** Answers a sign-in's challenge with a code or a recovery code (UC-02 AF-01); answers the device's session. */
  async verifyTwoFactor(answer: ChallengeAnswer): Promise<SignedIn> {
    try {
      return await this.client.request('POST', 'api/auth/2fa/verify', {
        authenticated: false,
        body: {
          challengeToken: answer.challengeToken,
          code: answer.code ?? null,
          recoveryCode: answer.recoveryCode ?? null,
          device: deviceBody(answer.device),
          ...ownerFlag(answer.owner),
        },
        parse: parseVerified,
      });
    } catch (error) {
      throw translate(error, signInRefusal);
    }
  }

  /**
   * Asks for an email with a link to reset the password (UC-04 steps 1–2). The server answers alike whether or not
   * the address has an account, so this settles alike too: nothing says whether a link went out. With `owner`, the
   * server asks Heimdall for the Scope Admin of Mosaic's scope, whose link opens the reset page a User's does (UC-77).
   */
  async requestPasswordReset(email: string, options: { owner?: boolean } = {}): Promise<void> {
    try {
      await this.client.request('POST', 'api/auth/password-recovery', {
        authenticated: false,
        body: { email, ...ownerFlag(options.owner) },
        parse: () => undefined,
      });
    } catch (error) {
      throw translate(error, passwordResetRefusal);
    }
  }

  /**
   * Sets a new password with the token of the emailed link (UC-04 step 4). Only the identity's password changes: the
   * vault and its passphrase are the device's, and stay as they were. The password is sent once and never kept.
   */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    try {
      await this.client.request('POST', 'api/auth/password-reset', {
        authenticated: false,
        body: { token, newPassword },
        parse: () => undefined,
      });
    } catch (error) {
      throw translate(error, passwordResetRefusal);
    }
  }

  /**
   * Exchanges the device's renewal token for a new session (UC-05 steps 1–3): a new access token and a new renewal
   * token, the used one no longer working. Anonymous: the renewal token is the credential, and the access token has
   * usually expired. SessionEndedError when the server ended the session (AF-01, AF-02); RemoteUnavailableError when
   * it cannot renew it now (AF-03), the session then still working.
   */
  async renewSession(renewalToken: string): Promise<DeviceSession> {
    try {
      return await this.client.request('POST', 'api/sessions/renew', {
        authenticated: false,
        body: { renewalToken },
        parse: parseSession,
      });
    } catch (error) {
      throw translate(error, renewalRefusal);
    }
  }

  /**
   * Ends this device's session on the server (UC-06 step 2): its access token and renewal token stop working at once.
   * Authenticated: the access token names the device, renewed first when it has expired. RemoteUnauthorizedError, or
   * the renewal's SessionEndedError, when the session had already ended; RemoteUnavailableError or
   * RemoteTimeoutError when the server cannot be reached or cannot end it now (AF-02).
   */
  async signOut(): Promise<void> {
    try {
      await this.client.request('DELETE', 'api/sessions/current', { parse: () => undefined });
    } catch (error) {
      throw translate(error);
    }
  }

  /**
   * The account's details (UC-07 step 2): the identity's name and email, the creation date, the plan and the storage.
   * Authenticated: a refused access token is renewed and the request retried once (AF-02). AgentDeviceRefusedError on
   * an agent device; RemoteUnavailableError or RemoteTimeoutError when the server cannot be reached (AF-01).
   */
  async account(): Promise<AccountDetails> {
    try {
      return await this.client.request('GET', 'api/accounts/me', { parse: parseAccount });
    } catch (error) {
      throw translate(error, accountRefusal);
    }
  }

  /**
   * Closes the account (UC-08 steps 2-4): the server re-authenticates the User through Heimdall with `reauth`, then
   * deletes everything it keeps for the account and closes its devices' live connections. A password may be answered
   * with a two-factor challenge, to send back with its code. Authenticated: the access token names the account.
   * ReauthenticationFailedError when the re-authentication fails (AF-01); AgentDeviceRefusedError on an agent
   * device; RemoteUnavailableError when Heimdall or the server cannot do it now (AF-03), or, with a cause, when the
   * server cannot be reached (AF-04), as RemoteTimeoutError may be too. Nothing is deleted on any failure.
   */
  async closeAccount(reauth: CloseReauthentication): Promise<CloseAccountResult> {
    try {
      return await this.client.request('DELETE', 'api/accounts/me', { body: closeBody(reauth), parse: parseClosed });
    } catch (error) {
      throw translate(error, closeRefusal);
    }
  }

  /** Asks for a new email code for a sign-in's challenge (UC-02 AF-01): the answer says nothing more. */
  async resendTwoFactorCode(challengeToken: string): Promise<void> {
    try {
      await this.client.request('POST', 'api/auth/2fa/challenge/resend', {
        authenticated: false,
        body: { challengeToken },
        parse: () => undefined,
      });
    } catch (error) {
      throw translate(error, signInRefusal);
    }
  }
}
