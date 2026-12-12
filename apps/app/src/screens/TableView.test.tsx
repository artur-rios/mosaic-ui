import type { BoardColumn, Project, Task } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import {
  cellChange,
  cellFieldsOf,
  cellText,
  gridMove,
  headerOffers,
  isEditable,
  isReadOnly,
  moveField,
} from './TableView';

// UC-67's table, what it decides alone: where a key takes the focus in the grid (AF-03), which cells are edited in place
// and what an edit saves (steps 2 and 3, the detail's own edit), what each header offers (AF-02), and a column moved
// (step 1). Dates are fixed days, never compared with a clock.

const task: Task = {
  id: 't',
  projectId: 'p',
  columnId: 'todo',
  position: 1,
  title: 'Paint',
  description: null,
  startDate: '2030-03-01',
  dueDate: '2030-03-20',
  dueTime: null,
  tags: ['house', 'Paint'],
  estimate: null,
  done: false,
  completedAt: null,
  createdAt: 1,
  links: [],
  subtasks: [],
  recurrence: null,
  plannedFor: null,
  kind: 'Task',
  number: null,
  closeReason: null,
  milestone: null,
};

const issue: Task = { ...task, kind: 'Issue', number: 12, milestone: { id: 'm', title: 'Beta', closed: false } };

const project = { key: 'app' } as Project;
const columns = [{ id: 'todo', name: 'To do' }] as BoardColumn[];

const cell = cellFieldsOf;

describe('gridMove (UC-67 AF-03)', () => {
  it.each([
    ['ArrowDown', false, { row: 2, column: 1 }],
    ['ArrowUp', false, { row: 0, column: 1 }],
    ['ArrowLeft', false, { row: 1, column: 0 }],
    ['ArrowRight', false, { row: 1, column: 2 }],
    ['Home', false, { row: 1, column: 0 }],
    ['End', false, { row: 1, column: 3 }],
    ['Home', true, { row: 0, column: 0 }],
    ['End', true, { row: 3, column: 3 }],
  ])('given a cell inside the grid, when %s (control %s) is pressed, then the focus goes to %o', (key, control, to) => {
    // Arrange
    const at = { row: 1, column: 1 };

    // Act
    const moved = gridMove(at, key, control, 3, 4);

    // Assert
    expect(moved).toEqual(to);
  });

  it.each([
    ['ArrowUp', { row: 0, column: 0 }],
    ['ArrowLeft', { row: 0, column: 0 }],
    ['ArrowDown', { row: 3, column: 3 }],
    ['ArrowRight', { row: 3, column: 3 }],
    ['Home', { row: 2, column: 0 }],
    ['End', { row: 2, column: 3 }],
  ])('given a cell at the grid’s edge, when %s is pressed, then the focus stays', (key, at) => {
    // Act
    const moved = gridMove(at, key, false, 3, 4);

    // Assert
    expect(moved).toBeNull();
  });

  it('given another key, when pressed, then it moves nothing', () => {
    // Act
    const moved = gridMove({ row: 1, column: 1 }, 'a', false, 3, 4);

    // Assert
    expect(moved).toBeNull();
  });
});

describe('moveField (UC-67 step 1)', () => {
  it('given a field, when moved left or right, then it trades places with its neighbour', () => {
    // Act
    const left = moveField(['title', 'state', 'due'], 'due', -1);
    const right = moveField(['title', 'state', 'due'], 'title', 1);

    // Assert
    expect(left).toEqual(['title', 'due', 'state']);
    expect(right).toEqual(['state', 'title', 'due']);
  });

  it('given a field at an edge, or one not shown, when moved past it, then nothing moves', () => {
    // Act
    const first = moveField(['title', 'state'], 'title', -1);
    const last = moveField(['title', 'state'], 'state', 1);
    const absent = moveField(['title', 'state'], 'due', 1);

    // Assert
    expect([first, last, absent]).toEqual([
      ['title', 'state'],
      ['title', 'state'],
      ['title', 'state'],
    ]);
  });
});

