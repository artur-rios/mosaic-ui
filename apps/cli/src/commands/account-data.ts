import { RecordStoreAccountCache, RecordStoreCalendarFeeds, RecordStoreSyncItems } from '@mosaic/core';

import type { Services } from '../services';

/**
 * Removes the account details, the vault's sync records and the subscribed calendars' feeds kept in the data folder
 * (UC-06, UC-15, UC-43); a folder that cannot be used kept none.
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
    await new RecordStoreCalendarFeeds(folder.store).clear();
  } finally {
    folder.close();
  }
}
