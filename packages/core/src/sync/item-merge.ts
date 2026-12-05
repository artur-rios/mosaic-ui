import { mergeFields, readFieldRecord, writeFieldRecord } from './field-merge';
import type { ItemPlaintext } from './item-envelope';
import { mergeText, type MergeLabels } from './three-way-merge';

/**
 * How an item merges when two devices changed it (FR-SY-04, UC-15 AF-01): a note's text three-way against the last
 * version both had, a record field by field, and anything else, a file above all, by keeping both, the local one as a
 * conflict copy that the User resolves (UC-16).
 */
export type MergeStrategy = 'three-way' | 'fields' | 'conflict-copy';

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
export const BUILT_IN_ITEM_KINDS: ItemKinds = itemKinds({ note: 'three-way', record: 'fields', file: 'conflict-copy' });

export type ItemMerge =
  | { outcome: 'merged'; item: ItemPlaintext; conflicted: boolean }
  /** Both versions are kept: the other device's as the item, this device's as a conflict copy (UC-16). */
  | { outcome: 'conflict-copy' };

const DECODER = new TextDecoder();
const ENCODER = new TextEncoder();

/** The name both sides end with: the one a side changed, this device's when both did. */
function mergedName(base: ItemPlaintext | null, ours: ItemPlaintext, theirs: ItemPlaintext): string {
  return base !== null && ours.name === base.name ? theirs.name : ours.name;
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
    case 'conflict-copy':
      return { outcome: 'conflict-copy' };
  }
}
