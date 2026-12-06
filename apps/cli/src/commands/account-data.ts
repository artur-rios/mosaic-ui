import { RecordStoreAccountCache, RecordStoreSyncItems } from '@mosaic/core';

import type { Services } from '../services';

/**
 * Removes the account details and the vault's sync records kept in the data folder (UC-06, UC-15); a folder that cannot be
 * used kept none.
 */
export async function forgetAccount(services: Services): Promise<void> {
  let folder;
  try {
    folder = await services.openDataFolder();
  } catch {
    return;
  }
  try {
    await new RecordStoreAccountCache(folder.store).clear();
    // The vault's files stay in the data folder, as the installed apps' vault folder stays (FR-DV-04).
    await new RecordStoreSyncItems(folder.store, { vault: folder.vault, trash: folder.trash }).clear();
  } finally {
    folder.close();
  }
}
