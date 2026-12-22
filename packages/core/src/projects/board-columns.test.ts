import { describe, expect, it } from 'vitest';

import {
  checkColumnName,
  ColumnNameRequiredError,
  lastColumnChange,
  MAX_BOARD_COLUMNS,
  MIN_BOARD_COLUMNS,
  placeColumn,
  settleBoard,
  suggestedMoveTarget,
  type HeldColumn,
} from './board-columns';

// UC-30 (FR-PJ-05 to FR-PJ-08): what a board's columns settle on from the records every device holds, where a column
// added or moved goes, which column a removed one's work items go to, and which column is last before and after.

/** A column's record as held: on the board unless `removedInto` is given, made at its position unless `madeAt` is. */
function held(id: string, name: string, position: number, more: Partial<HeldColumn> = {}): HeldColumn {
  return { id, name, position, removedInto: null, madeAt: position, removedAt: null, ...more };
}

const names = (columns: readonly { name: string }[]) => columns.map((column) => column.name);

describe('the bounds of a board (FR-PJ-05, FR-PJ-08)', () => {
  it('given the System Requirements Document §4.10, when the bounds are read, then a board has 2 to 8 columns', () => {
    expect([MIN_BOARD_COLUMNS, MAX_BOARD_COLUMNS]).toEqual([2, 8]);
  });
});

describe('checkColumnName (AF-03)', () => {
  it('given a name with spaces around it, when checked, then it is kept without them, composed', () => {
    expect(checkColumnName('  Revué  ')).toBe('Revué');
  });

  it.each(['', '   ', '\t'])('given the name %j, when checked, then a name is asked for', (name) => {
    expect(() => checkColumnName(name)).toThrow(ColumnNameRequiredError);
    expect(() => checkColumnName(name)).toThrow('A column needs a name.');
  });
});

