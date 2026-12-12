import { describe, expect, it } from 'vitest';

import { writeFieldRecord } from './field-merge';
import type { ItemPlaintext } from './item-envelope';
import { BUILT_IN_ITEM_KINDS, itemKinds, mergeItems, mergeTrashedAt, overruledDeletion } from './item-merge';

const TEXT = new TextEncoder();
const note = (name: string, text: string): ItemPlaintext => ({ kind: 'note', name, body: TEXT.encode(text) });
const read = (item: ItemPlaintext) => new TextDecoder().decode(item.body);

describe('mergeItems', () => {
  it('given the built-in kinds, when their strategies are asked, then notes merge three-way, records by field and files as copies', () => {
    expect(BUILT_IN_ITEM_KINDS.strategyOf('note')).toBe('three-way');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('record')).toBe('fields');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('attachment')).toBe('conflict-copy');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('file')).toBe('conflict-copy');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('drawing')).toBe('conflict-copy');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('folder')).toBe('name');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('calendar-subscription')).toBe('fields');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('pomodoro-settings')).toBe('fields');
    expect(BUILT_IN_ITEM_KINDS.strategyOf('comment')).toBe('fields');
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
    }
  });

  it('given a note whose same lines both sides changed, when merged, then it asks to keep this version under the merged name and the other as a conflict copy, with no conflict markers (FR-SY-05)', () => {
    const merged = mergeItems(
      'three-way',
      note('List.md', 'a\nb\n'),
      note('List.md', 'a\nmine\n'),
      note('Todo/List.md', 'a\nyours\n'),
    );

    expect(merged).toEqual({ outcome: 'conflict-copy', name: 'Todo/List.md' });
  });

  it('given a note with no merge base, when merged, then each side is merged from empty text, so different texts overlap', () => {
    const merged = mergeItems('three-way', null, note('n', 'mine\n'), note('n', 'yours\n'));

    expect(merged).toEqual({ outcome: 'conflict-copy', name: 'n' });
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

  it('given a file changed on both sides, or bodies the strategy cannot read, or a kind changed, when merged, then it asks for a conflict copy', () => {
    const file: ItemPlaintext = { kind: 'file', name: 'a.pdf', body: new Uint8Array([1]) };
    const broken: ItemPlaintext = { kind: 'record', name: 'r', body: TEXT.encode('not json') };

    expect(mergeItems('conflict-copy', file, file, { ...file, body: new Uint8Array([2]) })).toEqual({
      outcome: 'conflict-copy',
      name: 'a.pdf',
    });
    expect(mergeItems('fields', broken, broken, broken)).toEqual({ outcome: 'conflict-copy', name: 'r' });
    expect(mergeItems('three-way', null, note('n', 'a'), { ...note('m', 'b'), kind: 'record' })).toEqual({
      outcome: 'conflict-copy',
      name: 'n',
    });
  });

  it('given a note renamed on this device only, when merged, then its new name is kept', () => {
    const merged = mergeItems('three-way', note('List.md', 'a\n'), note('Todo/List.md', 'a\n'), note('List.md', 'b\n'));

    expect(merged.outcome === 'merged' && merged.item.name).toBe('Todo/List.md');
  });

  it('given a note renamed differently on both sides, when merged on either, then both devices keep the same name', () => {
    const base = note('Projects/Idea.md', 'a\n');
    const archive = note('Archive/Idea.md', 'a\n');
    const later = note('Later/Idea.md', 'a\n');

    const here = mergeItems('three-way', base, archive, later);
    const there = mergeItems('three-way', base, later, archive);

    expect(here.outcome === 'merged' && here.item.name).toBe('Archive/Idea.md');
    expect(there.outcome === 'merged' && there.item.name).toBe('Archive/Idea.md');
  });

  it('given a folder renamed on both sides, when merged, then it keeps the same name on both and its body', () => {
    const folder = (name: string): ItemPlaintext => ({ kind: 'folder', name, body: new Uint8Array() });

    const here = mergeItems('name', folder('Projects'), folder('Work'), folder('Archive/Projects'));
    const there = mergeItems('name', folder('Projects'), folder('Archive/Projects'), folder('Work'));

    expect(here).toEqual({ outcome: 'merged', item: folder('Archive/Projects') });
    expect(there).toEqual(here);
  });

  it('given a file with the same bytes on both sides, only renamed or put in the Trash on one, when merged, then it is one file under the merged name (UC-50)', () => {
    const file = (name: string): ItemPlaintext => ({ kind: 'attachment', name, body: new Uint8Array([1, 2]) });

    const merged = mergeItems('conflict-copy', file('scan.png'), file('scan.png'), file('Archive/scan.png'));

    expect(merged).toEqual({ outcome: 'merged', item: file('Archive/scan.png') });
  });
});

