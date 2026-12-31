import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { WorkItems } from '@mosaic/core';

import { createBoardStore } from '../stores/board-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-67 on the project's screen: a table view's columns picked and ordered (step 1), its cells edited in place by
// keyboard, each kind of field, saved as the work item's detail saves it (steps 2 and 3), a value refused keeping the old
// one and saying why, linked to its cell (AF-01), the header sorting and filtering the view (AF-02), and every cell
// reached and edited by keyboard alone as WAI-ARIA's grid has it (AF-03); a sync arriving mid-edit keeps what is typed.
// Dates are fixed days in 2030, never compared with a clock.

let device: ProjectsDevice;
let sync: FakeProjectsSync;

beforeEach(async () => {
  device = await projectsDevice();
  sync = new FakeProjectsSync();
});

afterEach(() => {
  device.close();
});

/**
 * Home with Paint (tagged house, from 2030-03-01, due 2030-03-20) and Shop (due 2030-03-15) in To do, Call (tagged house)
 * in Doing; shown as the table Sheet, with its default fields (Title, State, Column, Start, Due, Tags) and Estimate.
 */
async function home() {
  const project = await device.projects.create({ kind: 'Normal', name: 'Home' });
  const paint = await device.workItems.createTask({
    project: 'home',
    title: 'Paint',
    tags: ['house'],
    startDate: '2030-03-01',
    dueDate: '2030-03-20',
  });
  const shop = await device.workItems.createTask({ project: 'home', title: 'Shop', dueDate: '2030-03-15' });
  const call = await device.workItems.createTask({ project: 'home', title: 'Call', tags: ['house'] });
  const board = await device.projects.board(project.id);
  await device.workItems.moveTask(call.id, { column: board?.columns[1]?.id ?? '' });
  const sheet = await device.views.add('home', { name: 'Sheet', type: 'table' });
  await device.views.edit(sheet.id, { columns: ['title', 'state', 'column', 'start', 'due', 'tags', 'estimate'] });
  await device.views.use(sheet.id);
  return { project, paint, shop, call, sheet };
}

function show(key = 'home', withDetail = false, workItems: () => WorkItems = () => device.workItems) {
  const store = createBoardStore({
    projects: () => device.projects,
    workItems,
    views: () => device.views,
    milestones: () => device.milestones,
    sync,
  });
  const taskEditStore = withDetail
    ? createTaskEditStore({ workItems: () => device.workItems, notes: () => device.notes, sync: null })
    : undefined;
  render(<BoardScreen store={store} projectKey={key} {...(taskEditStore === undefined ? {} : { taskEditStore })} />);
  return store;
}

const grid = (name = 'Sheet') => screen.findByRole('grid', { name });

/** The headers' names, in order. */
function headers(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole('columnheader')
    .map((header) => header.textContent);
}

/** The work items' titles, row by row. */
function titles(table: HTMLElement): string[] {
  return within(table)
    .queryAllByRole('rowheader')
    .map((header) => header.textContent);
}

/** The cell of the row titled `title` under the header `header`. */
function cellOf(table: HTMLElement, title: string, header: string): HTMLElement {
  const at = headers(table).indexOf(header);
  const row = within(table)
    .getAllByRole('row')
    .find((each) => within(each).queryByRole('rowheader')?.textContent === title);
  const found = row?.querySelectorAll<HTMLElement>('td')[at];
  if (found === undefined) {
    throw new Error(`No cell ${title} / ${header}`);
  }
  return found;
}

/** Focuses the cell of `title` under `header`, as arrow keys would reach it. */
/** What has the focus in the cell of `title` under `header`: the cell, or its one control (a task's Done box). */
function targetOf(table: HTMLElement, title: string, header: string): HTMLElement {
  const found = cellOf(table, title, header);
  return found.querySelector<HTMLElement>('[data-row]') ?? found;
}

/** Focuses the cell of `title` under `header`, as arrow keys would reach it. */
function focusCell(table: HTMLElement, title: string, header: string): HTMLElement {
  const found = targetOf(table, title, header);
  found.focus();
  return found;
}

