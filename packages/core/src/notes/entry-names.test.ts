import { describe, expect, it } from 'vitest';

import {
  checkFolderPath,
  checkNoteName,
  entryNameProblem,
  EntryNameInvalidError,
  FORBIDDEN_NAME_CHARACTERS,
  freeEntryName,
  isNameTaken,
  MAX_NAME_BYTES,
  noteFileName,
  noteTitle,
  sameEntryName,
} from './entry-names';

describe('entryNameProblem', () => {
  it.each(['Groceries', 'Meeting notes 2027-01-14', 'Ideas (draft)', 'café', '.hidden', 'a.b.c', 'Con men', 'COM10'])(
    'given the name %s, when checked, then finds nothing wrong',
    (name) => {
      // Act
      const problem = entryNameProblem(name);

      // Assert
      expect(problem).toBeNull();
    },
  );

  it('given an empty name, when checked, then finds it empty', () => {
    // Act
    const problem = entryNameProblem('');

    // Assert
    expect(problem).toBe('empty');
  });

  it('given the forbidden characters, when listed, then they are the nine of FR-NO-17', () => {
    // Assert
    expect(FORBIDDEN_NAME_CHARACTERS).toEqual(['\\', '/', ':', '*', '?', '"', '<', '>', '|']);
  });

  it.each(FORBIDDEN_NAME_CHARACTERS.map((character) => [character]))(
    'given a name with the forbidden character %s, when checked, then finds a forbidden character',
    (character) => {
      // Act
      const problem = entryNameProblem(`Plan ${character} B`);

      // Assert
      expect(problem).toBe('forbidden-character');
    },
  );

  it.each([['\u0000'], ['\u0009'], ['\u000a'], ['\u001f']])(
    'given a name with the control character %j, when checked, then finds a forbidden character',
    (character) => {
      // Act
      const problem = entryNameProblem(`Plan${character}B`);

      // Assert
      expect(problem).toBe('forbidden-character');
    },
  );

  const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³'];
  const RESERVED = [
    'CON',
    'PRN',
    'AUX',
    'NUL',
    ...DIGITS.map((digit) => `COM${digit}`),
    ...DIGITS.map((digit) => `LPT${digit}`),
  ];

  it.each(RESERVED.map((name) => [name]))(
    'given the name Windows reserves %s, when checked, then finds it reserved',
    (name) => {
      // Act
      const problem = entryNameProblem(name);

      // Assert
      expect(problem).toBe('reserved');
    },
  );

  it.each(RESERVED.map((name) => [name.toLowerCase()]))(
    'given the reserved name %s in lower case, when checked, then finds it reserved',
    (name) => {
      // Act
      const problem = entryNameProblem(name);

      // Assert
      expect(problem).toBe('reserved');
    },
  );

  it.each([['con.md'], ['Nul.txt'], ['aux.tar.gz'], ['LPT1.'], ['com3 .md'], ['prn ']])(
    'given the reserved name with an extension %s, when checked, then finds it reserved',
    (name) => {
      // Act
      const problem = entryNameProblem(name);

      // Assert
      expect(problem).toBe('reserved');
    },
  );

  it.each([['Plan '], ['Plan.'], ['Plan. '], ['Plan  '], ['Plan...']])(
    'given the name %j ending with a space or a period, when checked, then finds it so',
    (name) => {
      // Act
      const problem = entryNameProblem(name);

      // Assert
      expect(problem).toBe('trailing-space-or-period');
    },
  );

  it('given a name of the most bytes a file name holds, when checked, then accepts it, and one byte more is too long', () => {
    // Arrange
    const longest = 'é'.repeat(MAX_NAME_BYTES / 2) + 'a'.repeat(MAX_NAME_BYTES % 2);

    // Act
    const fits = entryNameProblem(longest);
    const over = entryNameProblem(`${longest}a`);

    // Assert
    expect(new TextEncoder().encode(longest).length).toBe(MAX_NAME_BYTES);
    expect(fits).toBeNull();
    expect(over).toBe('too-long');
  });
});

describe('sameEntryName and isNameTaken', () => {
  it.each([
    ['Ideas.md', 'ideas.md'],
    ['IDEAS.MD', 'ideas.md'],
    ['Café.md', 'Café.md'],
    ['Straße', 'STRAßE'],
  ])('given %j and %j, when compared, then they are the same name on every platform', (a, b) => {
    // Act
    const same = sameEntryName(a, b);

    // Assert
    expect(same).toBe(true);
  });

  it('given different names, when compared, then they are not the same', () => {
    // Act
    const same = sameEntryName('Ideas.md', 'Ideas 1.md');

    // Assert
    expect(same).toBe(false);
  });

  it('given a folder holding a name in another case, when a name is checked, then it is taken', () => {
    // Act
    const taken = isNameTaken('ideas.md', ['Plans', 'Ideas.md']);
    const free = isNameTaken('Other.md', ['Plans', 'Ideas.md']);

    // Assert
    expect(taken).toBe(true);
    expect(free).toBe(false);
  });
});

