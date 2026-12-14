import { MosaicError } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { VaultEntryAmbiguousError, pathOrId } from './vault-entry';

const NOTES = [
  { path: 'One.md', itemId: 'abcd0000-0001-4000-8000-000000000000' },
  { path: 'Two.md', itemId: 'abcd0000-0002-4000-8000-000000000000' },
  { path: 'ef123456.md', itemId: 'ef123456-0003-4000-8000-000000000000' },
  { path: '99990000.md', itemId: '12345678-0004-4000-8000-000000000000' },
  { path: 'Four.md', itemId: '99990000-0005-4000-8000-000000000000' },
];

class NotFound extends MosaicError {
  constructor() {
    super('note-not-found', 'No note in the vault folder is at that place.');
  }
}

/** The path of the note given, as findNote answers it: `.md` optional, else not found. */
function byPath(given: string) {
  return () => {
    const path = given.endsWith('.md') ? given : `${given}.md`;
    return NOTES.some((note) => note.path === path) ? Promise.resolve(path) : Promise.reject(new NotFound());
  };
}

describe('pathOrId (FR-CL-05, UC-70 AF-03)', () => {
  it('given a path, when resolved, then answers it', async () => {
    // Act
    const path = await pathOrId('Two', NOTES, 'note', byPath('Two'));

    // Assert
    expect(path).toBe('Two.md');
  });

  it.each([
    ['its whole id', 'abcd0000-0002-4000-8000-000000000000'],
    ['8 of its first characters and more', 'ABCD0000-0002'],
  ])('given %s, when resolved, then answers its path', async (_case, given) => {
    // Act
    const path = await pathOrId(given, NOTES, 'note', byPath(given));

    // Assert
    expect(path).toBe('Two.md');
  });

  it('given the start of two ids, when resolved, then it is refused listing both, in text and in its matches', async () => {
    // Act
    const act = pathOrId('abcd0000', NOTES, 'note', byPath('abcd0000'));

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultEntryAmbiguousError);
    await expect(act).rejects.toMatchObject({
      code: 'entry-ambiguous',
      message: '2 notes match “abcd0000”, by their path or the start of their id: give more of it.',
      matches: [
        { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'note', title: 'One.md' },
        { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'note', title: 'Two.md' },
      ],
    });
  });

  it("given the path of one note and the start of another note's id, when resolved, then it is refused listing both", async () => {
    // Act
    const act = pathOrId('99990000', NOTES, 'note', byPath('99990000'));

    // Assert
    await expect(act).rejects.toMatchObject({
      matches: [
        { id: '12345678-0004-4000-8000-000000000000', kind: 'note', title: '99990000.md' },
        { id: '99990000-0005-4000-8000-000000000000', kind: 'note', title: 'Four.md' },
      ],
    });
  });

  it('given the path and the start of the id of the same note, when resolved, then answers it', async () => {
    // Act
    const path = await pathOrId('ef123456', NOTES, 'note', byPath('ef123456'));

    // Assert
    expect(path).toBe('ef123456.md');
  });

  it('given fewer than 8 first characters of an id, when resolved, then it is refused naming the rule', async () => {
    // Act
    const act = pathOrId('abcd', NOTES, 'note', byPath('abcd'));

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'id-prefix-too-short' });
  });

  it("given neither a path nor an id, when resolved, then the path lookup's own refusal comes back", async () => {
    // Act
    const act = pathOrId('Nothing', NOTES, 'note', byPath('Nothing'));

    // Assert
    await expect(act).rejects.toBeInstanceOf(NotFound);
  });
});
