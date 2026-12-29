import type { Task } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoardStore } from '../stores/board-store';
import { projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';
import { placeOfViewMove } from './ProjectViews';

// UC-66 on the project's screen: its views to pick from, the one shown pressed (the one last shown on this device, or
// the first: FR-VW-08); New view (not at 20, AF-01), Rename view and Change view type, which keep its settings
// (FR-VW-04), View settings for its filters, sorting and grouping (FR-VW-05), and Delete view (not at its last, AF-02),
// confirmed. A list, a table and a roadmap show the same work items as the board (FR-TK-09), each as it arranges them.
// Dates are fixed days, never compared with a clock.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
});

afterEach(() => {
  device.close();
});

/** Home with Paint (tagged home, from 2026-12-01, due 2026-12-20) and Shop (due 2026-12-15) in To do, Call in Doing. */
async function home() {
  const project = await device.projects.create({ kind: 'Normal', name: 'Home' });
  await device.workItems.createTask({
    project: 'home',
    title: 'Paint',
    tags: ['home'],
    startDate: '2026-12-01',
    dueDate: '2026-12-20',
  });
  await device.workItems.createTask({ project: 'home', title: 'Shop', dueDate: '2026-12-15' });
  const call = await device.workItems.createTask({ project: 'home', title: 'Call', tags: ['home'] });
  const board = await device.projects.board(project.id);
  await device.workItems.moveTask(call.id, { column: board?.columns[1]?.id ?? '' });
}

function show() {
  const store = createBoardStore({
    projects: () => device.projects,
    workItems: () => device.workItems,
    views: () => device.views,
    milestones: () => device.milestones,
    sync: null,
  });
  const view = render(<BoardScreen store={store} projectKey="home" />);
  return { store, view };
}

const views = () => within(screen.getByRole('group', { name: 'Views' }));

const pressed = () =>
  views()
    .getAllByRole('button')
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent);

const cards = (list: HTMLElement) =>
  within(list)
    .queryAllByRole('article')
    .map((card) => card.getAttribute('aria-label'));

async function addView(name: string, type: string) {
  await userEvent.click(screen.getByRole('button', { name: 'New view' }));
  const form = screen.getByRole('form', { name: 'New view' });
  await userEvent.type(within(form).getByLabelText('Name'), name);
  await userEvent.selectOptions(within(form).getByLabelText('Type'), type);
  await userEvent.click(within(form).getByRole('button', { name: 'Add view' }));
}

async function openSettings() {
  await userEvent.click(screen.getByRole('button', { name: 'View settings' }));
  return screen.getByRole('form', { name: 'View settings' });
}

describe('BoardScreen views (UC-66 steps 1 and 2)', () => {
  it('given a project, when its screen opens, then its one view, Board, is pressed, and no Delete view is offered (AF-02)', async () => {
    // Arrange
    await home();

    // Act
    show();

    // Assert
    expect(await screen.findByRole('list', { name: 'Board' })).toBeTruthy();
    expect(pressed()).toEqual(['Board']);
    expect(screen.queryByRole('button', { name: 'Delete view' })).toBeNull();
  });

  it('given New view, when a list is added, then it is shown pressed, its work items listed in the board order', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });

    // Act
    await addView('Everything', 'List');

    // Assert
    const list = await screen.findByRole('list', { name: 'Work items' });
    expect(pressed()).toEqual(['Everything']);
    expect(cards(list)).toEqual(['Paint', 'Shop', 'Call']);
    expect(screen.queryByRole('list', { name: 'Board' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New column' })).toBeNull();
  });

  it('given a name another view has in other case, when added, then the name field says why (AF-03)', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });

    // Act
    await addView('board', 'List');

    // Assert
    const name = within(screen.getByRole('form', { name: 'New view' })).getByLabelText('Name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(
      document.getElementById((name.getAttribute('aria-describedby') ?? '').split(' ')[0] ?? '')?.textContent,
    ).toBe('Another view of this project already has this name (names are compared ignoring case).');
  });

  it('given 20 views, when the screen shows, then New view is not offered (AF-01)', async () => {
    // Arrange
    await home();
    for (let n = 2; n <= 20; n++) {
      await device.views.add('home', { name: `View ${String(n)}`, type: 'list' });
    }

    // Act
    show();

    // Assert
    expect(await screen.findByRole('list', { name: 'Board' })).toBeTruthy();
    expect(views().getAllByRole('button')).toHaveLength(20);
    expect(screen.queryByRole('button', { name: 'New view' })).toBeNull();
  });

  it('given a view shown, when the screen opens again, then it opens on that view (FR-VW-08)', async () => {
    // Arrange
    await home();
    const first = show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Plan', 'Roadmap');
    await screen.findByRole('grid', { name: 'Timeline' });
    first.view.unmount();

    // Act
    show();

    // Assert
    expect(await screen.findByRole('grid', { name: 'Timeline' })).toBeTruthy();
    expect(pressed()).toEqual(['Plan']);
  });
});

