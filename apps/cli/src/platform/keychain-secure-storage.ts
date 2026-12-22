import type { SecureStorage } from '@mosaic/core';

import { SecureStorageUnavailableError } from './errors';
import type { KeyringAddon, KeyringEntry, KeyringEntryOptions } from './keyring-addon';

/** The keychain service the CLI's secrets are filed under: its own, apart from the desktop app's. */
export const KEYCHAIN_SERVICE = 'mosaic-cli';

// On Linux, @napi-rs/keyring falls back from the Secret Service to the kernel keyring, which forgets its keys when
// the user logs out or the machine restarts: a device that lost its keys has to pair again. The CLI asks for the
// Secret Service alone, and where there is none it says so (FR-CL-07).
const ENTRY_OPTIONS: KeyringEntryOptions = { linux: { store: 'secret-service' } };

const UNAVAILABLE = 'The system keychain cannot be reached.';

/** The CLI's secrets in the OS keychain: Windows Credential Manager, the Secret Service on Linux. */
export class KeychainSecureStorage implements SecureStorage {
  constructor(private readonly addon: KeyringAddon) {}

  get(name: string): Promise<string | null> {
    return this.use(name, (entry) => entry.getPassword());
  }

  set(name: string, secret: string): Promise<void> {
    return this.use(name, (entry) => entry.setPassword(secret));
  }

  delete(name: string): Promise<boolean> {
    return this.use(name, (entry) => entry.deleteCredential());
  }

  private async use<T>(name: string, work: (entry: KeyringEntry) => Promise<T>): Promise<T> {
    try {
      return await work(new this.addon.AsyncEntry(KEYCHAIN_SERVICE, name, ENTRY_OPTIONS));
    } catch (error) {
      throw new SecureStorageUnavailableError(UNAVAILABLE, { cause: error });
    }
  }
}

/** Whether the keychain answers: reading an entry nobody wrote succeeds only where there is one. */
export async function probeKeychain(addon: KeyringAddon): Promise<boolean> {
  try {
    await new KeychainSecureStorage(addon).get('.probe');
    return true;
  } catch {
    return false;
  }
}