describe('BoardScreen table columns (UC-67 step 1, FR-VW-05)', () => {
  it('given Table columns, when a field is added, moved left and another removed, then the table and the view follow', async () => {
    // Arrange
    const { sheet } = await home();
    show();
    const table = await grid();
    await userEvent.click(screen.getByRole('button', { name: 'Table columns' }));
    const picker = screen.getByRole('region', { name: 'Table columns' });

    // Act
    await userEvent.selectOptions(within(picker).getByLabelText('Field to add'), 'Number');
    await userEvent.click(within(picker).getByRole('button', { name: 'Add column' }));
    await waitFor(() => {
      expect(headers(table)).toContain('Number');
    });
    await userEvent.click(within(picker).getByRole('button', { name: 'Move Estimate right' }));
    await waitFor(() => {
      expect(headers(table).at(-1)).toBe('Estimate');
    });
    await userEvent.click(within(picker).getByRole('button', { name: 'Remove State' }));

    // Assert
    await waitFor(() => {
      expect(headers(table)).toEqual(['Title', 'Column', 'Start', 'Due', 'Tags', 'Number', 'Estimate']);
    });
    expect((await device.views.get(sheet.id))?.columns).toEqual([
      'title',
      'column',
      'start',
      'due',
      'tags',
      'number',
      'estimate',
    ]);
    expect(
      within(within(picker).getByRole('list', { name: 'Columns shown' }))
        .getAllByRole('listitem')
        .map((item) => item.firstChild?.textContent),
    ).toEqual(['Title', 'Column', 'Start', 'Due', 'Tags', 'Number', 'Estimate']);
  });

  it('given a field’s move button focused, when Enter moves it to the first place, then the focus stays on that field', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    await userEvent.click(screen.getByRole('button', { name: 'Table columns' }));
    const picker = screen.getByRole('region', { name: 'Table columns' });
    within(picker).getByRole('button', { name: 'Move State left' }).focus();

    // Act
    await userEvent.keyboard('{Enter}');

    // Assert: State is first, its Move left no longer offered, so its Move right has the focus.
    await waitFor(() => {
      expect(headers(table)[0]).toBe('State');
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(within(picker).getByRole('button', { name: 'Move State right' }));
    });
    expect(within(picker).getByRole('button', { name: 'Move State left' }).hasAttribute('disabled')).toBe(true);
  });

  it('given a field removed by keyboard, when it is gone, then the focus goes to the next field’s Remove', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    await userEvent.click(screen.getByRole('button', { name: 'Table columns' }));
    const picker = screen.getByRole('region', { name: 'Table columns' });
    within(picker).getByRole('button', { name: 'Remove Start' }).focus();

    // Act
    await userEvent.keyboard('{Enter}');

    // Assert
    await waitFor(() => {
      expect(headers(table)).not.toContain('Start');
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(within(picker).getByRole('button', { name: 'Remove Due' }));
    });
  });

  it('given its own columns, when Default columns is pressed, then the table shows its kind’s default fields', async () => {
    // Arrange
    const { sheet } = await home();
    show();
    const table = await grid();
    await userEvent.click(screen.getByRole('button', { name: 'Table columns' }));

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Default columns' }));

    // Assert
    await waitFor(() => {
      expect(headers(table)).toEqual(['Title', 'State', 'Column', 'Start', 'Due', 'Tags']);
    });
    expect((await device.views.get(sheet.id))?.columns).toBeNull();
  });

  it('given one field left, when the picker shows, then it cannot be removed, and Close closes the picker', async () => {
    // Arrange
    const { sheet } = await home();
    await device.views.edit(sheet.id, { columns: ['title'] });
    show();
    await grid();
    await userEvent.click(screen.getByRole('button', { name: 'Table columns' }));
    const picker = screen.getByRole('region', { name: 'Table columns' });

    // Act
    const removable = !within(picker).getByRole('button', { name: 'Remove Title' }).hasAttribute('disabled');
    await userEvent.click(within(picker).getByRole('button', { name: 'Close' }));

    // Assert
    expect(removable).toBe(false);
    expect(screen.queryByRole('region', { name: 'Table columns' })).toBeNull();
  });

  it('given a list, when shown, then it offers no Table columns', async () => {
    // Arrange
    await home();
    await device.views.use((await device.views.add('home', { name: 'All', type: 'list' })).id);

    // Act
    show();

    // Assert
    expect(await screen.findByRole('list', { name: 'Work items' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Table columns' })).toBeNull();
  });
});

describe('BoardScreen table, its look', () => {
  it('given a table, when shown, then its words may wrap and its dates and facts stay on a line', async () => {
    // Arrange
    await home();

    // Act
    show();

    // Assert
    const table = await grid();
    const classes = ['Title', 'State', 'Column', 'Start', 'Due', 'Tags', 'Estimate'].map(
      (header) => cellOf(table, 'Paint', header).className,
    );
    expect(classes).toEqual(['view-table-title', '', 'view-table-words', '', '', 'view-table-words', '']);
  });

  it('given a header’s menu, when open, then its buttons are small, and those that sort are quiet', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();

    // Act
    await userEvent.click(within(table).getByRole('button', { name: 'Due' }));

    // Assert
    const menu = screen.getByRole('dialog', { name: 'Due column' });
    const classOf = (name: string) => within(menu).getByRole('button', { name }).className;
    expect(classOf('Sort ascending')).toBe('button-quiet button-small');
    expect(classOf('Sort descending')).toBe('button-quiet button-small');
    expect(classOf('Apply filter')).toBe('button-small');
    expect(classOf('Close')).toBe('button-small');
  });

  it('given the column picker, when open, then its buttons are small, and none looks like a deletion', async () => {
    // Arrange
    await home();
    show();
    await grid();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Table columns' }));

    // Assert
    const picker = screen.getByRole('region', { name: 'Table columns' });
    const classOf = (name: string) => within(picker).getByRole('button', { name }).className;
    expect(['Move State left', 'Move State right', 'Remove State'].map(classOf)).toEqual(
      Array(3).fill('button-quiet button-small'),
    );
    expect(['Add column', 'Default columns', 'Close'].map(classOf)).toEqual(Array(3).fill('button-small'));
  });
});