describe('BoardScreen view settings (UC-66 step 3, FR-VW-05)', () => {
  it('given a list, when filtered by a tag and sorted by due date descending, then it shows the matching ones so', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Home jobs', 'List');
    const form = await openSettings();

    // Act
    await userEvent.type(within(form).getByLabelText('Tags'), 'HOME');
    await userEvent.selectOptions(within(form).getByLabelText('Sort by'), 'Due date');
    await userEvent.selectOptions(within(form).getByLabelText('Direction'), 'Descending');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    await expect.poll(() => cards(screen.getByRole('list', { name: 'Work items' }))).toEqual(['Paint', 'Call']);
    expect(screen.queryByRole('form', { name: 'View settings' })).toBeNull();
  });

  it('given a list, when filtered by state, a due range and text, then only what matches every filter shows', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Soon', 'List');
    const form = await openSettings();

    // Act
    await userEvent.selectOptions(within(form).getByLabelText('State'), 'Open');
    await userEvent.type(within(form).getByLabelText('Due from'), '2026-12-10');
    await userEvent.type(within(form).getByLabelText('Due until'), '2026-12-31');
    await userEvent.type(within(form).getByLabelText('Text'), 'sho');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    await expect.poll(() => cards(screen.getByRole('list', { name: 'Work items' }))).toEqual(['Shop']);
  });

  it('given a list grouped by column, when shown, then each column with work items is a section of its own', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('By column', 'List');
    const form = await openSettings();

    // Act
    await userEvent.selectOptions(within(form).getByLabelText('Group by'), 'Column');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    const todo = await screen.findByRole('region', { name: 'To do' });
    expect(cards(todo)).toEqual(['Paint', 'Shop']);
    expect(cards(screen.getByRole('region', { name: 'Doing' }))).toEqual(['Call']);
    expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
  });

  it('given the board, when its filter names columns and it sorts by title, then only those columns show, their cards so; no grouping is offered', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    const form = await openSettings();
    expect(within(form).queryByLabelText('Group by')).toBeNull();

    // Act
    await userEvent.click(within(form).getByRole('checkbox', { name: 'To do' }));
    await userEvent.selectOptions(within(form).getByLabelText('Sort by'), 'Title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    const board = screen.getByRole('list', { name: 'Board' });
    await expect
      .poll(() =>
        within(board)
          .getAllByRole('listitem')
          .filter((item) => item.classList.contains('board-column'))
          .map((column) => column.getAttribute('aria-label')),
      )
      .toEqual(['To do']);
    expect(cards(screen.getByRole('list', { name: 'Tasks in To do' }))).toEqual(['Paint', 'Shop']);
  });
});

