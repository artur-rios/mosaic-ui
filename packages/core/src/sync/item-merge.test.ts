import { describe, expect, it } from 'vitest';

import { writeFieldRecord } from './field-merge';
import type { ItemPlaintext } from './item-envelope';
import { BUILT_IN_ITEM_KINDS, itemKinds, mergeItems } from './item-merge';

const TEXT = new TextEncoder();
const note = (name: string, text: string): ItemPlaintext => ({ kind: 'note', name, body: TEXT.encode(text) });
const read = (item: ItemPlaintext) => new TextDecoder().decode(item.body);

describe('mergeItems', () => {
  it('given the built-in kinds, when their strategies are asked, then notes merge three-way, records by field and files as copies', () => {
    expect(BUILT_IN_ITEM_KINDS.strategyOf('note')).toBe('three-way');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('record')).toBe('fields');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('file')).toBe('conflict-copy');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('drawing')).toBe('conflict-copy');
    expect(itemKinds({ drawing: 'three-way' }).strategyOf('drawing')).toBe('three-way');
  });

  it('given a note changed on both sides, when merged, then both changes are in it and the renamed name is kept', () => {
    const merged = mergeItems(
      'three-way',
      note('List', 'a\nb\nc\n'),
      note('List', 'A\nb\nc\n'),
      note('Groceries', 'a\nb\nC\n'),
    );

    expect(merged.outcome).toBe('merged');
    if (merged.outcome === 'merged') {
      expect(read(merged.item)).toBe('A\nb\nC\n');
      expect(merged.item.name).toBe('Groceries');
      expect(merged.conflicted).toBe(false);
    }
  });

  it('given a note with no merge base, when merged, then each side is merged from empty text', () => {
    const merged = mergeItems('three-way', null, note('n', 'mine\n'), note('n', 'yours\n'));

    expect(merged.outcome === 'merged' && merged.conflicted).toBe(true);
  });

  it('given a record changed on both sides, when merged, then each field keeps its latest change', () => {
    const record = (fields: Record<string, { v: unknown; t: number }>): ItemPlaintext => ({
      kind: 'record',
      name: 'Task',
      body: writeFieldRecord({ fields }),
    });

    const merged = mergeItems(
      'fields',
      record({ title: { v: 'x', t: 1 }, done: { v: false, t: 1 } }),
      record({ title: { v: 'mine', t: 5 }, done: { v: false, t: 1 } }),
      record({ title: { v: 'x', t: 1 }, done: { v: true, t: 6 } }),
    );

    expect(merged.outcome).toBe('merged');
    if (merged.outcome === 'merged') {
      expect(JSON.parse(read(merged.item))).toEqual({
        fields: { done: { v: true, t: 6 }, title: { v: 'mine', t: 5 } },
      });
    }
  });

  it('given a file, or bodies the strategy cannot read, or a kind changed, when merged, then it asks for a conflict copy', () => {
    const file: ItemPlaintext = { kind: 'file', name: 'a.pdf', body: new Uint8Array([1]) };
    const broken: ItemPlaintext = { kind: 'record', name: 'r', body: TEXT.encode('not json') };

    expect(mergeItems('conflict-copy', file, file, file)).toEqual({ outcome: 'conflict-copy' });
    expect(mergeItems('fields', broken, broken, broken)).toEqual({ outcome: 'conflict-copy' });
    expect(mergeItems('three-way', null, note('n', 'a'), { ...note('n', 'b'), kind: 'record' })).toEqual({
      outcome: 'conflict-copy',
    });
  });
});
