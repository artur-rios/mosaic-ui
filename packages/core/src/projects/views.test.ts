import { describe, expect, it } from 'vitest';

import {
  arrangeView,
  checkColumns,
  checkFilters,
  checkGrouping,
  checkSorting,
  checkViewName,
  checkViewType,
  defaultTableColumns,
  matchesFilters,
  MAX_VIEW_NAME_LENGTH,
  NO_MILESTONE,
  numberedViewName,
  readColumns,
  readFilters,
  readGrouping,
  readSorting,
  settleViews,
  ViewNameRequiredError,
  ViewNameTooLongError,
  ViewSettingInvalidError,
  ViewTypeInvalidError,
  type ArrangeableItem,
  type HeldView,
  type ViewSettings,
} from './views';

// A project's views (UC-66, FR-VW-01 to FR-VW-05, FR-TK-09): their names, their settings as stored and read back, how
// each type shows the same work items under its filters, sorting and grouping, and what views merged from several
// devices settle on (the rules of UC-30's columns: more than 20 kept, the view deleted last back when none is left, the
// newer of two with one name numbered).

interface Item extends ArrangeableItem {
  title: string;
}

function item(id: string, columnId: string, more: Partial<Item> = {}): Item {
  return {
    id,
    columnId,
    done: columnId === 'done',
    title: id,
    description: null,
    startDate: null,
    dueDate: null,
    tags: [],
    milestone: null,
    createdAt: 0,
    ...more,
  };
}

// A normal project's board To do, Doing and Done, its work items in their places.
const PAINT = item('Paint', 'todo', {
  tags: ['home'],
  dueDate: '2026-12-20',
  startDate: '2026-12-01',
  createdAt: 3,
  description: 'The **kitchen** walls',
});
const SHOP = item('Shop', 'todo', { tags: ['Errands'], dueDate: '2026-12-15', createdAt: 1 });
const CALL = item('Call the plumber', 'doing', { tags: ['home', 'errands'], createdAt: 2 });
const FILE = item('File taxes', 'done', { dueDate: '2026-11-30', createdAt: 4 });
const BOARD = {
  columns: [
    { id: 'todo', name: 'To do', tasks: [PAINT, SHOP] },
    { id: 'doing', name: 'Doing', tasks: [CALL] },
    { id: 'done', name: 'Done', tasks: [FILE] },
  ],
};

function settings(more: Partial<ViewSettings> = {}): ViewSettings {
  return { type: 'List', filters: {}, sorting: null, grouping: null, columns: null, ...more };
}

const titles = (tasks: readonly Item[]) => tasks.map((each) => each.title);

describe("a view's name (UC-66 step 2, AF-03, FR-VW-03)", () => {
  it('given a name with spaces around it, when checked, then it is kept composed and trimmed', () => {
    expect(checkViewName('  Café list ')).toBe('Café list');
  });

  it.each([
    ['empty', '', ViewNameRequiredError],
    ['only spaces', '   ', ViewNameRequiredError],
    ['51 characters', 'x'.repeat(MAX_VIEW_NAME_LENGTH + 1), ViewNameTooLongError],
  ])('given a name %s, when checked, then it is refused saying why', (_case, name, error) => {
    expect(() => checkViewName(name)).toThrow(error);
  });

  it('given 50 characters, when checked, then it is kept', () => {
    expect(checkViewName('é'.repeat(MAX_VIEW_NAME_LENGTH))).toHaveLength(MAX_VIEW_NAME_LENGTH);
  });

  it('given a name numbered, when it would pass 50 characters, then its end is shortened to keep the number', () => {
    // Act
    const numbered = numberedViewName('x'.repeat(MAX_VIEW_NAME_LENGTH), 12);

    // Assert
    expect(numbered).toBe(`${'x'.repeat(47)} 12`);
    expect(numberedViewName('Board', 2)).toBe('Board 2');
  });
});