describe('BoardScreen view settings of an issue project (UC-66 step 3)', () => {
  it('given an issue project with a milestone, when its settings open, then they filter by labels and milestones, none included, and group by milestone', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.milestones.create('app', { title: 'Beta' });
    await device.views.add('app', { name: 'Triage', type: 'list' });
    const store = createBoardStore({
      projects: () => device.projects,
      workItems: () => device.workItems,
      views: () => device.views,
      milestones: () => device.milestones,
      sync: null,
    });
    render(<BoardScreen store={store} projectKey="app" />);
    await screen.findByRole('group', { name: 'Views' });

    // Act
    await userEvent.click(views().getByRole('button', { name: 'Triage' }));
    const form = await openSettings();

    // Assert
    expect(within(form).getByLabelText('Labels')).toBeTruthy();
    const milestones = within(form).getByRole('group', { name: 'Milestones' });
    expect(
      within(milestones)
        .getAllByRole('checkbox')
        .map((box) => box.parentElement?.textContent),
    ).toEqual(['Beta', 'No milestone']);
    expect(
      within(within(form).getByLabelText('Group by'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Nothing', 'Column', 'State', 'Milestone']);
    expect(
      within(within(form).getByLabelText('State'))
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Any', 'Open', 'Closed']);
  });
});

describe('BoardScreen view types (UC-66 steps 3 and 4, FR-VW-04)', () => {
  it('given a table, when shown, then its default fields head a row of each work item', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });

    // Act
    await addView('Sheet', 'Table');

    // Assert
    const table = await screen.findByRole('grid', { name: 'Sheet' });
    const rows = within(table)
      .getAllByRole('row')
      .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ['Title', 'State', 'Column', 'Start', 'Due', 'Tags'],
      ['Paint', 'Open', 'To do', '2026-12-01', '2026-12-20', 'home'],
      ['Shop', 'Open', 'To do', '-', '2026-12-15', '-'],
      ['Call', 'Open', 'Doing', '-', '-', 'home'],
    ]);
  });

  it('given a roadmap, when shown, then its dated work items are on its timeline by their dates, and the others beside it (UC-68)', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });

    // Act
    await addView('Plan', 'Roadmap');

    // Assert
    const timeline = await screen.findByRole('grid', { name: 'Timeline' });
    expect(
      within(timeline)
        .getAllByRole('gridcell')
        .map((cell) => cell.getAttribute('aria-label')),
    ).toEqual(['Paint: Dec 1, 2026 to Dec 20, 2026', 'Shop: due Dec 15, 2026']);
    const undated = screen.getByRole('list', { name: 'Work items with no dates' });
    expect(
      within(undated)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Call']);
  });

  it('given a filtered list, when renamed and made a table, then it keeps its filter, and its name shows', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Home jobs', 'List');
    const form = await openSettings();
    await userEvent.type(within(form).getByLabelText('Tags'), 'home');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await expect.poll(() => cards(screen.getByRole('list', { name: 'Work items' }))).toEqual(['Paint', 'Call']);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Rename view' }));
    const rename = screen.getByRole('form', { name: 'Rename view' });
    await userEvent.clear(within(rename).getByLabelText('Name'));
    await userEvent.type(within(rename).getByLabelText('Name'), 'Chores');
    await userEvent.click(within(rename).getByRole('button', { name: 'Save' }));
    await expect.poll(pressed).toEqual(['Chores']);
    await userEvent.click(screen.getByRole('button', { name: 'Change view type' }));
    const retype = screen.getByRole('form', { name: 'Change view type' });
    await userEvent.selectOptions(within(retype).getByLabelText('Type'), 'Table');
    await userEvent.click(within(retype).getByRole('button', { name: 'Save' }));

    // Assert
    const table = await screen.findByRole('grid', { name: 'Chores' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
  });
});