describe('BoardScreen table as a grid (UC-67 AF-03)', () => {
  it('given a table, when shown, then it is a grid of column headers, a row header per work item, and one tab stop', async () => {
    // Arrange
    await home();

    // Act
    show();

    // Assert
    const table = await grid();
    expect(headers(table)).toEqual(['Title', 'State', 'Column', 'Start', 'Due', 'Tags', 'Estimate']);
    expect(titles(table)).toEqual(['Paint', 'Shop', 'Call']);
    expect(table.getAttribute('aria-describedby')).not.toBeNull();
    expect(document.getElementById(table.getAttribute('aria-describedby') ?? '')?.textContent).toContain(
      'Enter or F2 edits the cell focused',
    );
    expect(table.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
    expect(cellOf(table, 'Paint', 'State').getAttribute('aria-readonly')).toBeNull();
    expect(within(cellOf(table, 'Paint', 'State')).getByRole('checkbox', { name: 'Done: Paint' })).toBeTruthy();
    expect(cellOf(table, 'Paint', 'Due').getAttribute('aria-readonly')).toBeNull();
  });

  it('given a cell focused, when the arrow keys, Home, End and Control with them are pressed, then the focus moves cell by cell', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'State');

    // Act and Assert
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(cellOf(table, 'Paint', 'Column'));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Column'));
    await userEvent.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(targetOf(table, 'Shop', 'State'));
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Estimate'));
    await userEvent.keyboard('{Home}');
    expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Title'));
    await userEvent.keyboard('{Control>}{End}{/Control}');
    expect(document.activeElement).toBe(cellOf(table, 'Call', 'Estimate'));
    await userEvent.keyboard('{Control>}{Home}{/Control}');
    expect(document.activeElement).toBe(within(table).getByRole('button', { name: 'Title' }));
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(cellOf(table, 'Paint', 'Title'));
    expect(cellOf(table, 'Paint', 'Title').getAttribute('tabindex')).toBe('0');
    expect(table.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it('given a grouped table, when moving down, then the groups’ own rows are passed over', async () => {
    // Arrange
    const { sheet } = await home();
    await device.views.edit(sheet.id, { grouping: { field: 'column' } });
    show();
    const table = await grid();
    focusCell(table, 'Shop', 'Title');

    // Act
    await userEvent.keyboard('{ArrowDown}');

    // Assert
    expect(document.activeElement).toBe(cellOf(table, 'Call', 'Title'));
    expect(within(table).getByRole('rowgroup', { name: 'Doing' })).toBeTruthy();
  });

  it('given a task’s Done box, when Enter or F2 is pressed, then no editor opens and nothing changes', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'State');

    // Act
    await userEvent.keyboard('{Enter}{F2}');

    // Assert
    expect(within(table).queryByRole('textbox')).toBeNull();
    expect(within(table).queryByRole('combobox')).toBeNull();
    expect(within(table).getByRole('checkbox', { name: 'Done: Paint' })).toHaveProperty('checked', false);
  });
});