describe("a view's type and settings as given (UC-66 steps 2 and 3, FR-VW-05)", () => {
  it.each([
    ['list', 'List'],
    ['TABLE', 'Table'],
    [' Board ', 'Board'],
    ['roadmap', 'Roadmap'],
  ])('given the type %s, when checked, then it is %s', (given, type) => {
    expect(checkViewType(given)).toBe(type);
  });

  it('given a type there is not, when checked, then it is refused naming the four', () => {
    expect(() => checkViewType('kanban')).toThrow(ViewTypeInvalidError);
    expect(() => checkViewType('kanban')).toThrow('A view is a list, a table, a board or a roadmap.');
  });

  it('given filters of every kind, when checked, then each is kept, trimmed, the tags one per spelling ignoring case', () => {
    // Act
    const filters = checkFilters({
      state: 'open',
      columns: ['todo', 'todo', 'doing'],
      tags: [' home ', 'Home', '', 'errands'],
      milestones: ['m1', NO_MILESTONE],
      start: { from: '2026-12-01', to: null },
      due: { from: null, to: '2026-12-31' },
      text: '  kitchen ',
    });

    // Assert
    expect(filters).toEqual({
      state: 'open',
      columns: ['todo', 'doing'],
      tags: ['home', 'errands'],
      milestones: ['m1', NO_MILESTONE],
      start: { from: '2026-12-01', to: null },
      due: { from: null, to: '2026-12-31' },
      text: 'kitchen',
    });
  });

  it('given filters left empty, when checked, then none is kept', () => {
    expect(
      checkFilters({ columns: [], tags: [' '], milestones: [], start: { from: null, to: null }, text: ' ' }),
    ).toEqual({});
  });

  it.each([
    ['a state there is not', { state: 'later' }, 'A state filter is open or done.'],
    ['a date that is no day', { due: { from: '2026-02-30', to: null } }, 'A date is a day of the calendar'],
    ['a range ending before it starts', { start: { from: '2026-12-31', to: '2026-12-01' } }, 'ends before it starts'],
  ])('given %s, when the filters are checked, then they are refused saying why', (_case, filters, message) => {
    expect(() => checkFilters(filters as never)).toThrow(ViewSettingInvalidError);
    expect(() => checkFilters(filters as never)).toThrow(message);
  });

  it('given a sorting, a grouping and table columns, when checked, then they are kept, and what is not offered refused', () => {
    expect(checkSorting({ field: 'due', direction: 'desc' })).toEqual({ field: 'due', direction: 'desc' });
    expect(checkGrouping({ field: 'milestone' })).toEqual({ field: 'milestone' });
    expect(checkColumns(['title', 'due', 'title', 'tags'])).toEqual(['title', 'due', 'tags']);
    expect(() => checkSorting({ field: 'colour', direction: 'asc' } as never)).toThrow(ViewSettingInvalidError);
    expect(() => checkSorting({ field: 'due', direction: 'up' } as never)).toThrow(ViewSettingInvalidError);
    expect(() => checkGrouping({ field: 'tags' } as never)).toThrow(ViewSettingInvalidError);
    expect(() => checkColumns(['title', 'colour'] as never)).toThrow(ViewSettingInvalidError);
    expect(() => checkColumns([])).toThrow('A table shows at least one field.');
  });

  it('given settings another version wrote, when read, then what this version does not know is left out', () => {
    expect(readFilters({ state: 'later', tags: ['home', 3], text: 7, due: { from: '2026-12-01' } })).toEqual({
      tags: ['home'],
      due: { from: '2026-12-01', to: null },
    });
    expect(readFilters(null)).toEqual({});
    expect(readFilters('state:open')).toEqual({});
    expect(readSorting({ field: 'colour', direction: 'asc' })).toBeNull();
    expect(readSorting({ field: 'title' })).toEqual({ field: 'title', direction: 'asc' });
    expect(readGrouping({ field: 'tags' })).toBeNull();
    expect(readGrouping(null)).toBeNull();
    expect(readColumns(['title', 'colour', 'due'])).toEqual(['title', 'due']);
    expect(readColumns([])).toBeNull();
    expect(readColumns('title')).toBeNull();
  });

  it("given a project's kind, when a table's default columns are asked, then an issue project's name the number and milestone", () => {
    expect(defaultTableColumns('Normal')).toEqual(['title', 'state', 'column', 'start', 'due', 'tags']);
    expect(defaultTableColumns('Issue')).toEqual([
      'number',
      'title',
      'state',
      'column',
      'start',
      'due',
      'tags',
      'milestone',
    ]);
  });
});

