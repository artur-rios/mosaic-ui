import {
  KEEPING_SETTING,
  keepingOfExistingInstall,
  parseKeeping,
  serializeKeeping,
  type Keeping,
  type SecureStorage,
} from '@mosaic/core';

import type { PreferenceStorage } from '../stores/theme-store';

export interface KeepingAtStartOptions {
  /** Where the answer is kept: the app's preferences (localStorage), read before the app is composed. */
  preferences: PreferenceStorage;
  /** The device's secure storage, where an existing install's session or keys are. */
  secureStorage: () => Promise<SecureStorage>;
  /** The build's server, which an existing install keeps the vault through. */
  serverUrl: string | null;
}

/**
 * How this device keeps the vault, as the app opens (UC-54): the answer kept; or, on a device that holds a vault or a
 * session from before the question was asked, the build's server (or the device, for a device-only vault), kept now so
 * it is never asked; null when the app opens with no vault on the device, which is asked.
 */
export async function keepingAtStart({
  preferences,
  secureStorage,
  serverUrl,
}: KeepingAtStartOptions): Promise<Keeping | null> {
  const kept = parseKeeping(preferences.getItem(KEEPING_SETTING));
  if (kept !== null) {
    return kept;
  }
  const storage = await secureStorage().catch(() => null);
  const existing = storage === null ? null : await keepingOfExistingInstall(storage, serverUrl);
  if (existing !== null) {
    keepKeeping(preferences, existing);
  }
  return existing;
}

/** Keeps the answer among the device's preferences: a setting of this device, never synced. */
export function keepKeeping(preferences: PreferenceStorage, keeping: Keeping): void {
  preferences.setItem(KEEPING_SETTING, serializeKeeping(keeping));
}
