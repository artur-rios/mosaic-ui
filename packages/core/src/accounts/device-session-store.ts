import type { SecureStorage } from '../platform/secure-storage';
import type { DeviceSession } from './accounts-client';

/** The name the device session is kept under in secure storage. */
export const DEVICE_SESSION_SECRET = 'mosaic.device-session';

/**
 * The device's session (FR-AC-09), kept in secure storage (the OS keychain, or the browser's wrapped store) and
 * never anywhere else: its tokens are what the device signs in with.
 */
export class DeviceSessionStore {
  /**
   * `name` is where it is kept in secure storage: the device's session by default, or, while the vault moves to another
   * server (UC-55), the session there, until the move ends.
   */
  constructor(
    private readonly storage: SecureStorage,
    private readonly name: string = DEVICE_SESSION_SECRET,
  ) {}

  /** The stored session, or null when the device is not signed in or what is stored is not a session. */
  async load(): Promise<DeviceSession | null> {
    const stored = await this.storage.get(this.name);
    if (stored === null) {
      return null;
    }
    try {
      const session = JSON.parse(stored) as Partial<DeviceSession>;
      const fields: (keyof DeviceSession)[] = [
        'accountId',
        'deviceId',
        'accessToken',
        'accessTokenExpiresAt',
        'renewalToken',
        'renewalTokenExpiresAt',
      ];
      return fields.every((field) => typeof session[field] === 'string') ? (session as DeviceSession) : null;
    } catch {
      return null;
    }
  }

  save(session: DeviceSession): Promise<void> {
    return this.storage.set(this.name, JSON.stringify(session));
  }

  async clear(): Promise<void> {
    await this.storage.delete(this.name);
  }
}