describe('mergeTrashedAt and overruledDeletion (UC-50)', () => {
  const T1 = new Date('2026-12-05T11:00:00.000Z');
  const T2 = new Date('2026-12-05T12:00:00.000Z');
  const BODY = new Uint8Array([1, 2]);
  /** The item as a side holds it: its Trash time, and its name and body, the base's unless changed. */
  const side = (trashedAt: Date | null, change: { name?: string; body?: Uint8Array } = {}) => ({
    trashedAt,
    name: change.name ?? 'Plan.md',
    body: change.body ?? BODY,
  });
  const edited = { body: new Uint8Array([1, 2, 3]) };

  it('given only one side changed whether the item is in the Trash, and the other changed nothing else, when merged, then that side wins, as a name does', () => {
    expect(mergeTrashedAt(side(null), side(T1), side(null))).toEqual(T1);
    expect(mergeTrashedAt(side(null), side(null), side(T1))).toEqual(T1);
    expect(mergeTrashedAt(side(T1), side(null), side(T1))).toBeNull();
    expect(mergeTrashedAt(side(T1), side(T1), side(null))).toBeNull();
    expect(overruledDeletion(side(null), side(T1), side(null))).toBeNull();
  });

  it('given one side put it in the Trash while the other edited it, when merged, then the edit wins and it is not in the Trash, whichever side is which', () => {
    expect(mergeTrashedAt(side(null), side(T1), side(null, edited))).toBeNull();
    expect(mergeTrashedAt(side(null), side(null, edited), side(T1))).toBeNull();
    expect(overruledDeletion(side(null), side(T1), side(null, edited))).toBe('ours');
    expect(overruledDeletion(side(null), side(null, edited), side(T1))).toBe('theirs');
  });

  it('given one side put it in the Trash while the other renamed or moved it, when merged, then that change wins too and it is not in the Trash', () => {
    expect(mergeTrashedAt(side(null), side(T1), side(null, { name: 'Work/Plan.md' }))).toBeNull();
    expect(mergeTrashedAt(side(null), side(null, { name: 'Roadmap.md' }), side(T1))).toBeNull();
  });

  it('given one side put it in the Trash while the other saved the same bytes again, when merged, then nothing was edited and it is in the Trash', () => {
    expect(mergeTrashedAt(side(null), side(T1), side(null, { body: new Uint8Array([1, 2]) }))).toEqual(T1);
  });

  it('given a file, whose base keeps no bytes, put in the Trash on one side, when merged, then other bytes than the deleted ones are an edit and the same ones are not', () => {
    const fileBase = { trashedAt: null, name: 'scan.png', body: null };
    const file = (trashedAt: Date | null, body: number[]) => ({
      trashedAt,
      name: 'scan.png',
      body: new Uint8Array(body),
    });

    expect(mergeTrashedAt(fileBase, file(T1, [1]), file(null, [2]))).toBeNull();
    expect(overruledDeletion(fileBase, file(null, [2]), file(T1, [1]))).toBe('theirs');
    expect(mergeTrashedAt(fileBase, file(T1, [1]), file(null, [1]))).toEqual(T1);
  });

  it('given it brought out of the Trash on one side while renamed in the Trash on the other, when merged, then it is out of the Trash', () => {
    expect(mergeTrashedAt(side(T1), side(null), side(T1, { name: 'Shopping.md' }))).toBeNull();
    expect(overruledDeletion(side(T1), side(null), side(T1, { name: 'Shopping.md' }))).toBeNull();
  });

  it('given both sides the same, when merged, then that is kept', () => {
    expect(mergeTrashedAt(side(null), side(null), side(null))).toBeNull();
    expect(mergeTrashedAt(side(null), side(T1), side(new Date(T1), { body: new Uint8Array([9]) }))).toEqual(T1);
  });

  it('given both sides put it in the Trash, or no merge base, when merged, then the Trash wins, at the later time', () => {
    expect(mergeTrashedAt(side(T1), side(null), side(T2))).toEqual(T2);
    expect(mergeTrashedAt(side(null), side(T1), side(T2))).toEqual(T2);
    expect(mergeTrashedAt(side(null), side(T2), side(T1))).toEqual(T2);
    expect(mergeTrashedAt(undefined, side(null), side(T1))).toEqual(T1);
    expect(mergeTrashedAt(undefined, side(T1), side(null))).toEqual(T1);
    expect(overruledDeletion(undefined, side(T1), side(null, edited))).toBeNull();
  });
});
