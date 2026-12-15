import { MosaicError, ResetLinkUnusableError } from '@mosaic/core';

import { UsageError } from '../output';
import { SERVER_URL_OVERRIDE, type PasswordResetAccounts, type Services } from '../services';

/** `mosaic forgot-password`'s options, as commander parses them. */
export interface ForgotPasswordOptions {
  email?: string;
  /** The server's owner asks (UC-77): Heimdall emails a link to its own reset page. */
  owner?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic forgot-password --json`'s shape: kept within a major version (NFR-24). */
export interface ForgotPasswordReport {
  /** Always true: the server answers alike whether or not the address has an account, and so does the CLI. */
  requested: true;
  /** Present when the server's owner asked: the link opens Heimdall's own page, not Mosaic's. */
  owner?: true;
}

/** `mosaic reset-password`'s options, as commander parses them. */
export interface ResetPasswordOptions {
  /** The reset link from the email, or the token it carries in its `token` parameter. */
  token?: string;
  /** Read the new password from standard input, so it never shows in the process list or the shell's history. */
  passwordStdin?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic reset-password --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface ResetPasswordReport {
  passwordChanged: true;
  /** Always false: a reset changes the sign-in password only, never the vault's passphrase (UC-04 step 5). */
  vaultPassphraseChanged: false;
}

/** The two new passwords typed at the terminal differ, so nothing was sent. */
export class PasswordsDifferError extends MosaicError {
  constructor() {
    super('passwords-differ', 'The two new passwords differ, so nothing was changed. Run the command again.');
  }
}

function accountsOf(services: Services): PasswordResetAccounts {
  if (services.passwordReset === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to reset a password with: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  return services.passwordReset();
}

function askerOf(services: Services, input: boolean) {
  return input && services.terminal.interactive ? services.terminal.ask.bind(services.terminal) : null;
}

/**
 * The token of a reset link (https://…/reset-password?token=…, or the installed apps' mosaic://reset-password?token=…),
 * or the value itself when it is the bare token. A link without a token is one that no longer works.
 */
export function tokenFrom(value: string): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return trimmed;
  }
  const token = url.searchParams.get('token')?.trim() ?? '';
  if (token === '') {
    throw new ResetLinkUnusableError();
  }
  return token;
}

/**
 * Asks the server for an email with a link to reset a forgotten password (UC-04 steps 1–2). The answer is the same
 * whether or not the address has an account, so the report says only that the request was made.
 */
export async function forgotPassword(
  services: Services,
  options: ForgotPasswordOptions,
): Promise<ForgotPasswordReport> {
  const accounts = accountsOf(services);
  const ask = askerOf(services, options.input);
  const email = (options.email ?? (ask === null ? '' : await ask('Email: '))).trim();
  if (email === '') {
    throw new UsageError('The email is missing: pass --email.');
  }
  if (options.owner === true) {
    await accounts.requestPasswordReset(email, { owner: true });
    return { requested: true, owner: true };
  }
  await accounts.requestPasswordReset(email);
  return { requested: true };
}

/**
 * Sets a new password with the emailed link's token (UC-04 steps 3–5): the link, or its token, comes with --token or
 * is pasted at the terminal; the new password is asked twice without echo, or read from standard input. Only the
 * sign-in password changes: the vault and its passphrase are untouched, and the report says so.
 */
export async function resetPassword(services: Services, options: ResetPasswordOptions): Promise<ResetPasswordReport> {
  const accounts = accountsOf(services);
  const { terminal } = services;
  const ask = askerOf(services, options.input);

  const link = options.token ?? (ask === null ? '' : await ask('Reset link or token from the email: '));
  if (link.trim() === '') {
    throw new UsageError("The reset link's token is missing: pass --token with the link from the email.");
  }
  const token = tokenFrom(link);

  let password: string;
  if (options.passwordStdin === true) {
    // One line break at its end is the shell's, not the password's.
    password = (await terminal.readStdin()).replace(/\r?\n$/u, '');
  } else if (ask !== null) {
    password = await ask('New password: ', { hidden: true });
    if (password !== '' && (await ask('New password again: ', { hidden: true })) !== password) {
      throw new PasswordsDifferError();
    }
  } else {
    password = '';
  }
  if (password === '') {
    throw new UsageError('The new password is missing: pass it on standard input with --password-stdin.');
  }

  await accounts.resetPassword(token, password);
  return { passwordChanged: true, vaultPassphraseChanged: false };
}

/** What the server's owner is told (UC-77): Heimdall emails the link, to its own page. */
export const OWNER_RESET_TEXT =
  "If this is the owner's email, Heimdall is emailing a link to its own page: set the new password there. The vault passphrase does not change.";

export function formatForgotPassword(report?: ForgotPasswordReport): string {
  if (report?.owner === true) {
    return OWNER_RESET_TEXT;
  }
  return (
    'If this email has a Mosaic account, a link to reset its password is on its way.\n' +
    'Open it in a browser, or pass it to mosaic reset-password --token.'
  );
}

export function formatResetPassword(): string {
  return (
    'Your password has changed. Your vault passphrase has not: unlock your vault with it as before.\n' +
    'Sign in with mosaic sign-in.'
  );
}
