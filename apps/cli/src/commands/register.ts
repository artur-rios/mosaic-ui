import {
  DeviceSessionStore,
  InvitationUnusableError,
  loadOrCreateDeviceKeys,
  MosaicError,
  RegistrationRefusedError,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { cliDevice, passwordFrom } from './sign-in';

/** `mosaic register`'s options, as commander parses them. */
export interface RegisterOptions {
  /** The invitation: its code, or the link of Heimdall's invitation email, which carries it. */
  invitation?: string;
  name?: string;
  email?: string;
  /** Read the password from standard input, so it never shows in the process list or the shell's history. */
  passwordStdin?: boolean;
  /** The privacy notice accepted (UC-01 AF-06): asked at a terminal otherwise. */
  acceptPrivacyNotice?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/** `mosaic register --json`'s shape: kept within a major version (NFR-24). Nothing secret is in it. */
export interface RegisterReport {
  accountId: string;
  deviceId: string;
  /** A new account has no vault yet: it is created in the app (UC-09), then joined from here (UC-10). */
  hasVault: false;
}

type Warn = (code: string, message: string) => void;

/** The fields the server refused (UC-01 AF-02), each with its message, in Mosaic's words. */
class RegistrationFieldsRefusedError extends MosaicError {
  constructor(error: RegistrationRefusedError) {
    super('registration-refused', Object.values(error.fields).join(' ') || error.message, { cause: error });
  }
}

/** The code an invitation link carries (`…/invitation?code=…`, or the installed apps' `mosaic://invitation?code=…`). */
function invitationCodeOf(given: string): string {
  const typed = given.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(typed)) {
    return typed;
  }
  try {
    return new URL(typed).searchParams.get('code')?.trim() ?? '';
  } catch {
    return '';
  }
}

const PRIVACY_NOTICE = [
  "Mosaic's privacy notice is on its web pages, at /privacy: what Mosaic keeps about you, why, and for how long.",
  'Your notes, tasks and the rest of the vault are end-to-end encrypted: the server never reads them.',
].join('\n');

/**
 * `mosaic register` (UC-01, FR-CL-02): registers with an invitation, its code or its link, a name, an email and a
 * password, and signs this CLI in as the account's first device. The invitation is checked first (step 2), and one that
 * cannot be used ends it before anything else is asked (AF-01). Every value is an option or asked at a terminal; the
 * password is asked twice without echo, or read from standard input, never an argument; the privacy notice is accepted
 * with --accept-privacy-notice or at the terminal (AF-06). Under --no-input a value missing fails naming its option,
 * before anything is sent. The server's refusals say why (AF-02, AF-03). The session is kept in the keychain or the
 * opted-in key file; the vault is created in the app (UC-09) and joined with `mosaic vault unlock`.
 */
export async function register(services: Services, options: RegisterOptions, warn: Warn): Promise<RegisterReport> {
  const { registration, terminal } = services;
  if (registration === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to register with: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const ask = options.input && terminal.interactive ? terminal.ask.bind(terminal) : null;
  if (ask === null) {
    const missing = [
      options.invitation === undefined ? '--invitation' : null,
      options.name === undefined ? '--name' : null,
      options.email === undefined ? '--email' : null,
      options.passwordStdin === true ? null : '--password-stdin',
      options.acceptPrivacyNotice === true ? null : '--accept-privacy-notice',
    ].filter((option) => option !== null);
    if (missing.length > 0) {
      throw new UsageError(`Registering without a terminal needs ${missing.join(', ')}.`);
    }
  }
  // Secrets need somewhere to go before anything is asked: without it, nothing is.
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const code = invitationCodeOf(options.invitation ?? (await ask?.('Invitation code or link: ')) ?? '');
  if (code === '') {
    throw new UsageError('The invitation is missing: pass --invitation with its code or link.');
  }
  const accounts = registration();
  if (!(await accounts.checkInvitation(code))) {
    throw new InvitationUnusableError();
  }
  const name = (options.name ?? (await ask?.('Name: ')) ?? '').trim();
  const email = (options.email ?? (await ask?.('Email: ')) ?? '').trim();
  let password: string;
  if (options.passwordStdin === true) {
    password = passwordFrom(await terminal.readStdin());
  } else {
    password = (await ask?.('Password: ', { hidden: true })) ?? '';
    if ((await ask?.('Repeat the password: ', { hidden: true })) !== password) {
      throw new UsageError('The two passwords differ: nothing was registered.');
    }
  }
  if (options.acceptPrivacyNotice !== true) {
    const answer = (await ask?.(`${PRIVACY_NOTICE}\nDo you accept the privacy notice? [y/N] `)) ?? '';
    if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
      throw new UsageError('Registering needs the privacy notice accepted: nothing was registered.');
    }
  }
  const device = cliDevice(services, await loadOrCreateDeviceKeys(storage));
  try {
    const session = await accounts.register({ invitationCode: code, name, email, password, device });
    await new DeviceSessionStore(storage).save(session);
    return { accountId: session.accountId, deviceId: session.deviceId, hasVault: false };
  } catch (error) {
    throw error instanceof RegistrationRefusedError ? new RegistrationFieldsRefusedError(error) : error;
  }
}

export function formatRegister(report: RegisterReport): string {
  return [
    `Registered: this device is ${report.deviceId} in account ${report.accountId}.`,
    'This account has no vault yet: create it in the Mosaic app, then join it from here with `mosaic vault unlock`.',
  ].join('\n');
}
