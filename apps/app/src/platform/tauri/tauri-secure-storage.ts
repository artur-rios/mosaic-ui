import type { SecureStorage } from '@mosaic/core';

import { SecureStorageFailedError, SecureStorageUnavailableError } from '../errors';
import type { Invoke } from './invoke';

/**
 * The OS keychain of the installed apps (Technology Stack Document §3.1): Windows Credential Manager, the Linux
 * Secret Service and the Android Keystore, through Mosaic's own commands `secure_get`, `secure_set` and
 * `secure_delete` (src-tauri, over keyring-core). They answer a failure as a code: `unavailable` when the system
 * has no keychain (Linux without a Secret Service), which the app says rather than keeping a key in plain text.
 */
export class TauriSecureStorage implements SecureStorage {
  constructor(private readonly invoke: Invoke) {}

  async get(name: string): Promise<string | null> {
    return (await this.call('secure_get', { name })) as string | null;
  }

  async set(name: string, secret: string): Promise<void> {
    await this.call('secure_set', { name, secret });
  }

  async delete(name: string): Promise<boolean> {
    return (await this.call('secure_delete', { name })) as boolean;
  }

  private async call(command: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.invoke(command, args);
    } catch (error) {
      // The code alone: a keychain's message could quote what it was given.
      throw error === 'unavailable' ? new SecureStorageUnavailableError() : new SecureStorageFailedError();
    }
  }
}