describe('BoardScreen table state cells (UC-67, UC-34 AF-01 and AF-02, UC-63)', () => {
  it('given a task’s Done box, when Space ticks it and then unticks it, then it is done in the last column, then open in the first, each said', async () => {
    // Arrange
    const { shop } = await home();
    show();
    const table = await grid();
    const box = focusCell(table, 'Shop', 'State');

    // Act
    await userEvent.keyboard(' ');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Shop', 'Column').textContent).toBe('Done');
    });
    expect(cellOf(table, 'Shop', 'State').textContent).toBe('Done');
    expect(screen.getByRole('status').textContent).toBe('Moved “Shop” to Done, 1 of 1. It is done.');
    expect(await device.workItems.task(shop.id)).toMatchObject({ done: true });
    await waitFor(() => {
      expect(document.activeElement).toBe(targetOf(table, 'Shop', 'State'));
    });
    expect(box.isConnected ? box : targetOf(table, 'Shop', 'State')).toHaveProperty('checked', true);

    // Act
    await userEvent.keyboard(' ');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Shop', 'Column').textContent).toBe('To do');
    });
    expect(cellOf(table, 'Shop', 'State').textContent).toBe('Open');
    expect(screen.getByRole('status').textContent).toBe('Moved “Shop” to To do, 2 of 2. It is open again.');
    expect(await device.workItems.task(shop.id)).toMatchObject({ done: false });

    // Act: on to the next cell.
    await waitFor(() => {
      expect(document.activeElement).toBe(targetOf(table, 'Shop', 'State'));
    });
    await userEvent.keyboard('{ArrowRight}');

    // Assert: the focus stays where the keys take it.
    expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Column'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Column'));
  });

  it('given an issue’s state cell, when it is closed as not planned, its reason changed and it is reopened by keyboard, then each is saved and said', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await device.views.use((await device.views.add('app', { name: 'Issues', type: 'table' })).id);
    show('app');
    const table = await grid('Issues');
    expect(within(cellOf(table, 'Fix the login', 'State')).queryByRole('checkbox')).toBeNull();
    const pick = async (label: string) => {
      focusCell(table, 'Fix the login', 'State');
      await userEvent.keyboard('{Enter}');
      const state = within(table).getByRole('combobox', { name: 'State of “Fix the login”' });
      await userEvent.selectOptions(state, label);
      await userEvent.keyboard('{Enter}');
    };

    // Act: closed as not planned.
    focusCell(table, 'Fix the login', 'State');
    await userEvent.keyboard('{Enter}');
    const offered = within(within(table).getByRole('combobox', { name: 'State of “Fix the login”' }))
      .getAllByRole('option')
      .map((option) => option.textContent);
    await userEvent.keyboard('{Escape}');
    await pick('Closed — not planned');

    // Assert
    expect(offered).toEqual(['Open', 'Closed — completed', 'Closed — not planned']);
    await waitFor(() => {
      expect(cellOf(table, 'Fix the login', 'State').textContent).toBe('Closed — not planned');
    });
    expect(cellOf(table, 'Fix the login', 'Column').textContent).toBe('Closed');
    expect(screen.getByRole('status').textContent).toBe(
      'Moved “Fix the login” to Closed, 1 of 1. It is closed as not planned.',
    );

    // Act: its reason changed, in its place.
    await pick('Closed — completed');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Fix the login', 'State').textContent).toBe('Closed — completed');
    });
    expect(screen.getByRole('status').textContent).toBe('“Fix the login” is closed as completed now.');

    // Act: reopened.
    await pick('Open');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Fix the login', 'State').textContent).toBe('Open');
    });
    expect(cellOf(table, 'Fix the login', 'Column').textContent).toBe('To do');
    expect(screen.getByRole('status').textContent).toBe('Moved “Fix the login” to To do, 1 of 1. It is open again.');
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: false, closeReason: null });
  });

  it('given a tick refused, when Space ticks the Done box, then the box stays unticked and the cell says why, linked to it', async () => {
    // Arrange
    const { paint } = await home();
    const refusing = new Proxy(device.workItems, {
      get(target, name, receiver) {
        return name === 'completeTask'
          ? () => Promise.reject(new Error('unavailable'))
          : (Reflect.get(target, name, receiver) as unknown);
      },
    });
    show('home', false, () => refusing);
    const table = await grid();
    focusCell(table, 'Paint', 'State');

    // Act
    await userEvent.keyboard(' ');

    // Assert
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('The task cannot be moved right now. Try again.');
    const cell = cellOf(table, 'Paint', 'State');
    expect(cell.getAttribute('aria-invalid')).toBe('true');
    expect(cell.getAttribute('aria-describedby')).toBe(alert.id);
    expect(within(cell).getByRole('checkbox')).toHaveProperty('checked', false);
    expect((await device.workItems.task(paint.id))?.done).toBe(false);
  });
});

