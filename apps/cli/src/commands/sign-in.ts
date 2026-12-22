import {
  ChallengeExpiredError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  MosaicError,
  PendingChallengeStore,
  randomToken,
  SignInRefusedError,
  TwoFactorCodeWrongError,
  type DeviceDescription,
  type SecureStorage,
  type SignedIn,
  type TwoFactorChallenge,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services, type SignInAccounts } from '../services';

/** `mosaic sign-in`'s options, as commander parses them. */
export interface SignInOptions {
  email?: string;
  /** Read the password from standard input, so it never shows in the process list or the shell's history. */
  passwordStdin?: boolean;
  code?: string;
  recoveryCode?: string;
  /** Sign in with Google instead of a password (UC-03). */
  google?: boolean;
  /** The invitation's code, to register with Google where the server is invite-only. */
  invitationCode?: string;
  /** Email a new code for the sign-in waiting for one (UC-02 AF-01). */
  resendCode?: boolean;
  /**
   * Sign in as the server's owner (UC-77): the server asks Heimdall without a scope and accepts the Scope Admin of
   * Mosaic's scope only. Never tried when a User's sign-in fails.
   */
  owner?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic sign-in --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface SignInReport {
  accountId: string;
  deviceId: string;
  /** Whether the account has a vault: to unlock (UC-10) when it has, to create (UC-09) when not. */
  hasVault: boolean;
}

/** `mosaic sign-in --resend-code --json`'s shape: a new code was asked for; nothing secret is in it. */
export interface CodeResentReport {
  resent: true;
}

/** How many codes a person may type at one challenge before the command gives up. */
const CODE_ATTEMPTS = 3;

type Warn = (code: string, message: string) => void;

/** The server refused the sign-in's fields: its own messages say which. */
class SignInFieldsRefusedError extends MosaicError {
  constructor(error: SignInRefusedError) {
    super('sign-in-refused', Object.values(error.fields).join(' '), { cause: error });
  }
}

function refusedFields(error: unknown): unknown {
  return error instanceof SignInRefusedError ? new SignInFieldsRefusedError(error) : error;
}

/**
 * A challenge with no code to answer it and no terminal to ask for one, exit 2. `mosaic sign-in` keeps the challenge
 * for the next command (PendingChallengeStore, the owner's decision of 2026-12-14), as each sign-in emails a new code
 * and retires the one before: `mosaic sign-in --code` answers it, `--resend-code` emails a new code. A command that
 * signs in on its way (`mosaic move`) keeps nothing: it takes the authenticator app's code or a recovery code, or
 * `mosaic sign-in` first. The token is never in the message.
 */
class TwoFactorCodeNeededError extends MosaicError {
  constructor(challenge: TwoFactorChallenge, kept: boolean) {
    const byApp = challenge.methods.includes('App');
    const byEmail = challenge.methods.includes('Email');
    let message: string;
    if (kept) {
      const code = byApp
        ? `the code from your authenticator app${byEmail ? ' or the one just emailed to you' : ''}`
        : 'the code just emailed to you';
      message =
        'This account asks for a second factor, and this sign-in waits for it on this device: run ' +
        `\`mosaic sign-in --code <code>\` with ${code}, or \`--recovery-code <code>\`.` +
        (byEmail ? ' `mosaic sign-in --resend-code` emails a new code.' : '');
    } else {
      message =
        `This account asks for a second factor: pass ${byApp ? '--code with the code from your authenticator app, or ' : ''}` +
        '--recovery-code. For an emailed code, sign in first with `mosaic sign-in`, which waits for it, then run this again.';
    }
    super('two-factor-code-needed', message);
  }
}

/** The challenge kept between commands has expired, or a newer sign-in replaced it (UC-02 AF-05): sign in again. */
class SignInEndedError extends MosaicError {
  constructor(cause: unknown) {
    super(
      'sign-in-ended',
      'This sign-in has expired, or a newer sign-in replaced it: sign in again with `mosaic sign-in --email <email>`.',
      { cause },
    );
  }
}

/** `owner: true` on the owner's sign-in and its challenge, and nothing on a User's. */
function ownerOf(owner: boolean | undefined): { owner?: true } {
  return owner === true ? { owner: true } : {};
}

/** An app or email code is read without the spaces it is often shown with; anything not digits is a recovery code. */
function readCode(typed: string): { code: string } | { recoveryCode: string } {
  const digits = typed.replace(/\s+/gu, '');
  return /^\d+$/u.test(digits) ? { code: digits } : { recoveryCode: typed.trim() };
}

/** Standard input holds the password; one line break at its end is the shell's, not the password's. */
export function passwordFrom(stdin: string): string {
  return stdin.replace(/\r?\n$/u, '');
}

export async function answerChallenge(
  accounts: SignInAccounts,
  challenge: TwoFactorChallenge,
  device: DeviceDescription,
  options: SignInOptions,
  ask: ((question: string) => Promise<string>) | null,
  warn: Warn,
  keep?: (challenge: TwoFactorChallenge) => Promise<void>,
): Promise<SignedIn> {
  const given = options.code ?? options.recoveryCode;
  if (given !== undefined) {
    const answer = options.code === undefined ? { recoveryCode: given.trim() } : { code: given.replace(/\s+/gu, '') };
    return accounts.verifyTwoFactor({
      challengeToken: challenge.challengeToken,
      ...answer,
      device,
      ...ownerOf(options.owner),
    });
  }
  if (ask === null) {
    await keep?.(challenge);
    throw new TwoFactorCodeNeededError(challenge, keep !== undefined);
  }
  const byEmail = challenge.methods.includes('Email');
  const question = byEmail
    ? 'Code from your authenticator app or email, or a recovery code (Enter alone emails a new code): '
    : 'Code from your authenticator app, or a recovery code: ';
  for (let attempt = 1; ;) {
    const typed = await ask(question);
    if (typed.trim() === '') {
      if (byEmail) {
        await accounts.resendTwoFactorCode(challenge.challengeToken);
        warn('code-resent', 'If this sign-in is still waiting for a code, a new one is on its way to your email.');
      }
      continue;
    }
    try {
      return await accounts.verifyTwoFactor({
        challengeToken: challenge.challengeToken,
        ...readCode(typed),
        device,
        ...ownerOf(options.owner),
      });
    } catch (error) {
      if (!(error instanceof TwoFactorCodeWrongError) || attempt >= CODE_ATTEMPTS) {
        throw error;
      }
      attempt += 1;
      warn(error.code, `${error.message} Try again.`);
    }
  }
}

export function cliDevice(
  services: Services,
  keys: Awaited<ReturnType<typeof loadOrCreateDeviceKeys>>,
): DeviceDescription {
  return {
    name: `Mosaic CLI on ${services.devicePlatform}`,
    platform: services.devicePlatform,
    client: 'Cli',
    encryptionPublicKey: keys.encryptionPublicKey,
    signingPublicKey: keys.signingPublicKey,
  };
}

async function signedInReport(storage: SecureStorage, signedIn: SignedIn): Promise<SignInReport> {
  await new DeviceSessionStore(storage).save(signedIn.session);
  return { accountId: signedIn.session.accountId, deviceId: signedIn.session.deviceId, hasVault: signedIn.hasVault };
}

/**
 * `sign-in --google` (UC-03): the person opens the address shown in a browser and signs in to Google, which
 * redirects back to a port of this computer with a code; the CLI exchanges it for Google's ID token and sends that
 * to the server once, with this device's keys. It needs a person at a browser: with --no-input or without a
 * terminal it fails, naming the password sign-in instead (FR-CL-10).
 */
async function signInWithGoogle(
  services: Services,
  accounts: () => SignInAccounts,
  options: SignInOptions,
  warn: Warn,
): Promise<SignInReport> {
  if (
    options.email !== undefined ||
    options.passwordStdin === true ||
    options.code !== undefined ||
    options.recoveryCode !== undefined
  ) {
    throw new UsageError('Pass --google without --email, --password-stdin, --code or --recovery-code.');
  }
  if (services.google === null) {
    throw new MosaicError(
      'google-not-configured',
      'This CLI was built without a Google client: sign in with --email and a password instead.',
    );
  }
  if (!options.input || !services.terminal.interactive) {
    throw new UsageError(
      'Signing in with Google needs you at a browser: run it at a terminal without --no-input, or sign in with --email and --password-stdin.',
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const device = cliDevice(services, await loadOrCreateDeviceKeys(storage));
  const code = options.invitationCode?.trim() ?? '';
  // A new nonce, and so a new Google token, for every sign-in: the server accepts each token once (FR-GO-21).
  const nonce = randomToken();
  const idToken = await services.google(nonce, (url) => {
    warn('open-in-browser', `Open this address in a browser to sign in with Google:\n${url}`);
  });
  const signedIn = await accounts().signInWithGoogle({
    idToken,
    nonce,
    invitationCode: code === '' ? null : code,
    device,
  });
  return signedInReport(storage, signedIn);
}

/**
 * Signs the CLI in as a full device of the account with an email and a password (UC-02): its keys are made, or
 * reused, in the keychain or the opted-in key file, and its device session is kept there too. Heimdall's two-factor
 * challenge is answered on the same command: a code given with --code or --recovery-code, or typed at the terminal.
 * The password is asked without echo, or read from standard input; it is never an argument and never kept. With
 * --owner it is the server's owner's sign-in (UC-77), an explicit choice the challenge kept carries too.
 */
export async function signIn(
  services: Services,
  options: SignInOptions & { resendCode: true },
  warn: Warn,
): Promise<CodeResentReport>;
export async function signIn(services: Services, options: SignInOptions, warn: Warn): Promise<SignInReport>;
export async function signIn(
  services: Services,
  options: SignInOptions,
  warn: Warn,
): Promise<SignInReport | CodeResentReport>;
export async function signIn(
  services: Services,
  options: SignInOptions,
  warn: Warn,
): Promise<SignInReport | CodeResentReport> {
  if (options.code !== undefined && options.recoveryCode !== undefined) {
    throw new UsageError('Pass --code or --recovery-code, not both.');
  }
  const answering = options.code !== undefined || options.recoveryCode !== undefined;
  const signingIn = options.email !== undefined || options.passwordStdin === true || options.google === true;
  if (options.resendCode === true && (answering || signingIn)) {
    throw new UsageError('Pass --resend-code alone: it emails a new code for the sign-in waiting for one.');
  }
  if (options.invitationCode !== undefined && options.google !== true) {
    throw new UsageError('Pass --invitation-code with --google.');
  }
  if (options.owner === true && (options.google === true || options.resendCode === true)) {
    throw new UsageError(
      "The server's owner signs in with an email and a password: pass --owner without --google or --resend-code.",
    );
  }
  if (services.accounts === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to sign in to: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  if (options.google === true) {
    return signInWithGoogle(services, services.accounts, options, warn);
  }
  // Secrets need somewhere to go before anything is asked: without it, nothing is.
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const kept = new PendingChallengeStore(storage);
  if (options.resendCode === true || (answering && !signingIn && (await kept.load()) !== null)) {
    return continueSignIn(services, services.accounts(), storage, kept, options);
  }
  // A new sign-in: a challenge kept from an earlier one is spent by it.
  await kept.clear();
  const { terminal } = services;
  const ask = options.input && terminal.interactive ? terminal.ask.bind(terminal) : null;

  const email = (options.email ?? (ask === null ? '' : await ask('Email: '))).trim();
  if (email === '') {
    throw new UsageError('The email is missing: pass --email.');
  }
  let password: string;
  if (options.passwordStdin === true) {
    password = passwordFrom(await terminal.readStdin());
  } else if (ask !== null) {
    password = await ask('Password: ', { hidden: true });
  } else {
    password = '';
  }
  if (password === '') {
    throw new UsageError('The password is missing: pass it on standard input with --password-stdin.');
  }

  const device = cliDevice(services, await loadOrCreateDeviceKeys(storage));
  try {
    const accounts = services.accounts();
    const result = await accounts.signIn({ email, password, device, ...ownerOf(options.owner) });
    // Standard input is spent once the password came from it: a code has to come with the command.
    const askCode = options.passwordStdin === true ? null : ask;
    const signedIn =
      result.kind === 'challenge'
        ? await answerChallenge(accounts, result, device, options, askCode, warn, (challenge) =>
            kept.save(challenge, { owner: options.owner === true }),
          )
        : result;
    return await signedInReport(storage, signedIn);
  } catch (error) {
    throw refusedFields(error);
  }
}

/** The refusals that leave a kept challenge to try again: a wrong code, and a server that could not be reached. */
const KEEPS_THE_CHALLENGE = new Set(['two-factor-code-wrong', 'remote-unavailable', 'remote-timeout', 'usage']);

/**
 * The sign-in a challenge kept by an earlier `mosaic sign-in` waits for (UC-02 AF-01, the owner's decision of
 * 2026-12-14): --code or --recovery-code answers it, which signs the device in and spends it; --resend-code emails a
 * new code for it. A wrong code, or a server out of reach, leaves it to try again; a challenge the server says has
 * expired or was replaced by a newer sign-in, or refuses otherwise, is removed, and the sign-in starts again.
 */
async function continueSignIn(
  services: Services,
  accounts: SignInAccounts,
  storage: SecureStorage,
  kept: PendingChallengeStore,
  options: SignInOptions,
): Promise<SignInReport | CodeResentReport> {
  const challenge = await kept.load();
  if (challenge === null) {
    throw new UsageError('No sign-in is waiting for a code: sign in with `mosaic sign-in --email <email>` first.');
  }
  try {
    if (options.resendCode === true) {
      if (!challenge.methods.includes('Email')) {
        throw new UsageError(
          "This sign-in's second factor is not emailed: answer it with --code and the code from your authenticator app, or --recovery-code.",
        );
      }
      await accounts.resendTwoFactorCode(challenge.challengeToken);
      return { resent: true };
    }
    const device = cliDevice(services, await loadOrCreateDeviceKeys(storage));
    const answer =
      options.code === undefined
        ? { recoveryCode: (options.recoveryCode ?? '').trim() }
        : { code: options.code.replace(/\s+/gu, '') };
    // The kept challenge says whether it is the owner's sign-in's, whatever this command was given.
    const signedIn = await accounts.verifyTwoFactor({
      challengeToken: challenge.challengeToken,
      ...answer,
      device,
      ...ownerOf(challenge.owner),
    });
    await kept.clear();
    return await signedInReport(storage, signedIn);
  } catch (error) {
    if (error instanceof MosaicError && KEEPS_THE_CHALLENGE.has(error.code)) {
      throw error;
    }
    await kept.clear();
    throw error instanceof ChallengeExpiredError ? new SignInEndedError(error) : refusedFields(error);
  }
}

/**
 * The sign-in for people. A vault is created in the app, which shows the recovery key once and asks for it to be
 * written down (UC-09), never here: the CLI joins a vault that exists with its passphrase (FR-CL-06, UC-70, UC-10).
 */
export function formatSignIn(report: SignInReport | CodeResentReport): string {
  if ('resent' in report) {
    return 'If this sign-in is still waiting for a code, a new one is on its way to your email: answer it with `mosaic sign-in --code <code>`.';
  }
  const next = report.hasVault
    ? 'This account has a vault: unlock it on this device with `mosaic vault unlock`.'
    : 'This account has no vault yet: create it in the Mosaic app, then join it from here with `mosaic vault unlock`.';
  return `Signed in: this device is ${report.deviceId} in account ${report.accountId}.\n${next}`;
}