describe('noteFileName and noteTitle', () => {
  it.each([
    ['Groceries', 'Groceries.md'],
    ['Groceries.md', 'Groceries.md'],
    ['Groceries.MD', 'Groceries.md'],
    ['Report.v2', 'Report.v2.md'],
    ['notes.md.md', 'notes.md.md'],
  ])('given the name %j, when made a note file name, then answers %j', (name, fileName) => {
    // Act
    const made = noteFileName(name);

    // Assert
    expect(made).toBe(fileName);
  });

  it.each([
    ['Groceries.md', 'Groceries'],
    ['Projects/App/Idea.md', 'Idea'],
    ['Picture.png', 'Picture.png'],
  ])('given the path %j, when its title is asked for, then answers %j', (path, title) => {
    // Act
    const made = noteTitle(path);

    // Assert
    expect(made).toBe(title);
  });
});

describe('checkNoteName', () => {
  it('given a valid name unused in the folder, when checked, then answers its file name', () => {
    // Act
    const fileName = checkNoteName('Groceries', ['Plans', 'Ideas.md']);

    // Assert
    expect(fileName).toBe('Groceries.md');
  });

  it.each([
    ['', 'empty'],
    ['.md', 'empty'],
    ['Plan: B', 'forbidden-character'],
    ['CON', 'reserved'],
    ['con.md', 'reserved'],
    ['Plan.', 'trailing-space-or-period'],
    ['Plan .md', 'trailing-space-or-period'],
    ['a'.repeat(MAX_NAME_BYTES - 2), 'too-long'],
    ['ideas', 'taken'],
    ['IDEAS.md', 'taken'],
  ])('given the name %j, when checked, then refuses it as %s without naming it', (name, problem) => {
    // Act
    const act = () => checkNoteName(name, ['Plans', 'Ideas.md']);

    // Assert
    expect(act).toThrow(EntryNameInvalidError);
    try {
      act();
    } catch (error) {
      expect((error as EntryNameInvalidError).problem).toBe(problem);
      expect((error as EntryNameInvalidError).code).toBe('name-invalid');
      if (name.length > 3) {
        expect((error as Error).message).not.toContain(name);
      }
    }
  });
});

describe('checkFolderPath', () => {
  it.each([
    ['', ''],
    ['/', ''],
    ['Projects', 'Projects'],
    ['Projects/App/', 'Projects/App'],
    ['/Projects/App', 'Projects/App'],
  ])('given the folder %j, when checked, then answers the vault path %j', (folder, path) => {
    // Act
    const checked = checkFolderPath(folder);

    // Assert
    expect(checked).toBe(path);
  });

  it.each([
    ['Projects//App', 'empty'],
    ['Projects/../App', 'trailing-space-or-period'],
    ['Projects/Aux', 'reserved'],
    ['Pro*jects', 'forbidden-character'],
    ['Projects/App ', 'trailing-space-or-period'],
    ['Projects\\App', 'forbidden-character'],
  ])('given the folder %j, when checked, then refuses it as %s', (folder, problem) => {
    // Act
    const act = () => checkFolderPath(folder);

    // Assert
    expect(act).toThrow(expect.objectContaining({ problem, code: 'folder-name-invalid' }));
  });
});

describe('freeEntryName (UC-51 AF-01)', () => {
  it.each([
    ['Plan.md', ['Other.md'], 'Plan.md'],
    ['Plan.md', ['plan.MD'], 'Plan 1.md'],
    ['Plan.md', ['Plan.md', 'Plan 1.md'], 'Plan 2.md'],
    ['Sketch.excalidraw', ['Sketch.excalidraw'], 'Sketch 1.excalidraw'],
    ['Archive', ['archive'], 'Archive 1'],
    ['notes.tar.gz', ['notes.tar.gz'], 'notes.tar 1.gz'],
    ['.hidden', ['.hidden'], '.hidden 1'],
  ])('given %s and the names %j in its folder, when freed, then answers %s', (name, siblings, expected) => {
    // Act
    const free = freeEntryName(name, siblings);

    // Assert
    expect(free).toBe(expected);
  });

  it('given a name at the longest and taken, when freed, then its stem is shortened so the numbered name fits', () => {
    // Arrange
    const name = `${'a'.repeat(MAX_NAME_BYTES - 3)}.md`;

    // Act
    const free = freeEntryName(name, [name]);

    // Assert
    expect(free).toBe(`${'a'.repeat(MAX_NAME_BYTES - 5)} 1.md`);
  });

  it('given a name no number can make valid, when freed, then answers the first free one all the same', () => {
    // Act
    const free = freeEntryName('Plan?.md', ['Plan?.md']);

    // Assert
    expect(free).toBe('Plan? 1.md');
  });
});
