import { RecordStoreAccountCache } from '@mosaic/core';

import type { Services } from '../services';

/** Removes the account details kept in the data folder (UC-06); a folder that cannot be used kept none. */
export async function forgetAccount(services: Services): Promise<void> {
  let folder;
  try {
    folder = await services.openDataFolder();
  } catch {
    return;
  }
  try {
    await new RecordStoreAccountCache(folder.store).clear();
  } finally {
    folder.close();
  }
}
