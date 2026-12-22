import {
  DeviceSessions,
  DeviceSessionStore,
  MosaicError,
  removeDeviceData,
  type DeviceSession,
  type SecureStorage,
} from '@mosaic/core';

import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { forgetAccount } from './account-data';

/** `mosaic session renew --json`'s shape: kept within a major version (NFR-24). No token is in it. */
export interface RenewSessionReport {
  accountId: string;
  deviceId: string;
  accessTokenExpiresAt: string;
  /** Until when the session works unused: every renewal moves it on. */
  renewalTokenExpiresAt: string;
}

type Warn = (code: string, message: string) => void;

/**
 * The device session kept in `storage`, renewed with `renew` (UC-05). Once a renewal finds it ended, the CLI removes
 * everything it holds for the account, as signing out does: its session, its keys and the account details kept in the
 * data folder. A session ends so when the account was closed from another device (UC-08 step 5), or this device was
 * removed; the next command asks to sign in, and the sign-in makes new keys.
 */
export function deviceSessionsIn(
  services: Services,
  storage: SecureStorage,
  renew: (renewalToken: string) => Promise<DeviceSession>,
): DeviceSessions {
  return new DeviceSessions({
    store: new DeviceSessionStore(storage),
    renew,
    forget: () => removeDeviceData(storage, { localData: [() => forgetAccount(services)] }),
  });
}

/**
 * The device session kept in the keychain, as the commands that reach the server use it (UC-05): their access
 * token, renewed with the stored renewal token when it is about to expire or the server refuses it, the renewed
 * session stored in place of the old one. A session that has ended is removed, with the keys and the account details,
 * so the next command asks to sign in.
 * One CLI process renews once at a time.
 */
export async function openDeviceSessions(services: Services, warn: Warn): Promise<DeviceSessions> {
  if (services.sessions === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to renew its session with: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const accounts = services.sessions;
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  return deviceSessionsIn(services, storage, (renewalToken) => accounts().renewSession(renewalToken));
}

/**
 * `mosaic session renew` (UC-05): renews the stored session now, whatever its access token's expiry. The commands
 * that reach the server renew it themselves as they need; this one is for a scheduled job that keeps an idle CLI
 * signed in, and says until when the session works. Nothing secret is reported.
 */
export async function renewSession(services: Services, warn: Warn): Promise<RenewSessionReport> {
  const renewed = await (await openDeviceSessions(services, warn)).renew();
  return {
    accountId: renewed.accountId,
    deviceId: renewed.deviceId,
    accessTokenExpiresAt: renewed.accessTokenExpiresAt,
    renewalTokenExpiresAt: renewed.renewalTokenExpiresAt,
  };
}

export function formatRenewSession(report: RenewSessionReport): string {
  return `Renewed the session of device ${report.deviceId} in account ${report.accountId}.\nIt works until ${report.renewalTokenExpiresAt}, renewed as it is used.`;
}
