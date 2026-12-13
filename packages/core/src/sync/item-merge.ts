import { EVENT_KIND } from '../calendar/event-records';
import { SUBSCRIPTION_KIND } from '../calendar/subscription-records';
import { sameBytes } from '../encoding';
import { HISTORY_ENTRY_KIND } from '../history/history-records';
import { DRAWING_KIND } from '../notes/drawings';
import { PIN_KIND } from '../notes/pins';
import { POMODORO_SETTINGS_KIND } from '../pomodoro/pomodoro-settings';
import { POMODORO_SESSION_KIND } from '../pomodoro/session-records';
import { COMMENT_KIND } from '../projects/comment-records';
import {
  BOARD_COLUMN_KIND,
  ISSUE_COUNTER_KIND,
  MILESTONE_KIND,
  PROJECT_KIND,
  VIEW_KIND,
  WORK_ITEM_KIND,
} from '../projects/project-records';
import { mergeFields, readFieldRecord, writeFieldRecord } from './field-merge';
import type { ItemPlaintext } from './item-envelope';
import { mergeText } from './three-way-merge';

/**
 * How an item merges when two devices changed it (FR-SY-04, UC-15 AF-01): a note's text three-way against the last
 * version both had, a record field by field, an item that is only its name (a folder, UC-20) by its name, and anything
 * else, a file above all, by keeping both, the other device's as a conflict copy that the User resolves (UC-16).
 */
export type MergeStrategy = 'three-way' | 'fields' | 'name' | 'conflict-copy';

/** The strategy of each item kind; a kind it does not know keeps both versions, which loses nothing. */
export interface ItemKinds {
  strategyOf(kind: string): MergeStrategy;
}

export function itemKinds(strategies: Readonly<Record<string, MergeStrategy>>): ItemKinds {
  return {
    strategyOf: (kind) => (Object.hasOwn(strategies, kind) ? (strategies[kind] ?? 'conflict-copy') : 'conflict-copy'),
  };
}

/** The kinds sync knows today: the features that add kinds (notes, records, files) name their strategy here. */
export const BUILT_IN_ITEM_KINDS: ItemKinds = itemKinds({
  note: 'three-way',
  record: 'fields',
  // A note's pin (UC-24): a record.
  [PIN_KIND]: 'fields',
  // A project's records (UC-28): records too. The issue counter is numbered only by conditional upload (FR-SY-23).
  [PROJECT_KIND]: 'fields',
  [BOARD_COLUMN_KIND]: 'fields',
  [VIEW_KIND]: 'fields',
  [ISSUE_COUNTER_KIND]: 'fields',
  // A work item (UC-32): a record, its lists' entries each a field of their own.
  [WORK_ITEM_KIND]: 'fields',
  // A milestone of an issue project (UC-65): a record.
  [MILESTONE_KIND]: 'fields',
  // A comment on an issue (UC-64): a record, its deletion written to win every merge (comment-records.ts).
  [COMMENT_KIND]: 'fields',
  // An event of the calendar (UC-41): a record, its reminders and its occurrences' exceptions each a field of their own.
  [EVENT_KIND]: 'fields',
  // A calendar subscription (UC-43): a record; its events are each device's own cache, never synced.
  [SUBSCRIPTION_KIND]: 'fields',
  // A Pomodoro session (UC-45): a record; two running at once after an offline start are settled by PomodoroSessions.
  [POMODORO_SESSION_KIND]: 'fields',
  // The vault's Pomodoro settings (UC-49): one record, each value a field of its own.
  [POMODORO_SETTINGS_KIND]: 'fields',
  folder: 'name',
  attachment: 'conflict-copy',
  // A drawing changed on both sides is kept twice (FR-SY-07): Excalidraw's JSON has no lines to merge.
  [DRAWING_KIND]: 'conflict-copy',
});

/**
 * The kinds whose removal deletes them at once (UC-44, the owner's decision of 2026-12-10): a calendar subscription, and
 * a history entry, removed after 1 year or with its item (UC-69 AF-03, FR-HI-05). It goes to no Trash, only through it
 * on the way to its permanent deletion (UC-52), and its removal wins over a change another device made to it and had not
 * synced (no FR-SY-27, no FR-SY-28), a history entry's re-encryption under a moved item's key included: it stays gone
 * everywhere. A device that finds one in the Trash, removed elsewhere while its deletion is on its way, takes it as
 * removed.
 */
export const REMOVED_AT_ONCE_KINDS: ReadonlySet<string> = new Set([SUBSCRIPTION_KIND, HISTORY_ENTRY_KIND]);

export type ItemMerge =
  | { outcome: 'merged'; item: ItemPlaintext }
  /**
   * Both versions are kept (FR-SY-05, FR-SY-07): this device's in the item, under `name`, and the other device's beside it
   * as a conflict copy (UC-16). A note's same lines changed on both sides, a file changed on both, a body the strategy
   * cannot read, or a kind changed.
   */
  | { outcome: 'conflict-copy'; name: string };

const DECODER = new TextDecoder();
const ENCODER = new TextEncoder();

