import { describe, expect, it } from 'vitest';

import { mergeText } from './three-way-merge';

const lines = (...text: string[]) => text.map((line) => `${line}\n`).join('');

describe('mergeText (three-way, FR-SY-04)', () => {
  it('given changes to different lines on both sides, when merged, then both are kept without a conflict', () => {
    const base = lines('a', 'b', 'c', 'd', 'e');
    const ours = lines('A', 'b', 'c', 'd', 'e');
    const theirs = lines('a', 'b', 'c', 'd', 'E');

    expect(mergeText(base, ours, theirs)).toBe(lines('A', 'b', 'c', 'd', 'E'));
  });

  it('given lines added on one side and removed on the other elsewhere, when merged, then both are applied', () => {
    const base = lines('one', 'two', 'three', 'four');
    const ours = lines('one', 'one and a half', 'two', 'three', 'four');
    const theirs = lines('one', 'two', 'three');

    expect(mergeText(base, ours, theirs)).toBe(lines('one', 'one and a half', 'two', 'three'));
  });

  it('given the same change on both sides, when merged, then it is applied once', () => {
    const base = lines('a', 'b');
    const both = lines('a', 'B');

    expect(mergeText(base, both, both)).toBe(both);
  });

  it('given a change on one side only, when merged, then the result is that side', () => {
    const base = lines('a', 'b');

    expect(mergeText(base, base, lines('a', 'b', 'c'))).toBe(lines('a', 'b', 'c'));
    expect(mergeText(base, lines('x'), base)).toBe(lines('x'));
  });

  it('given different changes to the same line, when merged, then there is no merged text, so no conflict markers are ever written (FR-SY-05)', () => {
    const base = lines('a', 'b', 'c');
    const ours = lines('a', 'mine', 'c');
    const theirs = lines('a', 'yours', 'c');

    expect(mergeText(base, ours, theirs)).toBeNull();
  });

  it('given text without a final line break or empty, when merged, then it is kept exactly', () => {
    expect(mergeText('a\nb', 'a\nb', 'A\nb')).toBe('A\nb');
    expect(mergeText('', 'new', '')).toBe('new');
    expect(mergeText('', '', '')).toBe('');
  });

  it('given both sides adding different lines at the end, when merged, then the changes overlap and there is no merged text', () => {
    expect(mergeText(lines('a'), lines('a', 'b'), lines('a', 'c'))).toBeNull();
  });
});
