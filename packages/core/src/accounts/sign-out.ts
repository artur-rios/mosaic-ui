import { KEY_REPLACEMENT_SECRET } from '../vault/key-replacement-state';
import { DEVICE_KEYS_SECRET } from '../crypto/device-keys';
import type { SecureStorage } from '../platform/secure-storage';
import {
  RemoteBadResponseError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from '../remotes/errors';
import { InvalidServerAddressError } from '../remotes/server/server-client';
import { AGENT_KEYS_SECRET } from '../vault/agent-keys';
import { VAULT_KEYS_SECRET } from '../vault/vault-keys';
import { DEVICE_SESSION_SECRET, DeviceSessionStore } from './device-session-store';
import { PENDING_CHALLENGE_SECRET } from './pending-challenge-store';
import { NotSignedInError, PendingChangesError, SessionEndedError, TooManyAttemptsError } from './errors';

/**
 * Counts the changes made on this device that have not reached the remote yet, which signing out warns about (UC-06
 * step 1, AF-01). Sync (UC-15) supplies the real count.
 */
export interface PendingUploads {
  count(): Promise<number>;
}

/** Until sync uploads changes (UC-15), none is ever waiting. */
export const noPendingUploads: PendingUploads = { count: () => Promise.resolve(0) };

/**
 * The secrets a signed-in device keeps in secure storage that signing out removes (UC-06 step 3), by their names:
 * its device session, its own key pairs, and the vault key and the content keys (UC-09 step 5, UC-10 step 4), or an
 * agent device's projects' keys (UC-11).
 *
 * The key pairs go with the session because the server registers them with the device at each sign-in (FR-AC-09):
 * the next sign-in registers a new device, and a device makes its key pairs when it joins a vault (UC-10 step 4), so
 * nothing is lost and no key that was sealed to the signed-out device stays behind. The vault's keys go too: the next
 * sign-in unlocks the vault again with its passphrase (UC-10). Closing the account (UC-08) and a session found ended
 * (UC-05) remove the same list.
 */
export const SIGN_OUT_SECRETS: readonly string[] = [
  DEVICE_SESSION_SECRET,
  DEVICE_KEYS_SECRET,
  VAULT_KEYS_SECRET,
  AGENT_KEYS_SECRET,
  KEY_REPLACEMENT_SECRET,
  PENDING_CHALLENGE_SECRET,
];

/**
 * What became of the device's session on the server: `ended` by this sign-out or before it; `not-ended` when the
 * server could not be reached or could not end it (AF-02), so it ends when its renewal token expires or when another
 * device removes this one (UC-14); `none` when the device held no session.
 */
export type ServerSessionOutcome = 'ended' | 'not-ended' | 'none';

export interface SignOutResult {
  serverSession: ServerSessionOutcome;
}

export interface SignOutOptions extends DeviceData {
  /** The device's secure storage, where its session and its keys are. */
  storage: SecureStorage;
  /**
   * Ends the device's session on the server with its access token (AccountsClient.signOut); null when the device has
   * no server to reach.
   */
  endSession: (() => Promise<void>) | null;
  /** The changes waiting to upload; none until sync exists. */
  pendingUploads?: PendingUploads;
  /** Told once everything is removed, so whatever was read from the removed secrets is forgotten too. */
  onSignedOut?: () => void;
}

/** What a device holds for its account beyond the sign-in secrets, which signing out and closing remove too. */
export interface DeviceData {
  /** Further secrets to remove, by their names in secure storage, beyond SIGN_OUT_SECRETS: drive tokens, later. */
  secrets?: readonly string[];
  /** Further local data to remove: the account details kept for the account screen, the cached vault, later. */
  localData?: readonly (() => Promise<void>)[];
}

/**
 * Removes everything the device holds for its account from `storage` and its local data (UC-06 step 3, UC-08 step 5):
 * its session, its keys and the vault's keys (SIGN_OUT_SECRETS), the further `secrets`, then each of `localData`.
 * Secrets of other features stay, and so does the vault folder of an installed app.
 */
export async function removeDeviceData(storage: SecureStorage, { secrets = [], localData = [] }: DeviceData = {}) {
  for (const name of [...SIGN_OUT_SECRETS, ...secrets]) {
    await storage.delete(name);
  }
  for (const remove of localData) {
    await remove();
  }
}

/** The server could not end the session: unreachable, slow, refusing or answering something unexpected (AF-02). */
function serverFailed(error: unknown): boolean {
  return (
    error instanceof RemoteUnavailableError ||
    error instanceof RemoteTimeoutError ||
    error instanceof TooManyAttemptsError ||
    error instanceof RemoteRefusedError ||
    error instanceof RemoteBadResponseError ||
    error instanceof InvalidServerAddressError
  );
}

/** The session had already ended: its access token refused, or found ended or gone when it was renewed. */
function alreadyEnded(error: unknown): boolean {
  return (
    error instanceof RemoteUnauthorizedError || error instanceof SessionEndedError || error instanceof NotSignedInError
  );
}

/**
 * Signing this device out (UC-06), the same in the app and the CLI: unless the User chose to discard them, changes
 * waiting to upload stop it (AF-01); otherwise the server ends the device session (step 2), and then the device
 * removes its tokens, its keys and whatever else it holds for the account (step 3). The device removes them whatever
 * the server answered: offline, it signs out all the same and the server's session is left to expire (AF-02). The
 * vault folder of an installed app is left in place.
 */
export class SignOut {
  private readonly pendingUploads: PendingUploads;

  constructor(private readonly options: SignOutOptions) {
    this.pendingUploads = options.pendingUploads ?? noPendingUploads;
  }

  /** How many changes are waiting to upload: signing out warns about them (step 1). */
  pendingChanges(): Promise<number> {
    return this.pendingUploads.count();
  }

  /**
   * Signs the device out. PendingChangesError, with nothing signed out, when changes are waiting and
   * `discardPendingChanges` is false (AF-01). A failure that is not the server's (secure storage refusing, say) fails
   * the sign-out and leaves the secrets where they were.
   */
  async signOut({ discardPendingChanges }: { discardPendingChanges: boolean }): Promise<SignOutResult> {
    if (!discardPendingChanges) {
      const count = await this.pendingChanges();
      if (count > 0) {
        throw new PendingChangesError(count);
      }
    }
    const session = await new DeviceSessionStore(this.options.storage).load();
    const serverSession = session === null ? 'none' : await this.endOnServer();
    await this.removeLocalData();
    this.options.onSignedOut?.();
    return { serverSession };
  }

  private async endOnServer(): Promise<ServerSessionOutcome> {
    if (this.options.endSession === null) {
      return 'not-ended';
    }
    try {
      await this.options.endSession();
      return 'ended';
    } catch (error) {
      if (alreadyEnded(error)) {
        return 'ended';
      }
      if (serverFailed(error)) {
        return 'not-ended';
      }
      throw error;
    }
  }

  private removeLocalData(): Promise<void> {
    return removeDeviceData(this.options.storage, this.options);
  }
}