describe('BoardScreen table cells edited (UC-67 steps 2 and 3, FR-VW-06)', () => {
  it('given a title cell, when Enter edits it, a title is typed and Enter saves, then the task holds it and the focus is back on the cell', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'Title');

    // Act
    await userEvent.keyboard('{Enter}');
    const input = within(table).getByRole('textbox', { name: 'Title of “Paint”' });
    const focused = document.activeElement === input;
    await userEvent.clear(input);
    await userEvent.type(input, 'Paint the hall{Enter}');

    // Assert
    expect(focused).toBe(true);
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint the hall', 'Shop', 'Call']);
    });
    expect((await device.workItems.task(paint.id))?.title).toBe('Paint the hall');
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Paint the hall', 'Title'));
    });
  });

  it('given a cell edited with F2, when Escape is pressed, then nothing is saved, the old value shows and the cell has the focus', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'Tags');

    // Act
    await userEvent.keyboard('{F2}');
    const input = within(table).getByRole('textbox', { name: 'Tags of “Paint”' });
    await userEvent.type(input, ', garden');
    await userEvent.keyboard('{Escape}');

    // Assert
    expect(within(table).queryByRole('textbox')).toBeNull();
    expect(cellOf(table, 'Paint', 'Tags').textContent).toBe('house');
    expect((await device.workItems.task(paint.id))?.tags).toEqual(['house']);
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Paint', 'Tags'));
    });
  });

  it('given tags typed, when Tab saves, then they are the task’s and the focus goes to the next cell', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'Tags');

    // Act
    await userEvent.keyboard('{Enter}');
    const input = within(table).getByRole('textbox', { name: 'Tags of “Paint”' });
    await userEvent.clear(input);
    await userEvent.type(input, 'garden, paint');
    await userEvent.keyboard('{Tab}');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Paint', 'Tags').textContent).toBe('garden, paint');
    });
    expect((await device.workItems.task(paint.id))?.tags).toEqual(['garden', 'paint']);
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Paint', 'Estimate'));
    });
  });

  it('given a start and a due date with its time, when edited, then Tab passes from the date to the time, and each is saved', async () => {
    // Arrange
    const { shop } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Shop', 'Start');
    await userEvent.keyboard('{Enter}');
    fireEvent.change(within(table).getByLabelText('Start date of “Shop”'), { target: { value: '2030-03-02' } });
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(cellOf(table, 'Shop', 'Start').textContent).toBe('2030-03-02');
    });
    focusCell(table, 'Shop', 'Due');

    // Act
    await userEvent.keyboard('{Enter}');
    fireEvent.change(within(table).getByLabelText('Due date of “Shop”'), { target: { value: '2030-03-16' } });
    await userEvent.keyboard('{Tab}');
    const time = within(table).getByLabelText('Due time of “Shop”');
    const onTime = document.activeElement === time;
    fireEvent.change(time, { target: { value: '09:30' } });
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(onTime).toBe(true);
    await waitFor(() => {
      expect(cellOf(table, 'Shop', 'Due').textContent).toBe('2030-03-16 09:30');
    });
    expect(await device.workItems.task(shop.id)).toMatchObject({
      startDate: '2030-03-02',
      dueDate: '2030-03-16',
      dueTime: '09:30',
    });
  });

  it('given an estimate typed, when Shift+Tab saves, then it is the task’s and the focus goes to the cell before', async () => {
    // Arrange
    const { call } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Call', 'Estimate');

    // Act
    await userEvent.keyboard('{Enter}');
    await userEvent.type(within(table).getByRole('textbox', { name: 'Estimate of “Call”' }), '4');
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Call', 'Estimate').textContent).toBe('4');
    });
    expect((await device.workItems.task(call.id))?.estimate).toBe(4);
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Call', 'Tags'));
    });
  });

  it('given a column cell, when the last column is picked, then the task is done there and the move is said (UC-34)', async () => {
    // Arrange
    const { shop } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Shop', 'Column');

    // Act
    await userEvent.keyboard('{Enter}');
    await userEvent.selectOptions(within(table).getByRole('combobox', { name: 'Column of “Shop”' }), 'Done');
    await userEvent.keyboard('{Enter}');

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Shop', 'State').textContent).toBe('Done');
    });
    expect(cellOf(table, 'Shop', 'Column').textContent).toBe('Done');
    expect(await device.workItems.task(shop.id)).toMatchObject({ done: true });
    expect(screen.getByText('Moved “Shop” to Done, 1 of 1.', { exact: false })).toBeTruthy();
  });

  it('given the same value, when saved, then nothing is written and the cell has the focus back', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    focusCell(table, 'Shop', 'Column');

    // Act
    await userEvent.keyboard('{Enter}{Enter}');

    // Assert
    expect(within(table).queryByRole('combobox')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Column'));
    });
  });

  it('given an issue project, when an issue’s milestone and column cells are edited, then it is in the milestone and closed (UC-63)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const beta = await device.milestones.create('app', { title: 'Beta' });
    const old = await device.milestones.create('app', { title: 'Alpha' });
    await device.milestones.close(old.id);
    const sheet = await device.views.add('app', { name: 'Issues', type: 'table' });
    await device.views.use(sheet.id);
    show('app');
    const table = await grid('Issues');
    expect(headers(table)).toEqual(['Number', 'Title', 'State', 'Column', 'Start', 'Due', 'Tags', 'Milestone']);
    expect(cellOf(table, 'Fix the login', 'Number').getAttribute('aria-readonly')).toBe('true');
    focusCell(table, 'Fix the login', 'Milestone');

    // Act
    await userEvent.keyboard('{Enter}');
    const milestone = within(table).getByRole('combobox', { name: 'Milestone of “Fix the login”' });
    const offered = within(milestone)
      .getAllByRole('option')
      .map((option) => option.textContent);
    await userEvent.selectOptions(milestone, 'Beta');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => {
      expect(cellOf(table, 'Fix the login', 'Milestone').textContent).toBe('Beta');
    });
    focusCell(table, 'Fix the login', 'Column');
    await userEvent.keyboard('{Enter}');
    await userEvent.selectOptions(within(table).getByRole('combobox', { name: 'Column of “Fix the login”' }), 'Closed');
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(offered).toEqual(['No milestone', 'Beta']);
    await waitFor(() => {
      expect(cellOf(table, 'Fix the login', 'State').textContent).toBe('Closed — completed');
    });
    expect(await device.workItems.task(issue.id)).toMatchObject({
      done: true,
      closeReason: 'Completed',
      milestone: { id: beta.id },
    });
  });

  it('given a cell edited, when another cell is clicked, then the edit is saved', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const table = await grid();
    await userEvent.dblClick(cellOf(table, 'Paint', 'Estimate'));

    // Act
    await userEvent.type(within(table).getByRole('textbox', { name: 'Estimate of “Paint”' }), '2');
    await userEvent.click(cellOf(table, 'Shop', 'Title'));

    // Assert
    await waitFor(() => {
      expect(cellOf(table, 'Paint', 'Estimate').textContent).toBe('2');
    });
    expect((await device.workItems.task(paint.id))?.estimate).toBe(2);
    expect(document.activeElement).toBe(cellOf(table, 'Shop', 'Title'));
  });

  it('given the detail offered, when a row’s Open is pressed, then the work item’s detail opens', async () => {
    // Arrange
    await home();
    show('home', true);
    const table = await grid();

    // Act
    await userEvent.click(within(table).getByRole('button', { name: 'Open “Shop”' }));

    // Assert
    expect(await screen.findByRole('form', { name: 'Task details' })).toBeTruthy();
    expect(headers(table).at(-1)).toBe('Details');
  });
});

