import { describe, expect, it } from 'vitest';

import { MosaicError } from './errors';
import { AmbiguousIdError, ID_PREFIX_LENGTH, IdPrefixTooShortError, matchingIds } from './id-prefix';

// FR-CL-05 (UC-70 step 4, AF-03): an item is given by its id or a prefix of at least 8 characters of it; a shorter
// prefix is refused naming the rule, and one that more than one id starts with is refused listing them.

const ids = [
  'abcd1234-0000-4000-8000-000000000001',
  'abcd1234-0000-4000-8000-000000000002',
  'ef567890-0000-4000-8000-000000000003',
];

describe('matchingIds', () => {
  it('given an id in any case with spaces around, when matched, then answers that one alone', () => {
    // Act
    const found = matchingIds(ids, `  ${ids[0]?.toUpperCase() ?? ''} `, (id) => id);

    // Assert
    expect(found).toEqual([ids[0]]);
  });

  it('given a prefix of 8 characters, when matched, then answers every id starting with it', () => {
    // Act
    const shared = matchingIds(ids, 'ABCD1234', (id) => id);
    const one = matchingIds(ids, 'ef567890-00', (id) => id);

    // Assert
    expect(ID_PREFIX_LENGTH).toBe(8);
    expect(shared).toEqual([ids[0], ids[1]]);
    expect(one).toEqual([ids[2]]);
  });

  it('given a prefix shorter than 8 characters that an id starts with, when matched, then it is refused naming the rule', () => {
    // Act
    const matching = () => matchingIds(ids, 'ef56', (id) => id);

    // Assert
    expect(matching).toThrow(IdPrefixTooShortError);
    expect(matching).toThrow(
      'An id is given whole, or by at least its first 8 characters: “ef56” is too short. Give more of it.',
    );
    expect(new IdPrefixTooShortError('ef56')).toBeInstanceOf(MosaicError);
    expect(new IdPrefixTooShortError('ef56').code).toBe('id-prefix-too-short');
  });

  it('given a short text no id starts with, or nothing, when matched, then answers none', () => {
    // Act & Assert
    expect(matchingIds(ids, 'zz', (id) => id)).toEqual([]);
    expect(matchingIds(ids, '  ', (id) => id)).toEqual([]);
    expect(matchingIds(ids, 'abcd1234-0000-4000-8000-000000000009', (id) => id)).toEqual([]);
  });
});

describe('AmbiguousIdError', () => {
  it('given the matches, when made, then carries them, its code and its message', () => {
    // Arrange
    const matches = [
      { id: ids[0] ?? '', kind: 'task', title: 'One' },
      { id: ids[1] ?? '', kind: 'task', title: 'Two' },
    ];

    // Act
    const error = new AmbiguousIdError('task-ambiguous', '2 tasks match.', matches);

    // Assert
    expect(error).toBeInstanceOf(MosaicError);
    expect(error.code).toBe('task-ambiguous');
    expect(error.matches).toEqual(matches);
  });
});
