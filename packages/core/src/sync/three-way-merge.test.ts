import { describe, expect, it } from 'vitest';

import { mergeText } from './three-way-merge';

const lines = (...text: string[]) => text.map((line) => `${line}\n`).join('');

describe('mergeText (three-way, FR-SY-04)', () => {
  it('given changes to different lines on both sides, when merged, then both are kept without a conflict', () => {
    const base = lines('a', 'b', 'c', 'd', 'e');
    const ours = lines('A', 'b', 'c', 'd', 'e');
    const theirs = lines('a', 'b', 'c', 'd', 'E');

    expect(mergeText(base, ours, theirs)).toEqual({ text: lines('A', 'b', 'c', 'd', 'E'), conflicted: false });
  });

  it('given lines added on one side and removed on the other elsewhere, when merged, then both are applied', () => {
    const base = lines('one', 'two', 'three', 'four');
    const ours = lines('one', 'one and a half', 'two', 'three', 'four');
    const theirs = lines('one', 'two', 'three');

    expect(mergeText(base, ours, theirs)).toEqual({
      text: lines('one', 'one and a half', 'two', 'three'),
      conflicted: false,
    });
  });

  it('given the same change on both sides, when merged, then it is applied once', () => {
    const base = lines('a', 'b');
    const both = lines('a', 'B');

    expect(mergeText(base, both, both)).toEqual({ text: both, conflicted: false });
  });

  it('given a change on one side only, when merged, then the result is that side', () => {
    const base = lines('a', 'b');

    expect(mergeText(base, base, lines('a', 'b', 'c'))).toEqual({ text: lines('a', 'b', 'c'), conflicted: false });
    expect(mergeText(base, lines('x'), base)).toEqual({ text: lines('x'), conflicted: false });
  });

  it('given different changes to the same line, when merged, then both are kept in conflict markers', () => {
    const base = lines('a', 'b', 'c');
    const ours = lines('a', 'mine', 'c');
    const theirs = lines('a', 'yours', 'c');

    expect(mergeText(base, ours, theirs, { ours: 'This device', theirs: 'Laptop' })).toEqual({
      text: lines('a', '<<<<<<< This device', 'mine', '=======', 'yours', '>>>>>>> Laptop', 'c'),
      conflicted: true,
    });
  });

  it('given text without a final line break or empty, when merged, then it is kept exactly', () => {
    expect(mergeText('a\nb', 'a\nb', 'A\nb')).toEqual({ text: 'A\nb', conflicted: false });
    expect(mergeText('', 'new', '')).toEqual({ text: 'new', conflicted: false });
    expect(mergeText('', '', '')).toEqual({ text: '', conflicted: false });
  });

  it('given both sides adding at the end, when merged, then it is a conflict with both additions', () => {
    const merged = mergeText(lines('a'), lines('a', 'b'), lines('a', 'c'));

    expect(merged.conflicted).toBe(true);
    expect(merged.text).toContain('b\n');
    expect(merged.text).toContain('c\n');
  });
});