describe('BoardScreen table values refused (UC-67 AF-01)', () => {
  it('given an empty title, when saved, then the old title stays and the cell says the detail’s words, linked to it', async () => {
    // Arrange
    const { paint } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'Title');

    // Act
    await userEvent.keyboard('{Enter}');
    await userEvent.clear(within(table).getByRole('textbox', { name: 'Title of “Paint”' }));
    await userEvent.keyboard('{Enter}');

    // Assert
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('A task needs a title.');
    const cell = cellOf(table, 'Paint', 'Title');
    expect(cell.getAttribute('aria-invalid')).toBe('true');
    expect(cell.getAttribute('aria-describedby')).toBe(alert.id);
    expect((await device.workItems.task(paint.id))?.title).toBe('Paint');
    await waitFor(() => {
      expect(document.activeElement).toBe(cell);
    });
  });

  it('given an estimate below 1, then a start after the due date, when saved, then each cell says why and the next edit clears it', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'Estimate');
    await userEvent.keyboard('{Enter}');
    await userEvent.type(within(table).getByRole('textbox', { name: 'Estimate of “Paint”' }), '0{Enter}');
    const estimate = (await screen.findByRole('alert')).textContent;
    focusCell(table, 'Paint', 'Start');

    // Act
    await userEvent.keyboard('{Enter}');
    const cleared = screen.queryByRole('alert');
    fireEvent.change(within(table).getByLabelText('Start date of “Paint”'), { target: { value: '2030-04-01' } });
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(estimate).toBe('The estimate is a whole number of Pomodoro sessions, at least 1.');
    expect(cleared).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(
        'The start date is after the due date: start on the due date or before.',
      );
    });
    expect(cellOf(table, 'Paint', 'Start').textContent).toBe('2030-03-01');
    expect(cellOf(table, 'Paint', 'Start').getAttribute('aria-invalid')).toBe('true');
    expect(cellOf(table, 'Paint', 'Estimate').getAttribute('aria-invalid')).toBeNull();
  });
});