describe('BoardScreen view forms one after another (UC-66 step 4)', () => {
  it('given a type change still saving, when Rename view is opened meanwhile, then the type saved closes its own form only', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Home jobs', 'List');
    await screen.findByRole('list', { name: 'Work items' });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const setType = device.views.setType.bind(device.views);
    vi.spyOn(device.views, 'setType').mockImplementation(async (id, type) => {
      await held;
      return setType(id, type);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Change view type' }));
    const retype = screen.getByRole('form', { name: 'Change view type' });
    await userEvent.selectOptions(within(retype).getByLabelText('Type'), 'Table');
    await userEvent.click(within(retype).getByRole('button', { name: 'Save' }));

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Rename view' }));
    release();

    // Assert
    expect(await screen.findByRole('grid', { name: 'Home jobs' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Rename view' })).toBeTruthy();
  });
});

describe('BoardScreen deleting a view (UC-66 step 4)', () => {
  it('given two views, when one is deleted and confirmed, then the board shows, and Delete view is gone', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Due soon', 'List');
    await screen.findByRole('list', { name: 'Work items' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete view' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete the view “Due soon”?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    expect(await screen.findByRole('list', { name: 'Board' })).toBeTruthy();
    expect(pressed()).toEqual(['Board']);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete view' })).toBeNull();
  });

  it('given the deletion asked, when cancelled, then the view stays', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Due soon', 'List');
    await screen.findByRole('list', { name: 'Work items' });
    await userEvent.click(screen.getByRole('button', { name: 'Delete view' }));

    // Act
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(pressed()).toEqual(['Due soon']);
    expect(await device.views.list('home')).toHaveLength(2);
  });
});

describe('a card moved by keyboard on a board a view filters or sorts (UC-66 with UC-34)', () => {
  const task = (id: string) => ({ id }) as Task;
  const columns = [{ id: 'a' }, { id: 'b' }];
  const all = new Map([
    ['a', [task('1'), task('2'), task('3'), task('4')]],
    ['b', [task('5'), task('6'), task('7')]],
  ]);
  // The view hides 2 and 6.
  const shown = new Map([
    ['a', [task('1'), task('3'), task('4')]],
    ['b', [task('5'), task('7')]],
  ]);

  it.each([
    ['3 up', '3', 'up', { columnId: 'a', index: 0 }],
    ['1 down', '1', 'down', { columnId: 'a', index: 2 }],
    ['4 down, the last shown', '4', 'down', null],
    ['3 right', '3', 'right', { columnId: 'b', index: 2 }],
    ['4 right, past the last shown', '4', 'right', { columnId: 'b', index: 3 }],
    ['7 left', '7', 'left', { columnId: 'a', index: 2 }],
  ] as const)('given %s, when placed, then it lands next to the card shown beside it', (_case, id, move, place) => {
    expect(placeOfViewMove(columns, shown, all, id, move, false)).toEqual(place);
  });

  it('given a sorted board, when a card moves up, down or across, then up and down are no moves, and across goes to the end', () => {
    expect(placeOfViewMove(columns, shown, all, '3', 'up', true)).toBeNull();
    expect(placeOfViewMove(columns, shown, all, '3', 'down', true)).toBeNull();
    expect(placeOfViewMove(columns, shown, all, '3', 'right', true)).toEqual({ columnId: 'b', index: 3 });
  });

  it('given no view hiding cards, when placed, then it is where the board alone puts it', () => {
    expect(placeOfViewMove(columns, all, all, '2', 'up', false)).toEqual({ columnId: 'a', index: 0 });
    expect(placeOfViewMove(columns, all, all, '4', 'right', false)).toEqual({ columnId: 'b', index: 3 });
    expect(placeOfViewMove(columns, all, all, '2', 'right', false)).toEqual({ columnId: 'b', index: 1 });
  });
});

describe('the look of the views (UC-66)', () => {
  it('given two views, when one is asked to be deleted, then the actions on it are quiet and small and only what confirms is destructive', async () => {
    // Arrange
    await home();
    show();
    await screen.findByRole('list', { name: 'Board' });
    await addView('Due soon', 'List');
    await screen.findByRole('list', { name: 'Work items' });
    const names = ['New view', 'Rename view', 'Change view type', 'View settings', 'Delete view'];
    const actions = names.map((name) => [...screen.getByRole('button', { name }).classList]);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete view' }));

    // Assert
    expect(actions).toEqual(names.map(() => ['button-quiet', 'button-small']));
    const question = within(screen.getByRole('alertdialog'));
    expect([...question.getByRole('button', { name: 'Delete' }).classList]).toEqual(['button-danger']);
    expect(document.querySelectorAll('.button-danger')).toHaveLength(1);
  });

  it('given a view that shows nothing, when it says so, then it is a state line', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    show();
    await screen.findByRole('list', { name: 'Board' });

    // Act
    await addView('Everything', 'List');

    // Assert
    expect([...(await screen.findByText('No work items in this view.')).classList]).toContain('state-note');
  });
});