describe('isEditable, isReadOnly and headerOffers (UC-67 step 2, AF-02)', () => {
  it('given each field, when asked, then a task’s number, state (its Done box) and milestone have no editor, an issue’s state and milestone do', () => {
    // Act
    const forTask = (
      ['title', 'number', 'state', 'column', 'start', 'due', 'tags', 'milestone', 'estimate'] as const
    ).map((field) => isEditable(field, task));

    // Assert
    expect(forTask).toEqual([true, false, false, true, true, true, true, false, true]);
    expect(isEditable('milestone', issue)).toBe(true);
    expect(isEditable('state', issue)).toBe(true);
  });

  it('given each field, when asked, then only the number and a task’s milestone are read only', () => {
    // Act
    const forTask = (['number', 'state', 'milestone'] as const).map((field) => isReadOnly(field, task));
    const forIssue = (['number', 'state', 'milestone'] as const).map((field) => isReadOnly(field, issue));

    // Assert
    expect(forTask).toEqual([true, false, true]);
    expect(forIssue).toEqual([true, false, false]);
  });

  it('given each field, when its header is asked, then it sorts by a view’s sort fields and filters by its filters', () => {
    // Act
    const offers = (
      ['title', 'number', 'state', 'column', 'start', 'due', 'tags', 'milestone', 'estimate'] as const
    ).map((field) => headerOffers(field, 'Normal'));

    // Assert
    expect(offers).toEqual([
      { sort: true, filter: true },
      { sort: false, filter: false },
      { sort: false, filter: true },
      { sort: false, filter: true },
      { sort: true, filter: true },
      { sort: true, filter: true },
      { sort: false, filter: true },
      { sort: false, filter: false },
      { sort: false, filter: false },
    ]);
    expect(headerOffers('milestone', 'Issue')).toEqual({ sort: false, filter: true });
  });
});

describe('cellText (UC-67)', () => {
  it('given a due time, when its due cell is shown, then it follows the date; an issue shows its number', () => {
    // Act
    const due = cellText({ ...task, dueTime: '09:30' }, 'due', project, columns);
    const number = cellText(issue, 'number', project, columns);
    const draft = cellText({ ...issue, number: null }, 'number', project, columns);
    const closed = cellText({ ...issue, done: true, closeReason: 'NotPlanned' }, 'state', project, columns);
    const done = cellText({ ...task, done: true }, 'state', project, columns);

    // Assert
    expect([due, number, draft, closed, done]).toEqual([
      '2030-03-20 09:30',
      'app#12',
      'Draft',
      'Closed — not planned',
      'Done',
    ]);
  });
});

describe('cellChange (UC-67 step 3)', () => {
  it('given a title typed, when saved, then only the title is written', () => {
    // Act
    const change = cellChange('title', cell(task), { ...cell(task), title: 'Paint the hall' });

    // Assert
    expect(change).toEqual({ changes: { title: 'Paint the hall' } });
  });

  it('given tags typed, when saved, then those added and those removed are written as the detail writes them', () => {
    // Act
    const change = cellChange('tags', cell(task), { ...cell(task), tags: 'HOUSE, garden' });

    // Assert: one it has in other case is kept, as in the detail.
    expect(change).toEqual({ changes: { addTags: ['garden'], removeTags: ['Paint'] } });
  });

  it('given a due date and time typed, when saved, then both are written, emptied ones as none', () => {
    // Act
    const change = cellChange('due', cell(task), { ...cell(task), dueDate: '', dueTime: '10:00' });

    // Assert
    expect(change).toEqual({ changes: { dueDate: null, dueTime: '10:00' } });
  });

  it('given an estimate and a milestone typed, when saved, then each is written as the detail writes it', () => {
    // Act
    const estimate = cellChange('estimate', cell(task), { ...cell(task), estimate: '3' });
    const milestone = cellChange('milestone', cell(issue), { ...cell(issue), milestone: '' });

    // Assert
    expect(estimate).toEqual({ changes: { estimate: 3 } });
    expect(milestone).toEqual({ changes: { milestone: null } });
  });

  it('given another field typed too, when a cell is saved, then only its own field is written', () => {
    // Act
    const change = cellChange('start', cell(task), { ...cell(task), startDate: '2030-03-02', title: 'Other' });

    // Assert
    expect(change).toEqual({ changes: { startDate: '2030-03-02' } });
  });

  it('given an issue’s state picked, when saved, then it closes with its reason, changes it, or reopens it', () => {
    // Arrange
    const closed = { ...issue, done: true, closeReason: 'Completed' as const };

    // Act
    const close = cellChange('state', cell(issue), { ...cell(issue), state: 'NotPlanned' });
    const reason = cellChange('state', cell(closed), { ...cell(closed), state: 'NotPlanned' });
    const reopen = cellChange('state', cell(closed), { ...cell(closed), state: 'open' });
    const same = cellChange('state', cell(closed), cell(closed));

    // Assert
    expect([close, reason, reopen, same]).toEqual([
      { close: 'NotPlanned' },
      { close: 'NotPlanned' },
      { close: null },
      null,
    ]);
  });

  it('given a column picked, when saved, then it is a move; the same column or value is no change', () => {
    // Act
    const moved = cellChange('column', cell(task), { ...cell(task), column: 'done' });
    const same = cellChange('column', cell(task), cell(task));
    const untouched = cellChange('title', cell(task), cell(task));

    // Assert
    expect(moved).toEqual({ column: 'done' });
    expect(same).toBeNull();
    expect(untouched).toBeNull();
  });
});