describe("a view's filters (UC-66 step 3, FR-VW-05)", () => {
  it.each([
    ['state open', { state: 'open' }, ['Paint', 'Shop', 'Call the plumber']],
    ['state done', { state: 'done' }, ['File taxes']],
    ['columns', { columns: ['doing', 'done'] }, ['Call the plumber', 'File taxes']],
    ['tags, any of them, ignoring case', { tags: ['ERRANDS'] }, ['Shop', 'Call the plumber']],
    ['a start date range', { start: { from: '2026-12-01', to: '2026-12-01' } }, ['Paint']],
    ['a due date range, open at its start', { due: { from: null, to: '2026-12-15' } }, ['Shop', 'File taxes']],
    ['a due date range, open at its end', { due: { from: '2026-12-16', to: null } }, ['Paint']],
    ['text in a title, ignoring case', { text: 'PLUMB' }, ['Call the plumber']],
    ['text in a description', { text: 'kitchen' }, ['Paint']],
    ['several kinds, all of them', { state: 'open', tags: ['home'], due: { from: '2026-12-01', to: null } }, ['Paint']],
  ])(
    'given a filter on %s, when a list shows the board, then only the work items it matches show',
    (_case, filters, shown) => {
      // Act
      const view = arrangeView(settings({ filters: filters as never }), BOARD, 'Normal');

      // Assert
      expect(titles(view.groups.flatMap((group) => group.tasks))).toEqual(shown);
      expect(view.count).toBe(shown.length);
    },
  );

  it('given a filter on milestones, when issues are matched, then those with one of them, or none for none, match', () => {
    // Arrange
    const beta = item('Beta issue', 'todo', { milestone: { id: 'm-beta', title: 'Beta' } });
    const loose = item('Loose issue', 'todo');

    // Act, Assert
    expect(matchesFilters(beta, { milestones: ['m-beta'] })).toBe(true);
    expect(matchesFilters(loose, { milestones: ['m-beta'] })).toBe(false);
    expect(matchesFilters(loose, { milestones: [NO_MILESTONE] })).toBe(true);
    expect(matchesFilters(beta, { milestones: [NO_MILESTONE] })).toBe(false);
  });

  it('given no filter, when a list shows the board, then every work item shows, in the board’s order (FR-TK-09)', () => {
    // Act
    const view = arrangeView(settings(), BOARD, 'Normal');

    // Assert
    expect(view.groups).toEqual([{ key: '', name: '', tasks: [PAINT, SHOP, CALL, FILE] }]);
    expect(view).toMatchObject({ grouped: false, sorted: false, undated: null, fields: null });
  });
});

describe("a view's sorting and grouping, by type (UC-66 step 3, FR-VW-05, FR-TK-09)", () => {
  it.each([
    ['title', 'asc', ['Call the plumber', 'File taxes', 'Paint', 'Shop']],
    ['title', 'desc', ['Shop', 'Paint', 'File taxes', 'Call the plumber']],
    ['due', 'asc', ['File taxes', 'Shop', 'Paint', 'Call the plumber']],
    ['due', 'desc', ['Paint', 'Shop', 'File taxes', 'Call the plumber']],
    ['start', 'asc', ['Paint', 'Shop', 'Call the plumber', 'File taxes']],
    ['created', 'desc', ['File taxes', 'Paint', 'Call the plumber', 'Shop']],
  ])(
    'given a list sorted by %s %s, when shown, then the work items follow it, those without the field last',
    (field, direction, shown) => {
      // Act
      const view = arrangeView(settings({ sorting: { field, direction } as never }), BOARD, 'Normal');

      // Assert
      expect(titles(view.groups[0]?.tasks ?? [])).toEqual(shown);
      expect(view.sorted).toBe(true);
    },
  );

  it('given a table grouped by column and sorted by due date, when shown, then each column with work items is a group, sorted, with its fields', () => {
    // Act
    const view = arrangeView(
      settings({
        type: 'Table',
        grouping: { field: 'column' },
        sorting: { field: 'due', direction: 'asc' },
        columns: ['title', 'due'],
      }),
      BOARD,
      'Normal',
    );

    // Assert
    expect(view.groups.map((group) => [group.name, titles(group.tasks)])).toEqual([
      ['To do', ['Shop', 'Paint']],
      ['Doing', ['Call the plumber']],
      ['Done', ['File taxes']],
    ]);
    expect(view).toMatchObject({ grouped: true, fields: ['title', 'due'] });
  });

  it("given a table without columns, when shown, then it shows its project kind's default fields", () => {
    expect(arrangeView(settings({ type: 'Table' }), BOARD, 'Issue').fields).toEqual(defaultTableColumns('Issue'));
  });

  it('given a list grouped by state, when shown, then the open come first, a normal project’s others Done, an issue project’s Closed', () => {
    // Act
    const normal = arrangeView(settings({ grouping: { field: 'state' } }), BOARD, 'Normal');
    const issues = arrangeView(settings({ grouping: { field: 'state' } }), BOARD, 'Issue');

    // Assert
    expect(normal.groups.map((group) => [group.key, group.name, group.tasks.length])).toEqual([
      ['open', 'Open', 3],
      ['done', 'Done', 1],
    ]);
    expect(issues.groups.map((group) => group.name)).toEqual(['Open', 'Closed']);
  });

  it('given a list grouped by milestone, when shown, then each milestone is a group by title, and those without one last', () => {
    // Arrange
    const issues = {
      columns: [
        {
          id: 'todo',
          name: 'To do',
          tasks: [
            item('Loose', 'todo'),
            item('Zeta work', 'todo', { milestone: { id: 'm-z', title: 'zeta' } }),
            item('Alpha work', 'todo', { milestone: { id: 'm-a', title: 'Alpha' } }),
          ],
        },
      ],
    };

    // Act
    const view = arrangeView(settings({ grouping: { field: 'milestone' } }), issues, 'Issue');

    // Assert
    expect(view.groups.map((group) => [group.key, group.name, titles(group.tasks)])).toEqual([
      ['m-a', 'Alpha', ['Alpha work']],
      ['m-z', 'zeta', ['Zeta work']],
      [NO_MILESTONE, 'No milestone', ['Loose']],
    ]);
  });

  it('given a board view filtered, sorted and grouped, when shown, then it keeps its columns, filtered ones only, sorts each, and groups by nothing else', () => {
    // Act
    const view = arrangeView(
      settings({
        type: 'Board',
        filters: { columns: ['todo', 'done'], tags: ['home', 'errands'] },
        sorting: { field: 'title', direction: 'asc' },
        grouping: { field: 'state' },
      }),
      BOARD,
      'Normal',
    );

    // Assert
    expect(view.groups.map((group) => [group.key, group.name, titles(group.tasks)])).toEqual([
      ['todo', 'To do', ['Paint', 'Shop']],
      ['done', 'Done', []],
    ]);
    expect(view).toMatchObject({ grouped: false, sorted: true, count: 2 });
  });

  it('given a board whose column filter names only columns gone from it, when shown, then every column shows', () => {
    expect(
      arrangeView(settings({ type: 'Board', filters: { columns: ['removed'] } }), BOARD, 'Normal').groups.map(
        (group) => group.key,
      ),
    ).toEqual(['todo', 'doing', 'done']);
  });

  it('given a roadmap, when shown, then the dated work items come by their dates, the others apart, whatever the sorting', () => {
    // Act
    const view = arrangeView(
      settings({ type: 'Roadmap', sorting: { field: 'title', direction: 'desc' } }),
      BOARD,
      'Normal',
    );

    // Assert
    expect(titles(view.groups[0]?.tasks ?? [])).toEqual(['File taxes', 'Paint', 'Shop']);
    expect(titles(view.undated ?? [])).toEqual(['Call the plumber']);
    expect(view).toMatchObject({ sorted: false, grouped: false, count: 4 });
  });

  it('given a roadmap grouped by state and filtered, when shown, then its grouping is ignored, as its sorting is, and the undated are filtered too (UC-68)', () => {
    // Act
    const view = arrangeView(
      settings({ type: 'Roadmap', grouping: { field: 'state' }, filters: { tags: ['home'] } }),
      BOARD,
      'Normal',
    );

    // Assert
    expect(view.groups.map((group) => [group.name, titles(group.tasks)])).toEqual([['', ['Paint']]]);
    expect(view.grouped).toBe(false);
    expect(titles(view.undated ?? [])).toEqual(['Call the plumber']);
  });
});

