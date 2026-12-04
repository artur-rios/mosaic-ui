import type { SecureStorage } from '@mosaic/core';

import { SecureStorageUnavailableError } from './errors';
import { KeychainSecureStorage, probeKeychain } from './keychain-secure-storage';
import { KeyFileSecureStorage } from './key-file-secure-storage';
import type { KeyringAddon } from './keyring-addon';

/** Whether the keychain answers, or its add-on could not even be loaded beside the executable. */
export type KeychainStatus = 'available' | 'unavailable' | 'not-loaded';
export type SecureStorageBackend = 'keychain' | 'key-file' | 'none';

export interface SecureStorageChoice {
  keychain: KeychainStatus;
  backend: SecureStorageBackend;
  storage: SecureStorage | null;
}

export interface SecureStorageOptions {
  loadAddon: () => Promise<KeyringAddon>;
  keyFilePath: string;
  /** The user opted in to a key file where there is no keychain (MOSAIC_CLI_KEY_FILE=1). */
  allowKeyFile: boolean;
  warn: (code: string, message: string) => void;
}

/** The environment variable that opts in to the key file. */
export const KEY_FILE_OPT_IN = 'MOSAIC_CLI_KEY_FILE';

/**
 * Where the CLI keeps its secrets (FR-CL-07, UC-70 AF-01): the system keychain when there is one; otherwise a key
 * file, only when the user opted in, with a warning that it is weaker; otherwise nowhere, and commands that need a
 * secret stop and say how to opt in.
 */
export async function chooseSecureStorage(options: SecureStorageOptions): Promise<SecureStorageChoice> {
  let keychain: KeychainStatus = 'not-loaded';
  try {
    const addon = await options.loadAddon();
    if (await probeKeychain(addon)) {
      return { keychain: 'available', backend: 'keychain', storage: new KeychainSecureStorage(addon) };
    }
    keychain = 'unavailable';
  } catch {
    // The add-on did not load: the same as no keychain, reported apart so a broken install shows.
  }
  if (!options.allowKeyFile) {
    return { keychain, backend: 'none', storage: null };
  }
  const storage = await KeyFileSecureStorage.open(options.keyFilePath);
  options.warn(
    'key-file',
    `There is no system keychain: keys are kept in ${options.keyFilePath}, readable only by you. A key file is weaker than a keychain.`,
  );
  return { keychain, backend: 'key-file', storage };
}

/** The chosen storage, or the error that tells the user how to opt in to a key file. */
export function requireSecureStorage(choice: SecureStorageChoice): SecureStorage {
  if (choice.storage === null) {
    throw new SecureStorageUnavailableError(
      `There is no system keychain. To keep the keys in a file readable only by you, which is weaker, set ${KEY_FILE_OPT_IN}=1.`,
    );
  }
  return choice.storage;
}
