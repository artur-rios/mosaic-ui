import {
  DeviceSessions,
  DeviceSessionStore,
  MosaicError,
  PendingChangesError,
  SignOut,
  type ServerSessionOutcome,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import type { Services } from '../services';
import { forgetAccount } from './account';

/** `mosaic sign-out`'s options, as commander parses them. */
export interface SignOutOptions {
  /** Sign out even with changes waiting to upload (AF-01), without asking. */
  yes?: boolean;
  /** False with --no-input: never ask (FR-CL-10). */
  input: boolean;
}

/**
 * `mosaic sign-out --json`'s shape: kept within a major version (NFR-24). `serverSession` is `ended` when the server
 * ended the session (or it had already ended), `not-ended` when the server could not be reached (UC-06 AF-02), and
 * `none` when the CLI held no session.
 */
export interface SignOutReport {
  signedOut: true;
  serverSession: ServerSessionOutcome;
}

/** The person said no to signing out with changes waiting (UC-06 AF-01). */
export class SignOutCancelledError extends MosaicError {
  constructor() {
    super('sign-out-cancelled', 'Nothing was signed out.');
  }
}

type Warn = (code: string, message: string) => void;

/**
 * Asks whether to sign out with `count` changes waiting, at a terminal; without one, or with --no-input, fails naming
 * --yes (FR-CL-10). Answers only when the person said yes.
 */
async function confirmPendingChanges(services: Services, options: SignOutOptions, count: number): Promise<void> {
  const { message } = new PendingChangesError(count);
  if (!options.input || !services.terminal.interactive) {
    throw new UsageError(`${message} Pass --yes to sign out anyway.`);
  }
  const answer = await services.terminal.ask(`${message} Sign out anyway? [y/N] `);
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new SignOutCancelledError();
  }
}

/**
 * Signs the CLI out (UC-06): with changes waiting to upload it asks first, or needs --yes (AF-01); the server ends its
 * device session, its access token renewed first when it has expired; then its session and its keys leave the keychain
 * or the key file, and the account details kept in the data folder are removed. Offline, it signs out all the same and
 * says the session was left to expire (AF-02). The data folder stays. Any device may sign out, an agent device included.
 */
export async function signOut(services: Services, options: SignOutOptions, warn: Warn): Promise<SignOutReport> {
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const { sessions: anonymous, signedIn } = services;
  const sessions =
    anonymous === null
      ? null
      : new DeviceSessions({
          store: new DeviceSessionStore(storage),
          renew: (renewalToken) => anonymous().renewSession(renewalToken),
        });
  const device = new SignOut({
    storage,
    endSession: signedIn === null || sessions === null ? null : () => signedIn(sessions).signOut(),
    pendingUploads: services.pendingUploads,
    // The account details `mosaic account` kept for offline use (UC-07) leave the data folder too.
    localData: [() => forgetAccount(services)],
  });
  let discardPendingChanges = options.yes === true;
  if (!discardPendingChanges) {
    const count = await device.pendingChanges();
    if (count > 0) {
      await confirmPendingChanges(services, options, count);
      discardPendingChanges = true;
    }
  }
  const { serverSession } = await device.signOut({ discardPendingChanges });
  return { signedOut: true, serverSession };
}

export function formatSignOut(report: SignOutReport): string {
  switch (report.serverSession) {
    case 'ended':
      return "Signed out: this device's session has ended, and its session and keys were removed from this computer.";
    case 'not-ended':
      return 'Signed out on this computer: its session and keys were removed. The server could not be reached, so the session ends when its renewal token expires, or when you remove this device from another one.';
    case 'none':
      return 'This CLI was not signed in: nothing of an account is left on this computer.';
  }
}
