import { HISTORY_ENTRY_KIND, readHistoryEntry } from '../history/history-records';
import type { LocalItem } from '../sync/sync-items';
import { COMMENT_KIND, readCommentRecord } from './comment-records';
import { WORK_ITEM_KIND } from './project-records';
import { readWorkItemRecord } from './work-item-records';

// An issue's comments (UC-64) and history entries (UC-61, its own and its comments') are encrypted with the content key
// of the issue's project (FR-VK-15), so an agent device receives them only while the issue is in one of its projects
// (FR-SY-22). An issue moved to another project (UC-62) is re-encrypted with that project's key at once; its records
// follow it on the first full device that syncs after the move, the moving device itself when it is a full device (the
// owner's decision of 2026-12-12). Only their encryption changes: their content stays as it was, so no history entry is
// recorded for it, and an entry's own signature still holds. An agent device never does it: it may not hold both keys,
// and it changes no comment another device wrote. Each sync looks for every record held under another key than its
// issue's, rather than for the move itself, so one missed or cut short is caught by the next, and one made after a
// later move goes under the latest project's key.

/** A record to re-encrypt: the item, and the content key of its issue's project. */
export interface MovedIssueRecord {
  itemId: string;
  contentKeyId: string;
}

/** The issue a comment or a history entry belongs to: the comment's issue, or the entry's (its item, or its comment's). */
function issueOf(item: LocalItem): string | null {
  if (item.kind === COMMENT_KIND) {
    return readCommentRecord(item.body)?.workItem ?? null;
  }
  if (item.kind === HISTORY_ENTRY_KIND) {
    const entry = readHistoryEntry(item.itemId, item.body);
    return entry === null ? null : (entry.workItem ?? entry.item);
  }
  return null;
}

/**
 * The comments and history entries among `records` held under another content key than their issue's, among
 * `workItems`, each with its issue's key. Left alone: a record in the Trash or on its way to a permanent deletion, one
 * whose last download was rejected (it is not this device's to send again), one of an issue this device does not hold or
 * that waits to be deleted permanently, and every task's.
 */
export function movedIssueRecords(workItems: readonly LocalItem[], records: readonly LocalItem[]): MovedIssueRecord[] {
  const issueKeys = new Map<string, string>();
  for (const item of workItems) {
    if (item.kind === WORK_ITEM_KIND && item.deleting !== true && readWorkItemRecord(item.body)?.kind === 'Issue') {
      issueKeys.set(item.itemId, item.contentKeyId);
    }
  }
  const moved: MovedIssueRecord[] = [];
  for (const item of records) {
    if (item.trashedAt !== null || item.deleting === true || item.rejection !== null) {
      continue;
    }
    const issueId = issueOf(item);
    const contentKeyId = issueId === null ? undefined : issueKeys.get(issueId);
    if (contentKeyId !== undefined && contentKeyId !== item.contentKeyId) {
      moved.push({ itemId: item.itemId, contentKeyId });
    }
  }
  return moved;
}