describe('BoardScreen table header sorting and filtering (UC-67 AF-02)', () => {
  it('given the Due header, when it sorts descending by keyboard, then the rows follow, the header says so and the view keeps it', async () => {
    // Arrange
    const { sheet } = await home();
    show();
    const table = await grid();
    within(table).getByRole('button', { name: 'Due' }).focus();

    // Act
    await userEvent.keyboard('{Enter}');
    const menu = screen.getByRole('dialog', { name: 'Due column' });
    const first = document.activeElement === within(menu).getByRole('button', { name: 'Sort ascending' });
    await userEvent.click(within(menu).getByRole('button', { name: 'Sort descending' }));

    // Assert
    expect(first).toBe(true);
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint', 'Shop', 'Call']);
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(table).getByRole('columnheader', { name: 'Due' }).getAttribute('aria-sort')).toBe('descending');
    expect((await device.views.get(sheet.id))?.sorting).toEqual({ field: 'due', direction: 'desc' });
    expect(document.activeElement).toBe(within(table).getByRole('button', { name: 'Due' }));
  });

  it('given a sorting, when No sorting is pressed, then the board order is back', async () => {
    // Arrange
    const { sheet } = await home();
    await device.views.edit(sheet.id, { sorting: { field: 'title', direction: 'asc' } });
    show();
    const table = await grid();
    expect(titles(table)).toEqual(['Call', 'Paint', 'Shop']);

    // Act
    await userEvent.click(within(table).getByRole('button', { name: 'Title' }));
    await userEvent.click(screen.getByRole('button', { name: 'No sorting' }));

    // Assert
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint', 'Shop', 'Call']);
    });
    expect((await device.views.get(sheet.id))?.sorting).toBeNull();
  });

  it('given the Tags header, when it filters by a tag, then only those rows show, the header says it is filtered, and Clear filter takes it off', async () => {
    // Arrange
    const { sheet } = await home();
    show();
    const table = await grid();

    // Act
    await userEvent.click(within(table).getByRole('button', { name: 'Tags' }));
    const menu = screen.getByRole('dialog', { name: 'Tags column' });
    await userEvent.type(within(menu).getByLabelText('Tags'), 'HOUSE');
    await userEvent.click(within(menu).getByRole('button', { name: 'Apply filter' }));
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint', 'Call']);
    });
    const kept = (await device.views.get(sheet.id))?.filters;
    const described = within(table).getByRole('button', { name: 'Tags' }).getAttribute('aria-describedby');
    await userEvent.click(within(table).getByRole('button', { name: 'Tags' }));
    await userEvent.click(screen.getByRole('button', { name: 'Clear filter' }));

    // Assert
    expect(kept).toEqual({ tags: ['HOUSE'] });
    expect(document.getElementById(described ?? '')?.textContent).toBe('Filtered.');
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint', 'Shop', 'Call']);
    });
    expect((await device.views.get(sheet.id))?.filters).toEqual({});
  });

  it.each([
    ['Title', 'Text in the title or description', 'sho', ['Shop']],
    ['State', 'State', 'Open', ['Paint', 'Shop', 'Call']],
  ])('given the %s header, when it filters, then the rows follow', async (header, label, value, expected) => {
    // Arrange
    await home();
    show();
    const table = await grid();
    await userEvent.click(within(table).getByRole('button', { name: header }));
    const menu = screen.getByRole('dialog', { name: `${header} column` });

    // Act
    const control = within(menu).getByLabelText(label);
    if (control instanceof HTMLSelectElement) {
      await userEvent.selectOptions(control, value);
    } else {
      await userEvent.type(control, value);
    }
    await userEvent.click(within(menu).getByRole('button', { name: 'Apply filter' }));

    // Assert
    await waitFor(() => {
      expect(titles(table)).toEqual(expected);
    });
  });

  it('given the Column and Due headers, when they filter, then only the rows in the column and the dates show; none left, the header stays', async () => {
    // Arrange
    const { sheet } = await home();
    show();
    const table = await grid();

    // Act
    await userEvent.click(within(table).getByRole('button', { name: 'Column' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'To do' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply filter' }));
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint', 'Shop']);
    });
    await userEvent.click(within(table).getByRole('button', { name: 'Due' }));
    const menu = screen.getByRole('dialog', { name: 'Due column' });
    fireEvent.change(within(menu).getByLabelText('From'), { target: { value: '2030-04-01' } });
    await userEvent.click(within(menu).getByRole('button', { name: 'Apply filter' }));

    // Assert
    await waitFor(() => {
      expect(titles(table)).toEqual([]);
    });
    expect(headers(table)).toEqual(['Title', 'State', 'Column', 'Start', 'Due', 'Tags', 'Estimate']);
    expect(screen.getByText('No work items in this view.')).toBeTruthy();
    expect((await device.views.get(sheet.id))?.filters).toMatchObject({ due: { from: '2030-04-01', to: null } });
  });

  it('given a header’s menu, when Escape is pressed, then it closes, the focus back on the header', async () => {
    // Arrange
    await home();
    show();
    const table = await grid();
    within(table).getByRole('button', { name: 'Start' }).focus();
    await userEvent.keyboard('{Enter}');

    // Act
    await userEvent.keyboard('{Escape}');

    // Assert
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(within(table).getByRole('button', { name: 'Start' }));
  });

  it('given an issue project, when the Milestone header filters by none, then only the issues without one show', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: beta.id });
    await device.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    await device.views.use((await device.views.add('app', { name: 'Issues', type: 'table' })).id);
    show('app');
    const table = await grid('Issues');

    // Act
    await userEvent.click(within(table).getByRole('button', { name: 'Milestone' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'No milestone' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply filter' }));

    // Assert
    await waitFor(() => {
      expect(titles(table)).toEqual(['Add dark mode']);
    });
  });

  it('given a table sorted by title, when a row’s title is edited to sort last, then it moves there and the focus follows it', async () => {
    // Arrange
    const { sheet } = await home();
    await device.views.edit(sheet.id, { sorting: { field: 'title', direction: 'asc' } });
    show();
    const table = await grid();
    focusCell(table, 'Call', 'Title');

    // Act
    await userEvent.keyboard('{Enter}');
    const input = within(table).getByRole('textbox', { name: 'Title of “Call”' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Zip up');
    const whileEditing = titles(table);
    await userEvent.keyboard('{Enter}');

    // Assert: the row stays while edited, then moves, the focus with it.
    expect(whileEditing).toEqual(['', 'Paint', 'Shop']);
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint', 'Shop', 'Zip up']);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Zip up', 'Title'));
    });
  });

  it('given a table filtered by a tag, when a row’s tag is edited off it, then it leaves, said, and the focus goes to the row in its place', async () => {
    // Arrange
    const { sheet } = await home();
    await device.views.edit(sheet.id, { filters: { tags: ['house'] } });
    show();
    const table = await grid();
    focusCell(table, 'Paint', 'Tags');

    // Act
    await userEvent.keyboard('{Enter}');
    const input = within(table).getByRole('textbox', { name: 'Tags of “Paint”' });
    await userEvent.clear(input);
    await userEvent.type(input, 'garden{Enter}');

    // Assert
    await waitFor(() => {
      expect(titles(table)).toEqual(['Call']);
    });
    expect(screen.getByRole('status').textContent).toBe(
      'Saved “Paint”: it no longer shows in this view, its filters leaving it out.',
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(cellOf(table, 'Call', 'Tags'));
    });
  });
});

