import { describe, expect, it } from 'vitest';

import { applyTextChanges, rebaseText, textChanges } from './text-changes';

/** A small deterministic generator, so a failing case is the same on every run. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

const PIECES = ['a', 'b', ' ', '\n', 'é', '😀', '\t', '#', '**', 'ção'];

function randomText(next: () => number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) {
    text += PIECES[Math.floor(next() * PIECES.length)] ?? '';
  }
  return text;
}

describe('textChanges', () => {
  it('given the same text, when compared, then there is no change', () => {
    // Arrange
    const text = 'one\ntwo\n';

    // Act
    const changes = textChanges(text, text);

    // Assert
    expect(changes).toEqual([]);
  });

  it('given one word changed inside a line, when compared, then the change covers only that word', () => {
    // Arrange
    const before = 'first line\nthe quick fox\nlast line\n';
    const after = 'first line\nthe slow fox\nlast line\n';

    // Act
    const changes = textChanges(before, after);

    // Assert
    expect(changes).toEqual([{ from: 15, to: 20, insert: 'slow' }]);
  });

  it('given changes on two lines far apart, when compared, then each is its own change and the lines between are untouched', () => {
    // Arrange
    const before = ['a', 'b', 'c', 'd', 'e'].join('\n');
    const after = ['A', 'b', 'c', 'd', 'E'].join('\n');

    // Act
    const changes = textChanges(before, after);

    // Assert
    expect(changes).toEqual([
      { from: 0, to: 1, insert: 'A' },
      { from: 8, to: 9, insert: 'E' },
    ]);
  });

  it('given a line added after a last line without a line break, when compared, then only the break and the line are inserted', () => {
    // Arrange
    const before = 'a';
    const after = 'a\nb';

    // Act
    const changes = textChanges(before, after);

    // Assert
    expect(changes).toEqual([{ from: 1, to: 1, insert: '\nb' }]);
  });

  it('given an emoji replaced by another sharing its first half, when compared, then the change never splits a character', () => {
    // Arrange
    const before = 'x😀y';
    const after = 'x😃y';

    // Act
    const changes = textChanges(before, after);

    // Assert
    expect(changes).toEqual([{ from: 1, to: 3, insert: '😃' }]);
  });

  it('given random edits, when the changes are applied to the text before, then they make the text after', () => {
    const next = generator(19);
    for (let round = 0; round < 300; round++) {
      // Arrange
      const before = randomText(next, Math.floor(next() * 60));
      const cut = Math.floor(next() * (before.length + 1));
      const end = Math.min(before.length, cut + Math.floor(next() * 10));
      const after = before.slice(0, cut) + randomText(next, Math.floor(next() * 8)) + before.slice(end);

      // Act
      const changes = textChanges(before, after);

      // Assert
      expect(applyTextChanges(before, changes)).toBe(after);
      for (const change of changes) {
        expect(change.from).toBeLessThanOrEqual(change.to);
      }
    }
  });

  it('given a rewrite too large to compare line by line, when compared, then one change still makes the text after', () => {
    // Arrange
    const before = Array.from({ length: 3000 }, (_, i) => `old ${String(i)}`).join('\n');
    const after = Array.from({ length: 3000 }, (_, i) => `new ${String(i)}`).join('\n');

    // Act
    const changes = textChanges(before, after);

    // Assert
    expect(applyTextChanges(before, changes)).toBe(after);
  });
});

describe('rebaseText', () => {
  it('given changes in different places of one line, when rebased, then both are kept', () => {
    // Act
    const rebased = rebaseText('the quick fox', 'the slow fox', 'the quick fox jumps');

    // Assert
    expect(rebased).toBe('the slow fox jumps');
  });

  it('given changes on neighbouring lines, when rebased, then both are kept', () => {
    // Act
    const rebased = rebaseText('a\nb\nc\nd\n', 'a\nb\nc\nD\n', 'a\nb\nC\nd\n');

    // Assert
    expect(rebased).toBe('a\nb\nC\nD\n');
  });

  it('given text typed where the other side changed it too, when rebased, then there is no answer', () => {
    // Act
    const rebased = rebaseText('milk', 'eggs', 'bread');

    // Assert
    expect(rebased).toBeNull();
  });

  it('given nothing changed on one side, when rebased, then the other side is the answer', () => {
    // Assert
    expect(rebaseText('a', 'a', 'b')).toBe('b');
    expect(rebaseText('a', 'b', 'a')).toBe('b');
  });

  it('given text inserted where the other side inserted too, when rebased, then ours goes after theirs', () => {
    // Act
    const rebased = rebaseText('ab', 'aXb', 'aYb');

    // Assert
    expect(rebased).toBe('aYXb');
  });
});
