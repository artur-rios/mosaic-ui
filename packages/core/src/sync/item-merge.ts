import { sameBytes } from '../encoding';
import { DRAWING_KIND } from '../notes/drawings';
import { PIN_KIND } from '../notes/pins';
import { mergeFields, readFieldRecord, writeFieldRecord } from './field-merge';
import type { ItemPlaintext } from './item-envelope';
import { mergeText, type MergeLabels } from './three-way-merge';

/**
 * How an item merges when two devices changed it (FR-SY-04, UC-15 AF-01): a note's text three-way against the last
 * version both had, a record field by field, an item that is only its name (a folder, UC-20) by its name, and anything
 * else, a file above all, by keeping both, the local one as a conflict copy that the User resolves (UC-16).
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
  folder: 'name',
  attachment: 'conflict-copy',
  // A drawing changed on both sides is kept twice (FR-SY-07): Excalidraw's JSON has no lines to merge.
  [DRAWING_KIND]: 'conflict-copy',
});

export type ItemMerge =
  | { outcome: 'merged'; item: ItemPlaintext; conflicted: boolean }
  /** Both versions are kept: the other device's as the item, this device's as a conflict copy (UC-16). */
  | { outcome: 'conflict-copy' };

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
  labels?: MergeLabels,
): ItemMerge {
  if (ours.kind !== theirs.kind) {
    return { outcome: 'conflict-copy' };
  }
  const name = mergedName(base, ours, theirs);
  switch (strategy) {
    case 'three-way': {
      const merged = mergeText(
        base === null ? '' : DECODER.decode(base.body),
        DECODER.decode(ours.body),
        DECODER.decode(theirs.body),
        labels,
      );
      return {
        outcome: 'merged',
        item: { kind: ours.kind, name, body: ENCODER.encode(merged.text) },
        conflicted: merged.conflicted,
      };
    }
    case 'fields': {
      const mine = readFieldRecord(ours.body);
      const other = readFieldRecord(theirs.body);
      if (mine === null || other === null) {
        return { outcome: 'conflict-copy' };
      }
      return {
        outcome: 'merged',
        item: { kind: ours.kind, name, body: writeFieldRecord(mergeFields(mine, other)) },
        conflicted: false,
      };
    }
    case 'name':
      return { outcome: 'merged', item: { kind: ours.kind, name, body: ours.body }, conflicted: false };
    case 'conflict-copy':
      // The same bytes on both sides (one side only renamed it, or put it in the Trash): one file, nothing to keep twice.
      return sameBytes(ours.body, theirs.body)
        ? { outcome: 'merged', item: { kind: ours.kind, name, body: ours.body }, conflicted: false }
        : { outcome: 'conflict-copy' };
  }
}

function sameTime(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/**
 * Whether an item both sides changed ends in the Trash, and since when (UC-50): as its name merges, the side that changed
 * it from `base` wins (`base` is undefined when unknown), so an edit on one device and a deletion on the other end with
 * the item in the Trash, the edit in it, and a restoring (UC-51) is not undone by a change made to the item while it was
 * in the Trash. When both changed it, or the base is unknown, the Trash wins, at the later time: nothing is lost, since
 * the item can still be restored.
 */
export function mergeTrashedAt(base: Date | null | undefined, ours: Date | null, theirs: Date | null): Date | null {
  if (sameTime(ours, theirs)) {
    return ours;
  }
  if (base !== undefined) {
    if (sameTime(ours, base)) {
      return theirs;
    }
    if (sameTime(theirs, base)) {
      return ours;
    }
  }
  if (ours === null || theirs === null) {
    return ours ?? theirs;
  }
  return ours.getTime() >= theirs.getTime() ? ours : theirs;
}
