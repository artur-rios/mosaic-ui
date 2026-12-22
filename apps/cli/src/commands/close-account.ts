import {
  CloseAccount,
  DeviceSessionStore,
  MosaicError,
  NotSignedInError,
  randomToken,
  ReauthenticationFailedError,
  type CloseAccountResult,
  type CloseReauthentication,
  type TwoFactorChallenge,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { forgetAccount } from './account-data';
import { deviceSessionsIn } from './session';

/** `mosaic account close`'s options, as commander parses them. */
export interface CloseAccountOptions {
  /** Close without asking to confirm. */
  yes?: boolean;
  /** Read the password from standard input, so it never shows in the process list or the shell's history. */
  passwordStdin?: boolean;
  code?: string;
  recoveryCode?: string;
  /** Re-authenticate with Google instead of a password. */
  google?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic account close --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface CloseAccountReport {
  closed: true;
}

/** The person said no to closing the account (UC-08 AF-02). */
export class CloseAccountCancelledError extends MosaicError {
  constructor() {
    super('close-account-cancelled', 'Nothing was deleted.');
  }
}

type Warn = (code: string, message: string) => void;

/** How many codes a person may type at one challenge before the command gives up. */
const CODE_ATTEMPTS = 3;

/** What closing deletes and what stays (UC-08 step 1), asked before anything is sent. */
export const CLOSE_EXPLANATION =
  "Closing the account deletes everything Mosaic's server keeps for it: your name and email, your items, their history and their keys, your devices and their sessions; your subscription is cancelled. The vault folders on your devices stay as plain files, and your sign-in identity stays. This cannot be undone.";

/** Standard input holds the password; one line break at its end is the shell's, not the password's. */
function passwordFrom(stdin: string): string {
  return stdin.replace(/\r?\n$/u, '');
}

/** An app or email code is read without the spaces it is often shown with; anything not digits is a recovery code. */
function readCode(typed: string): { code: string } | { recoveryCode: string } {
  const digits = typed.replace(/\s+/gu, '');
  return /^\d+$/u.test(digits) ? { code: digits } : { recoveryCode: typed.trim() };
}

function checkOptions(options: CloseAccountOptions): void {
  if (options.code !== undefined && options.recoveryCode !== undefined) {
    throw new UsageError('Pass --code or --recovery-code, not both.');
  }
  if (
    options.google === true &&
    (options.passwordStdin === true || options.code !== undefined || options.recoveryCode !== undefined)
  ) {
    throw new UsageError('Pass --google without --password-stdin, --code or --recovery-code.');
  }
}

/**
 * Asks to confirm (UC-08 step 2), at a terminal; without one, or with --no-input, fails naming --yes (FR-CL-10).
 * Answers only when the person said yes.
 */
async function confirm(services: Services, options: CloseAccountOptions): Promise<void> {
  if (options.yes === true) {
    return;
  }
  if (!options.input || !services.terminal.interactive) {
    throw new UsageError(`${CLOSE_EXPLANATION} Pass --yes to close the account.`);
  }
  const answer = await services.terminal.ask(`${CLOSE_EXPLANATION}\nClose the account? [y/N] `);
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new CloseAccountCancelledError();
  }
}

/** The password-less re-authentication with Google: a new token bound to a new nonce, sent once (FR-GO-21). */
async function withGoogle(
  services: Services,
  options: CloseAccountOptions,
  warn: Warn,
): Promise<CloseReauthentication> {
  if (services.google === null) {
    throw new MosaicError(
      'google-not-configured',
      'This CLI was built without a Google client: confirm with your password instead.',
    );
  }
  if (!options.input || !services.terminal.interactive) {
    throw new UsageError(
      'Confirming with Google needs you at a browser: run it at a terminal without --no-input, or confirm with --password-stdin.',
    );
  }
  const nonce = randomToken();
  const idToken = await services.google(nonce, (url) => {
    warn('open-in-browser', `Open this address in a browser to confirm with Google:\n${url}`);
  });
  return { idToken, nonce };
}

async function password(services: Services, options: CloseAccountOptions, ask: Ask | null): Promise<string> {
  let typed = '';
  if (options.passwordStdin === true) {
    typed = passwordFrom(await services.terminal.readStdin());
  } else if (ask !== null) {
    typed = await ask('Password: ', { hidden: true });
  }
  if (typed === '') {
    throw new UsageError('The password is missing: pass it on standard input with --password-stdin.');
  }
  return typed;
}

type Ask = (question: string, options?: { hidden?: boolean }) => Promise<string>;

/** The password's challenge, answered with the code given, or typed at the terminal; a wrong one may be typed again. */
async function answerChallenge(
  close: (reauth: CloseReauthentication) => Promise<CloseAccountResult>,
  challenge: TwoFactorChallenge,
  options: CloseAccountOptions,
  ask: Ask | null,
  warn: Warn,
): Promise<CloseAccountResult> {
  const { challengeToken } = challenge;
  if (options.code !== undefined) {
    return close({ challengeToken, code: options.code.replace(/\s+/gu, '') });
  }
  if (options.recoveryCode !== undefined) {
    return close({ challengeToken, recoveryCode: options.recoveryCode.trim() });
  }
  if (ask === null) {
    throw new UsageError(
      'This account asks for a second factor: pass --code with the code from your authenticator app or email, or --recovery-code.',
    );
  }
  const question = challenge.methods.includes('Email')
    ? 'Code from your authenticator app or email, or a recovery code: '
    : 'Code from your authenticator app, or a recovery code: ';
  for (let attempt = 1; ; attempt += 1) {
    const typed = await ask(question);
    if (typed.trim() === '') {
      attempt -= 1;
      continue;
    }
    try {
      return await close({ challengeToken, ...readCode(typed) });
    } catch (error) {
      if (
        !(error instanceof ReauthenticationFailedError) ||
        error.reason !== 'code-wrong' ||
        attempt >= CODE_ATTEMPTS
      ) {
        throw error;
      }
      warn(error.code, `${error.message} Try again.`);
    }
  }
}

/**
 * `mosaic account close` (UC-08): explains what is deleted and asks to confirm, or takes --yes (FR-CL-10); then the
 * server re-authenticates the person through Heimdall, with the password, asked without echo or read from standard
 * input, and its code, or with Google in a browser, and deletes everything it keeps for the account. Once it has, the
 * CLI removes its session and keys from the keychain or the key file, and the account details from the data folder;
 * the data folder's vault stays as plain files. Nothing is deleted when the re-authentication fails (AF-01), the person
 * says no (AF-02), Heimdall is unavailable (AF-03) or the server cannot be reached (AF-04). An agent device is refused
 * by the server. The password and the code are never arguments and never kept.
 */
export async function closeAccount(
  services: Services,
  options: CloseAccountOptions,
  warn: Warn,
): Promise<CloseAccountReport> {
  checkOptions(options);
  const { sessions: anonymous, signedIn } = services;
  if (anonymous === null || signedIn === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to close the account on: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  if ((await new DeviceSessionStore(storage).load()) === null) {
    throw new NotSignedInError();
  }
  await confirm(services, options);

  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  const device = new CloseAccount({
    storage,
    close: (reauth) => signedIn(sessions).closeAccount(reauth),
    // The account details `mosaic account` kept for offline use (UC-07) leave the data folder too.
    localData: [() => forgetAccount(services)],
  });
  const close = (reauth: CloseReauthentication) => device.close(reauth);

  const ask = options.input && services.terminal.interactive ? services.terminal.ask.bind(services.terminal) : null;
  if (options.google === true) {
    await close(await withGoogle(services, options, warn));
    return { closed: true };
  }
  const result = await close({ password: await password(services, options, ask) });
  if (result.kind === 'challenge') {
    // Standard input is spent once the password came from it: a code has to come with the command.
    const answered = await answerChallenge(close, result, options, options.passwordStdin === true ? null : ask, warn);
    if (answered.kind === 'challenge') {
      throw new MosaicError('remote-bad-response', 'The server asked for a second factor again.');
    }
  }
  return { closed: true };
}

export function formatCloseAccount(): string {
  return "The account is closed: everything Mosaic's server kept for it is deleted, and this computer's session and keys were removed. The data folder stays as plain files.";
}
