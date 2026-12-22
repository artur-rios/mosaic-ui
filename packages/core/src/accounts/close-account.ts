import type { SecureStorage } from '../platform/secure-storage';
import type { CloseAccountResult, CloseReauthentication } from './accounts-client';
import { removeDeviceData, type DeviceData } from './sign-out';

export interface CloseAccountOptions extends DeviceData {
  /** The device's secure storage, where its session and its keys are. */
  storage: SecureStorage;
  /** Closes the account on the server with the device's access token (AccountsClient.closeAccount). */
  close: (reauth: CloseReauthentication) => Promise<CloseAccountResult>;
  /** Told once everything is removed, so whatever was read from the removed secrets is forgotten too. */
  onClosed?: () => void;
}

/**
 * Closing the account from this device (UC-08), the same in the app and the CLI: the server re-authenticates the User
 * and deletes the account (steps 2-4); once it has, this device removes its secrets and its local data as signing out
 * does (step 5), its vault folder left as plain files. A challenge is answered to the caller, to send its code back; a
 * failure (AF-01, AF-03, AF-04) is thrown with nothing removed, on the server or here.
 */
export class CloseAccount {
  constructor(private readonly options: CloseAccountOptions) {}

  async close(reauth: CloseReauthentication): Promise<CloseAccountResult> {
    const result = await this.options.close(reauth);
    if (result.kind === 'closed') {
      await removeDeviceData(this.options.storage, this.options);
      this.options.onClosed?.();
    }
    return result;
  }
}