describe('BoardScreen table and a sync meanwhile (UC-67, as UC-33 AF-02)', () => {
  it('given a title being typed, when another device’s change to the row arrives, then the typing stays, the row too, and the save wins its field', async () => {
    // Arrange
    const { paint, sheet } = await home();
    await device.views.edit(sheet.id, { sorting: { field: 'due', direction: 'asc' } });
    show();
    const table = await grid();
    expect(titles(table)).toEqual(['Shop', 'Paint', 'Call']);
    focusCell(table, 'Paint', 'Title');
    await userEvent.keyboard('{Enter}');
    const input = within(table).getByRole('textbox', { name: 'Title of “Paint”' });
    await userEvent.clear(input);
    await userEvent.type(input, 'Paint the hall');

    // Act: another device's change to its title and due date, brought by a sync.
    await device.workItems.editTask(paint.id, { title: 'Repaint', dueDate: '2030-03-10' });
    sync.synced(new Date('2030-03-01T10:00:00Z'));
    await waitFor(() => {
      expect(cellOf(table, '', 'Due').textContent).toBe('2030-03-10');
    });
    const typed = within(table).getByRole<HTMLInputElement>('textbox', { name: /^Title of/u }).value;
    const whileEditing = titles(table);
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(typed).toBe('Paint the hall');
    expect(whileEditing).toEqual(['Shop', '', 'Call']);
    await waitFor(() => {
      expect(titles(table)).toEqual(['Paint the hall', 'Shop', 'Call']);
    });
    expect(await device.workItems.task(paint.id)).toMatchObject({ title: 'Paint the hall', dueDate: '2030-03-10' });
  });

  it('given a cell open but untouched, when another device changes its value, then the editor shows the new one', async () => {
    // Arrange
    const { shop } = await home();
    show();
    const table = await grid();
    focusCell(table, 'Shop', 'Estimate');
    await userEvent.keyboard('{Enter}');

    // Act
    await device.workItems.editTask(shop.id, { estimate: 5 });
    sync.synced(new Date('2030-03-01T10:00:00Z'));

    // Assert
    await waitFor(() => {
      expect(within(table).getByRole<HTMLInputElement>('textbox', { name: 'Estimate of “Shop”' }).value).toBe('5');
    });
  });
});
