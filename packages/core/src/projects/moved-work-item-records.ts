import { HISTORY_ENTRY_KIND, readHistoryEntry } from '../history/history-records';
import type { LocalItem } from '../sync/sync-items';
import { COMMENT_KIND, readCommentRecord } from './comment-records';
import { MILESTONE_KIND, WORK_ITEM_KIND } from './project-records';

// A work item's history entries (FR-HI-01), and an issue's comments (UC-64) and their entries, are encrypted with the
// content key of the work item's project (FR-VK-15), so an agent device receives them only while the work item is in
// one of its projects (FR-SY-22). A task or an issue moved to another project (FR-TK-08, UC-62) is re-encrypted with that
// project's key at once; its records follow it on the first full device that syncs after the move, the moving device
// itself when it is a full device (the owner's decision of 2026-12-12). Only their encryption changes: their content
// stays as it was, so no history entry is recorded for it, and an entry's own signature still holds. An agent device
// never does it: it may not hold both keys, and it uploads no comment or entry another device wrote (revision-check.ts
// rejects one it would). Each sync looks for every record held under another key than its work item's, rather than for
// the move itself, so one missed or cut short is caught by the next, and one made after a later move goes under the
// latest project's key.
//
// A milestone (UC-65) is a project's record too: moved with its issues when their project is deleted (UC-31), or restored
// into another issue project (UC-51 AF-05), it is re-encrypted with that project's key at once, and its history entries
// follow it here as a work item's do.

/** A record to re-encrypt: the item, and the content key of its work item's project. */
export interface MovedRecord {
  itemId: string;
  contentKeyId: string;
}

/**
 * The work item or milestone a comment or a history entry belongs to: the comment's issue, or the entry's item or its
 * comment's.
 */
function workItemOf(item: LocalItem): string | null {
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
 * The comments and history entries among `records` held under another content key than their work item's or milestone's,
 * among `workItems` (work items and milestones), each with that one's key. Left alone: a record in the Trash or on its way to a permanent deletion,
 * one whose last download was rejected (it is not this device's to send again), and one of a work item this device does
 * not hold or that waits to be deleted permanently. The entries of other items, projects and views, stay as they are.
 */
export function movedWorkItemRecords(workItems: readonly LocalItem[], records: readonly LocalItem[]): MovedRecord[] {
  const workItemKeys = new Map<string, string>();
  for (const item of workItems) {
    if ((item.kind === WORK_ITEM_KIND || item.kind === MILESTONE_KIND) && item.deleting !== true) {
      workItemKeys.set(item.itemId, item.contentKeyId);
    }
  }
  const moved: MovedRecord[] = [];
  for (const item of records) {
    if (item.trashedAt !== null || item.deleting === true || item.rejection !== null) {
      continue;
    }
    const workItemId = workItemOf(item);
    const contentKeyId = workItemId === null ? undefined : workItemKeys.get(workItemId);
    if (contentKeyId !== undefined && contentKeyId !== item.contentKeyId) {
      moved.push({ itemId: item.itemId, contentKeyId });
    }
  }
  return moved;
}