/**
 * The name both sides end with: the one a side changed (a rename or a move, UC-20). When both changed it, or the base is
 * unknown, the name that sorts first in code units, whichever device merges: every device settles on it, and the items
 * of a folder renamed two ways at once all take the same of the two, so the folder stays whole.
 */
function mergedName(base: ItemPlaintext | null, ours: ItemPlaintext, theirs: ItemPlaintext): string {
  if (base !== null && ours.name === base.name) {
    return theirs.name;
  }
  if (base !== null && theirs.name === base.name) {
    return ours.name;
  }
  return ours.name < theirs.name ? ours.name : theirs.name;
}

/** Merges this device's version `ours` with the other device's `theirs`, both changed from `base` (null: unknown). */
export function mergeItems(
  strategy: MergeStrategy,
  base: ItemPlaintext | null,
  ours: ItemPlaintext,
  theirs: ItemPlaintext,
): ItemMerge {
  if (ours.kind !== theirs.kind) {
    return { outcome: 'conflict-copy', name: ours.name };
  }
  const name = mergedName(base, ours, theirs);
  switch (strategy) {
    case 'three-way': {
      const merged = mergeText(
        base === null ? '' : DECODER.decode(base.body),
        DECODER.decode(ours.body),
        DECODER.decode(theirs.body),
      );
      return merged === null
        ? { outcome: 'conflict-copy', name }
        : { outcome: 'merged', item: { kind: ours.kind, name, body: ENCODER.encode(merged) } };
    }
    case 'fields': {
      const mine = readFieldRecord(ours.body);
      const other = readFieldRecord(theirs.body);
      if (mine === null || other === null) {
        return { outcome: 'conflict-copy', name };
      }
      return {
        outcome: 'merged',
        item: { kind: ours.kind, name, body: writeFieldRecord(mergeFields(mine, other)) },
      };
    }
    case 'name':
      return { outcome: 'merged', item: { kind: ours.kind, name, body: ours.body } };
    case 'conflict-copy':
      // The same bytes on both sides (one side only renamed it, or put it in the Trash): one file, nothing to keep twice.
      return sameBytes(ours.body, theirs.body)
        ? { outcome: 'merged', item: { kind: ours.kind, name, body: ours.body } }
        : { outcome: 'conflict-copy', name };
  }
}

function sameTime(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/** What a side holds of an item for `mergeTrashedAt`: whether it is in the Trash, its name and its body. */
export interface TrashSide {
  trashedAt: Date | null;
  name: string;
  body: Uint8Array;
}

/** The merge base for `mergeTrashedAt`; its body null when it is not kept (a file's, whose base keeps its name only). */
export interface TrashBase {
  trashedAt: Date | null;
  name: string;
  body: Uint8Array | null;
}

/**
 * The side whose deletion the other side's change overrules (UC-50), or null: one side put the item in the Trash and
 * the other, keeping it out, changed its name or its body since `base` (other bytes, not the same ones saved again;
 * without the base's body, other bytes than the deleted ones). A change wins over a deletion: someone was still working
 * on it, deleting it again is one action, and nothing goes to the Trash behind the back of whoever was writing in it.
 */
export function overruledDeletion(
  base: TrashBase | undefined,
  ours: TrashSide,
  theirs: TrashSide,
): 'ours' | 'theirs' | null {
  if (base?.trashedAt !== null) {
    return null;
  }
  const deleted = (side: TrashSide) => side.trashedAt !== null;
  const kept = (side: TrashSide, deleter: TrashSide) =>
    side.trashedAt === null && (side.name !== base.name || !sameBytes(side.body, base.body ?? deleter.body));
  if (deleted(ours) && kept(theirs, ours)) {
    return 'ours';
  }
  return deleted(theirs) && kept(ours, theirs) ? 'theirs' : null;
}

/**
 * Whether an item both sides changed ends in the Trash, and since when (UC-50). A change wins over a deletion
 * (`overruledDeletion`): the item is out of the Trash. Otherwise the side that changed whether it is in the Trash wins,
 * as a name does, so a restoring (UC-51) is not undone by a rename made in the Trash. When both put it there, or `base`
 * is unknown (undefined), the Trash wins, at the later time.
 */
export function mergeTrashedAt(base: TrashBase | undefined, ours: TrashSide, theirs: TrashSide): Date | null {
  if (sameTime(ours.trashedAt, theirs.trashedAt)) {
    return ours.trashedAt;
  }
  if (overruledDeletion(base, ours, theirs) !== null) {
    return null;
  }
  if (base !== undefined) {
    if (sameTime(ours.trashedAt, base.trashedAt)) {
      return theirs.trashedAt;
    }
    if (sameTime(theirs.trashedAt, base.trashedAt)) {
      return ours.trashedAt;
    }
  }
  if (ours.trashedAt === null || theirs.trashedAt === null) {
    return ours.trashedAt ?? theirs.trashedAt;
  }
  return ours.trashedAt.getTime() >= theirs.trashedAt.getTime() ? ours.trashedAt : theirs.trashedAt;
}
