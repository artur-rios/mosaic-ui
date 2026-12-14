import {
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  MosaicError,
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
 * A challenge with no code to answer it and no terminal to ask for one, exit 2. There is no challenge kept between
 * commands, its token a secret of the command's memory only, and each sign-in emails a new code and retires the one
 * before: an emailed code can be answered only at a terminal, on the command that asked for it. From anywhere else
 * the authenticator app's code (--code) or a recovery code (--recovery-code) answers it.
 */
class TwoFactorCodeNeededError extends MosaicError {
  constructor(challenge: TwoFactorChallenge) {
    const byApp = challenge.methods.includes('App');
    const codes = byApp
      ? 'pass --code with the code from your authenticator app, or --recovery-code'
      : 'pass --recovery-code';
    super(
      'two-factor-code-needed',
      challenge.methods.includes('Email')
        ? 'This account asks for a second factor, and an emailed code needs a terminal: each sign-in emails a new code and ' +
            'retires the one before, so one from an earlier command no longer works. Run `mosaic sign-in` at a terminal ' +
            `without --password-stdin or --no-input to use it, or ${codes}.`
        : `This account asks for a second factor: ${codes}.`,
    );
  }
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
): Promise<SignedIn> {
  const given = options.code ?? options.recoveryCode;
  if (given !== undefined) {
    const answer = options.code === undefined ? { recoveryCode: given.trim() } : { code: given.replace(/\s+/gu, '') };
    return accounts.verifyTwoFactor({ challengeToken: challenge.challengeToken, ...answer, device });
  }
  if (ask === null) {
    throw new TwoFactorCodeNeededError(challenge);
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
      return await accounts.verifyTwoFactor({ challengeToken: challenge.challengeToken, ...readCode(typed), device });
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
 * The password is asked without echo, or read from standard input; it is never an argument and never kept.
 */
export async function signIn(services: Services, options: SignInOptions, warn: Warn): Promise<SignInReport> {
  if (options.code !== undefined && options.recoveryCode !== undefined) {
    throw new UsageError('Pass --code or --recovery-code, not both.');
  }
  if (options.invitationCode !== undefined && options.google !== true) {
    throw new UsageError('Pass --invitation-code with --google.');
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
    const result = await accounts.signIn({ email, password, device });
    // Standard input is spent once the password came from it: a code has to come with the command.
    const askCode = options.passwordStdin === true ? null : ask;
    const signedIn =
      result.kind === 'challenge' ? await answerChallenge(accounts, result, device, options, askCode, warn) : result;
    return await signedInReport(storage, signedIn);
  } catch (error) {
    throw refusedFields(error);
  }
}

/**
 * The sign-in for people. A vault is created in the app, which shows the recovery key once and asks for it to be
 * written down (UC-09), never here: the CLI joins a vault that exists with its passphrase (FR-CL-06, UC-70, UC-10).
 */
export function formatSignIn(report: SignInReport): string {
  const next = report.hasVault
    ? 'This account has a vault: unlock it on this device with `mosaic vault unlock`.'
    : 'This account has no vault yet: create it in the Mosaic app, then join it from here with `mosaic vault unlock`.';
  return `Signed in: this device is ${report.deviceId} in account ${report.accountId}.\n${next}`;
}
