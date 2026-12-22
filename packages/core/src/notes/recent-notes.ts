import type { VaultStore } from '../storage/vault-store';
import { isNotePath, noteTitle } from './entry-names';
import { isShownPath } from './organize';

/** How many recent notes the Today dashboard lists (UC-38 step 4, FR-TD-07). */
export const RECENT_NOTES = 8;

/** A note among the recent ones (UC-38): its item, where it is, its title, and when it last changed on any device. */
export interface RecentNote {
  itemId: string;
  path: string;
  title: string;
  changedAt: Date;
}

/** A file of the vault folder that is an item, with when it last changed (RecordStoreSyncItems.fileChanges). */
export interface FileChange {
  path: string;
  itemId: string;
  changedAt: Date;
}

/**
 * The notes changed most recently, newest first, at most `limit` (UC-38): of the vault folder's `files`, the notes
 * there now, hidden ones and those of `pinned` (by item) left out, by the time each last changed on any device, the
 * same on every device, then by path. A file another app removed is not among them.
 */
export async function recentNotes(
  files: readonly FileChange[],
  pinned: ReadonlySet<string>,
  vault: VaultStore,
  limit: number,
): Promise<RecentNote[]> {
  const candidates = files
    .filter(({ path, itemId }) => isNotePath(path) && isShownPath(path) && !pinned.has(itemId))
    .sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime() || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const notes: RecentNote[] = [];
  for (const { path, itemId, changedAt } of candidates) {
    if (notes.length >= limit) {
      break;
    }
    if ((await vault.stat(path)) !== null) {
      notes.push({ itemId, path, title: noteTitle(path), changedAt });
    }
  }
  return notes;
}