describe('views merged from several devices (UC-66, decision of UC-30’s columns)', () => {
  function held(id: string, name: string, more: Partial<HeldView> = {}): HeldView {
    return { id, name, position: 0, removedAt: null, madeAt: 0, ...more };
  }

  it('given views, when settled, then they come by position, ties by id, and nothing changes', () => {
    // Act
    const settled = settleViews([
      held('b', 'Later', { position: 1 }),
      held('c', 'List', { position: 1 }),
      held('a', 'Board'),
    ]);

    // Assert
    expect(settled.views.map((view) => view.id)).toEqual(['a', 'b', 'c']);
    expect(settled.restored).toEqual([]);
    expect(settled.renamed.size).toBe(0);
  });

  it('given the last two views deleted on two devices, when settled, then the one deleted last comes back', () => {
    // Act
    const settled = settleViews([
      held('a', 'Board', { removedAt: 100 }),
      held('b', 'List', { position: 1, removedAt: 200 }),
      held('c', 'Old', { position: 2, removedAt: 50 }),
    ]);

    // Assert
    expect(settled.views.map((view) => view.name)).toEqual(['List']);
    expect(settled.restored).toEqual(['b']);
  });

  it('given two views of one name ignoring case, when settled, then the newer takes the next numbered name the project has not', () => {
    // Act
    const settled = settleViews([
      held('a', 'Due soon', { madeAt: 10 }),
      held('b', 'due SOON', { madeAt: 20, position: 1 }),
      held('c', 'Due soon 2', { madeAt: 5, position: 2 }),
    ]);

    // Assert
    expect(settled.views.map((view) => view.name)).toEqual(['Due soon', 'due SOON 3', 'Due soon 2']);
    expect([...settled.renamed]).toEqual([['b', 'due SOON 3']]);
  });

  it('given 21 views merged, when settled, then all are kept', () => {
    expect(
      settleViews(Array.from({ length: 21 }, (_, n) => held(`v${String(n).padStart(2, '0')}`, `View ${String(n)}`)))
        .views,
    ).toHaveLength(21);
  });
});