describe('settleBoard', () => {
  it('given columns held out of order, when settled, then they are first to last by position, ties by identifier', () => {
    // Act
    const board = settleBoard([
      held('c', 'Done', 2),
      held('b', 'Review', 1),
      held('a', 'Doing', 1),
      held('d', 'To do', 0),
    ]);

    // Assert
    expect(board.columns.map(({ id }) => id)).toEqual(['d', 'a', 'b', 'c']);
    expect(board.restored).toEqual([]);
    expect([...board.renamed]).toEqual([]);
  });

  it('given a column removed into another, when settled, then it is off the board and its work items show in that one', () => {
    // Act
    const board = settleBoard([
      held('a', 'To do', 0),
      held('b', 'Doing', 1, { removedInto: 'c', removedAt: 9 }),
      held('c', 'Done', 2),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['To do', 'Done']);
    expect(board.columnOf('b')).toBe('c');
    expect(board.columnOf('a')).toBe('a');
  });

  it('given a column removed into one removed too, when settled, then its work items show in the first column: none is lost', () => {
    // Act
    const board = settleBoard([
      held('a', 'To do', 0),
      held('b', 'Doing', 1, { removedInto: 'c', removedAt: 9 }),
      held('c', 'Review', 2, { removedInto: 'd', removedAt: 10 }),
      held('d', 'Done', 3),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['To do', 'Done']);
    expect(board.columnOf('b')).toBe('a');
    expect(board.columnOf('c')).toBe('d');
  });

  it('given a work item naming a column the board does not hold, when settled, then it shows in the first column', () => {
    expect(settleBoard([held('a', 'To do', 0), held('b', 'Done', 1)]).columnOf('elsewhere')).toBe('a');
    expect(settleBoard([]).columnOf('elsewhere')).toBeNull();
  });

  it('given two removals that leave one column (owner decision 2), when settled, then the column removed last comes back', () => {
    // Act
    const board = settleBoard([
      held('a', 'To do', 0, { removedInto: 'b', removedAt: 9 }),
      held('b', 'Doing', 1, { removedInto: 'a', removedAt: 12 }),
      held('c', 'Done', 2),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['Doing', 'Done']);
    expect(board.restored).toEqual(['b']);
    // What a removal moved stays where it went: the To do column's work items show in Doing, now back.
    expect(board.columnOf('a')).toBe('b');
  });

  it('given two removals at the same time that leave one column, when settled, then the one with the higher identifier comes back, on every device alike', () => {
    // Arrange
    const columns = [
      held('a', 'To do', 0, { removedInto: 'c', removedAt: 9 }),
      held('b', 'Doing', 1, { removedInto: 'c', removedAt: 9 }),
      held('c', 'Done', 2),
    ];

    // Act
    const board = settleBoard(columns);

    // Assert
    expect(board.restored).toEqual(['b']);
    expect(settleBoard([...columns].reverse()).restored).toEqual(['b']);
  });

  it('given every column removed, when settled, then the two removed last come back', () => {
    // Act
    const board = settleBoard([
      held('a', 'To do', 0, { removedInto: 'b', removedAt: 9 }),
      held('b', 'Doing', 1, { removedInto: 'c', removedAt: 11 }),
      held('c', 'Done', 2, { removedInto: 'a', removedAt: 10 }),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['Doing', 'Done']);
    expect(board.restored).toEqual(['b', 'c']);
    expect(board.columnOf('a')).toBe('b');
  });

  it('given a board of more than 8 columns once merged (owner decision 1), when settled, then it keeps them all', () => {
    // Act
    const board = settleBoard(Array.from({ length: 10 }, (_, n) => held(`c${String(n)}`, `Column ${String(n)}`, n)));

    // Assert
    expect(board.columns).toHaveLength(10);
  });

  it('given two columns of one name ignoring case (owner decision 3), when settled, then the one made first keeps it and the newer is numbered', () => {
    // Act
    const board = settleBoard([
      held('z', 'review', 1, { madeAt: 5 }),
      held('a', 'Review', 2, { madeAt: 7 }),
      held('d', 'Done', 3, { madeAt: 0 }),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['review', 'Review 2', 'Done']);
    expect([...board.renamed]).toEqual([['a', 'Review 2']]);
  });

  it('given a numbered name another column has, when settled, then the next free number is taken', () => {
    // Act
    const board = settleBoard([
      held('a', 'Review', 0, { madeAt: 1 }),
      held('b', 'Review 2', 1, { madeAt: 2 }),
      held('c', 'REVIEW', 2, { madeAt: 3 }),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['Review', 'Review 2', 'REVIEW 3']);
  });

  it('given two columns made at the same time with one name, when settled, then the lower identifier keeps it', () => {
    expect(
      names(settleBoard([held('b', 'Doing', 0, { madeAt: 1 }), held('a', 'Doing', 1, { madeAt: 1 })]).columns),
    ).toEqual(['Doing 2', 'Doing']);
  });

  it('given a removed column with the name of one on the board, when settled, then the name is not numbered: a removed column holds none', () => {
    // Act
    const board = settleBoard([
      held('a', 'Review', 0, { madeAt: 1, removedInto: 'c', removedAt: 4 }),
      held('b', 'Review', 1, { madeAt: 2 }),
      held('c', 'Done', 2, { madeAt: 0 }),
    ]);

    // Assert
    expect(names(board.columns)).toEqual(['Review', 'Done']);
    expect([...board.renamed]).toEqual([]);
  });
});

describe('placeColumn (FR-PJ-05, FR-PJ-07)', () => {
  const board = [held('a', 'To do', 0), held('b', 'Doing', 1), held('c', 'Done', 2)];

  it.each([
    [0, -1],
    [1, 0.5],
    [2, 1.5],
    [3, 3],
  ])(
    'given three columns, when one is placed at index %d, then its position is %d and no other moves',
    (index, position) => {
      expect(placeColumn(board, index)).toEqual({ position, others: new Map() });
    },
  );

  it('given no columns, when one is placed, then it is at 0', () => {
    expect(placeColumn([], 0)).toEqual({ position: 0, others: new Map() });
  });

  it('given two neighbours with no position left between them, when one is placed between them, then the board is numbered again around it', () => {
    // Arrange
    const crowded = [held('a', 'To do', 0), held('b', 'Doing', 1), held('c', 'Done', 1 + Number.EPSILON)];

    // Act
    const placed = placeColumn(crowded, 2);

    // Assert
    expect(placed).toEqual({ position: 2, others: new Map([['c', 3]]) });
  });

  it('given a column moved again and again into one gap, when placed each time, then the order stays as asked', () => {
    // Arrange
    let columns = [held('a', 'To do', 0), held('b', 'Done', 1)];

    // Act: a new column put just before Done, fifty times over.
    for (let n = 0; n < 60; n++) {
      const { position, others } = placeColumn(columns, columns.length - 1);
      columns = columns.map((column) => ({ ...column, position: others.get(column.id) ?? column.position }));
      columns = [...columns, held(`n${String(n).padStart(2, '0')}`, `Column ${String(n)}`, position)];
      columns.sort((x, y) => x.position - y.position || (x.id < y.id ? -1 : 1));
    }

    // Assert
    expect(columns[0]?.id).toBe('a');
    expect(columns.at(-1)?.id).toBe('b');
    expect(columns.slice(1, -1).map(({ id }) => id)).toEqual(
      Array.from({ length: 60 }, (_, n) => `n${String(n).padStart(2, '0')}`),
    );
  });
});

describe('suggestedMoveTarget (step 3, FR-PJ-08)', () => {
  const board = [held('a', 'To do', 0), held('b', 'Doing', 1), held('c', 'Done', 2)];

  it.each([
    ['b', 'a'],
    ['c', 'b'],
    ['a', 'b'],
  ])('given the column %s removed, when a column for its work items is suggested, then it is %s', (removed, target) => {
    expect(suggestedMoveTarget(board, removed)).toBe(target);
  });

  it('given a column the board does not have, when suggested, then there is none', () => {
    expect(suggestedMoveTarget(board, 'z')).toBeNull();
    expect(suggestedMoveTarget([held('a', 'To do', 0)], 'a')).toBeNull();
  });
});

describe('lastColumnChange (AF-04)', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const c = { id: 'c' };

  it.each([
    ['a reorder that keeps the last column', [a, b, c], [b, a, c], null],
    ['a reorder that moves the last column', [a, b, c], [a, c, b], { from: 'c', to: 'b' }],
    ['a column moved to the end', [a, b, c], [b, c, a], { from: 'c', to: 'a' }],
    ['the last column removed', [a, b, c], [a, b], { from: 'c', to: 'b' }],
    ['a column added before the last', [a, c], [a, b, c], null],
    ['no column before', [], [a, b], null],
  ])('given %s, when compared, then the change is %j', (_case, before, after, change) => {
    expect(lastColumnChange(before, after)).toEqual(change);
  });
});
