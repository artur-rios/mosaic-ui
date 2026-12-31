import {
  changeRecord,
  localDate,
  shiftDate,
  type BoardWorkItems,
  type ColumnWorkItem,
  type ProjectWorkItems,
} from '@mosaic/core';
import { createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createBoardStore, type BoardState } from '../stores/board-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { createTaskStore } from '../stores/task-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-28 step 4 on screen: the new project's board, its name, kind and key, and its columns first to last. UC-29: Rename
// in the board's header opens a form with the project's name and key, each refusal said by its field (AF-01, AF-02);
// when the project's key changes, here or on another device, the board follows it to its new address. UC-30: columns
// are added (not at 8, AF-01), renamed (each refusal said by the name, AF-03), moved by dragging or by keyboard, and
// removed (not at 2, AF-02), the board asking where a column's work items go when it holds some. UC-31: Delete in the
// header asks to confirm, and where the project's work items go when it holds some, then the Inbox's board opens; the
// Inbox offers no Delete (AF-01), and Cancel changes nothing (AF-03).

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
});

afterEach(() => {
  device.close();
});

function show(projectKey: string) {
  render(
    <BoardScreen store={createBoardStore({ projects: () => device.projects, sync: null })} projectKey={projectKey} />,
  );
}

describe('BoardScreen', () => {
  it('given a normal project, when its board is shown, then its columns are To do, Doing and Done', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    show('home');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
    const columns = screen.getByRole('list', { name: 'Board' });
    expect(
      within(columns)
        .getAllByRole('listitem')
        .map((column) => column.getAttribute('aria-label')),
    ).toEqual(['To do', 'Doing', 'Done']);
    expect(screen.getByText('Normal project · home')).toBeTruthy();
  });

  it('given an issue project, when its board is shown, then its columns are To do, Doing and Closed', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    show('app');

    // Assert
    const columns = await screen.findByRole('list', { name: 'Board' });
    expect(
      within(columns)
        .getAllByRole('listitem')
        .map((column) => column.getAttribute('aria-label')),
    ).toEqual(['To do', 'Doing', 'Closed']);
    expect(screen.getByText('Issue project · app')).toBeTruthy();
  });

  it('given no project with the key, when shown, then it says there is none', async () => {
    // Act
    show('nothing');

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe('There is no project with the key “nothing”.');
  });
});

/** What a field's refusal says: the text it is described by. */
function said(field: HTMLElement): string | null | undefined {
  const [first] = (field.getAttribute('aria-describedby') ?? '').split(' ');
  return document.getElementById(first ?? '')?.textContent;
}

function showRenaming(projectKey: string, sync: FakeProjectsSync | null = null) {
  const store = createBoardStore({ projects: () => device.projects, sync });
  const onKeyChanged = vi.fn<(key: string) => void>();
  const view = render(<BoardScreen store={store} projectKey={projectKey} onKeyChanged={onKeyChanged} />);
  return { store, onKeyChanged, view };
}

async function openRename() {
  await userEvent.click(await screen.findByRole('button', { name: 'Rename' }));
  return screen.getByRole('form', { name: 'Rename project' });
}

describe('BoardScreen renaming its project (UC-29)', () => {
  it("given a board, when Rename is chosen, then a form holds the project's name and key", async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showRenaming('home');

    // Act
    const form = await openRename();

    // Assert
    expect(within(form).getByLabelText<HTMLInputElement>('Name').value).toBe('Home');
    expect(within(form).getByLabelText<HTMLInputElement>('Key').value).toBe('home');
  });

  it('given the form filled in with a new name and key, when saved, then the board shows both and follows the new key', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const { onKeyChanged } = showRenaming('home');
    const form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Name'));
    await userEvent.type(within(form).getByLabelText('Name'), 'House');
    await userEvent.clear(within(form).getByLabelText('Key'));
    await userEvent.type(within(form).getByLabelText('Key'), 'house');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    expect(await screen.findByRole('heading', { name: 'House', level: 1 })).toBeTruthy();
    expect(screen.getByText('Normal project · house')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Rename project' })).toBeNull();
    await expect.poll(() => onKeyChanged.mock.calls).toEqual([['house']]);
  });

  it('given only the name changed, when saved, then the board stays at its key', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const { onKeyChanged } = showRenaming('home');
    const form = await openRename();
    await userEvent.type(within(form).getByLabelText('Name'), ' office');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    expect(await screen.findByRole('heading', { name: 'Home office', level: 1 })).toBeTruthy();
    expect(onKeyChanged).not.toHaveBeenCalled();
  });

  it('given no name, when saved, then the name field says one is needed and nothing changes (AF-01)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showRenaming('home');
    const form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Name'));

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    const name = within(form).getByLabelText('Name');
    await expect.poll(() => name.getAttribute('aria-invalid')).toBe('true');
    expect(said(name)).toBe('A project needs a name.');
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
  });

  it('given a key another project has, when saved, then the key field says it is taken (AF-02)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Normal', name: 'Office' });
    showRenaming('home');
    const form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Key'));
    await userEvent.type(within(form).getByLabelText('Key'), 'office');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    const key = within(form).getByLabelText('Key');
    await expect.poll(() => key.getAttribute('aria-invalid')).toBe('true');
    expect(said(key)).toBe('Another project already has this key.');
    expect(within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBeNull();
  });

  it('given a refusal said, when the form is cancelled and opened again, then it holds the project as it is, with no refusal', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showRenaming('home');
    let form = await openRename();
    await userEvent.clear(within(form).getByLabelText('Name'));
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await expect.poll(() => within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBe('true');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    form = await openRename();

    // Assert
    expect(within(form).getByLabelText<HTMLInputElement>('Name').value).toBe('Home');
    expect(within(form).getByLabelText('Name').getAttribute('aria-invalid')).toBeNull();
  });

  it('given a board open, when another device gives its project another key and a sync finishes, then the board follows the new key', async () => {
    // Arrange
    const created = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const sync = new FakeProjectsSync();
    const { onKeyChanged } = showRenaming('home', sync);
    await screen.findByRole('heading', { name: 'Home', level: 1 });
    const item = await device.engine.item(created.id);
    await device.engine.save({
      itemId: created.id,
      kind: 'project',
      name: 'project',
      contentKeyId: created.contentKeyId,
      body: changeRecord(item?.body ?? new Uint8Array(), { name: 'House', key: 'house' }, Date.now()),
    });

    // Act
    sync.synced(new Date('2026-12-07T10:00:00.000Z'));

    // Assert
    expect(await screen.findByRole('heading', { name: 'House', level: 1 })).toBeTruthy();
    await expect.poll(() => onKeyChanged.mock.calls).toEqual([['house']]);
  });

  it('given another board opened, when the address changes to it, then the board does not follow back to the one before', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Normal', name: 'Office' });
    const { store, onKeyChanged, view } = showRenaming('home');
    await screen.findByRole('heading', { name: 'Home', level: 1 });

    // Act
    view.rerender(<BoardScreen store={store} projectKey="office" onKeyChanged={onKeyChanged} />);

    // Assert
    expect(await screen.findByRole('heading', { name: 'Office', level: 1 })).toBeTruthy();
    expect(onKeyChanged).not.toHaveBeenCalled();
  });

  it('given a refusal of the device, when the form is open, then it says it as an alert', async () => {
    // Arrange
    const store = createStore<BoardState>()(() => ({
      available: true,
      opened: 'home',
      board: {
        project: {
          id: 'p',
          kind: 'Normal',
          name: 'Home',
          key: 'home',
          inbox: false,
          contentKeyId: 'k',
          createdAt: 1,
          openWorkItems: 0,
        },
        view: { id: 'v', name: 'Board', type: 'Board' },
        columns: [],
      },
      tasks: new Map(),
      focusCounts: null,
      problem: null,
      renaming: false,
      renameProblem: { field: null, message: 'An agent device cannot rename projects. Use a full device.' },
      open: () => Promise.resolve(),
      refresh: () => Promise.resolve(),
      rename: () => Promise.resolve(null),
      clearRenameProblem: () => undefined,
      changingColumns: false,
      columnProblem: null,
      addColumn: () => Promise.resolve(false),
      renameColumn: () => Promise.resolve(false),
      moveColumn: () => Promise.resolve(false),
      removeColumn: () => Promise.resolve(false),
      clearColumnProblem: () => undefined,
      deletion: null,
      deleting: false,
      deleteProblem: null,
      askDelete: () => Promise.resolve(),
      deleteProject: () => Promise.resolve(null),
      cancelDelete: () => undefined,
      tasksCameBack: [],
      clearTasksCameBack: () => undefined,
      movingTask: false,
      taskMoved: null,
      moveProblem: null,
      moveTask: () => Promise.resolve(false),
      setTaskDone: () => Promise.resolve(false),
      planningTask: false,
      planProblem: null,
      setTaskPlanned: () => Promise.resolve(false),
      views: [],
      activeView: null,
      arranged: null,
      milestoneOptions: [],
      changingView: false,
      viewProblem: null,
      showView: () => Promise.resolve(),
      addView: () => Promise.resolve(false),
      renameView: () => Promise.resolve(false),
      setViewType: () => Promise.resolve(false),
      editView: () => Promise.resolve(false),
      deleteView: () => Promise.resolve(false),
      clearViewProblem: () => undefined,
      savingCell: false,
      cellProblem: null,
      editCell: () => Promise.resolve(false),
      clearCellProblem: () => undefined,
      savingDates: false,
      roadmapProblem: null,
      setItemDates: () => Promise.resolve(false),
      setMilestoneDue: () => Promise.resolve(false),
      roadmapPlace: null,
      keepRoadmapPlace: () => Promise.resolve(),
      forget: () => undefined,
    }));
    render(<BoardScreen store={store} projectKey="home" />);

    // Act
    const form = await openRename();

    // Assert
    expect(within(form).getByRole('alert').textContent).toBe(
      'An agent device cannot rename projects. Use a full device.',
    );
  });
});

/** The names of the board's columns, first to last, as assistive technology reads them. */
async function shownColumns(): Promise<(string | null)[]> {
  const columns = await screen.findByRole('list', { name: 'Board' });
  return within(columns)
    .getAllByRole('listitem')
    .map((column) => column.getAttribute('aria-label'));
}

function showColumns(projectKey = 'home') {
  const store = createBoardStore({ projects: () => device.projects, sync: null });
  render(<BoardScreen store={store} projectKey={projectKey} />);
  return store;
}

async function addColumn(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: 'New column' }));
  const form = screen.getByRole('form', { name: 'New column' });
  await userEvent.type(within(form).getByLabelText('Name'), name);
  await userEvent.click(within(form).getByRole('button', { name: 'Add column' }));
  return form;
}

describe('BoardScreen managing its columns (UC-30)', () => {
  it('given a board, when a column is added by its name, then it shows before the last column and the form closes', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();

    // Act
    await addColumn('Review');

    // Assert
    await expect.poll(shownColumns).toEqual(['To do', 'Doing', 'Review', 'Done']);
    expect(screen.queryByRole('form', { name: 'New column' })).toBeNull();
  });

  it('given a name the board has, when a column is added, then the name field says why and the form stays (AF-03)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();

    // Act
    const form = await addColumn('doing');

    // Assert
    const name = within(form).getByLabelText('Name');
    await expect.poll(() => name.getAttribute('aria-invalid')).toBe('true');
    expect(said(name)).toBe('Another column of this board already has this name (names are compared ignoring case).');
    expect(await shownColumns()).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given a board of 8 columns, when shown, then adding is not offered (AF-01)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      await device.projects.addColumn('home', name);
    }

    // Act
    showColumns();

    // Assert
    await expect.poll(async () => (await shownColumns()).length).toBe(8);
    expect(screen.queryByRole('button', { name: 'New column' })).toBeNull();
  });

  it('given a column, when it is renamed in its form, then the board shows the new name; an empty one is refused by its field', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();
    await userEvent.click(await screen.findByRole('button', { name: 'Rename column Doing' }));
    const form = screen.getByRole('form', { name: 'Rename column' });
    const name = within(form).getByLabelText<HTMLInputElement>('Name');
    expect(name.value).toBe('Doing');
    await userEvent.clear(name);
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await expect.poll(() => name.getAttribute('aria-invalid')).toBe('true');
    expect(said(name)).toBe('A column needs a name.');

    // Act
    await userEvent.type(name, 'In progress');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    // Assert
    await expect.poll(shownColumns).toEqual(['To do', 'In progress', 'Done']);
    expect(screen.queryByRole('form', { name: 'Rename column' })).toBeNull();
  });

  it('given a column renamed, when its form is cancelled, then nothing changes', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();
    await userEvent.click(await screen.findByRole('button', { name: 'Rename column Doing' }));
    const form = screen.getByRole('form', { name: 'Rename column' });
    await userEvent.type(within(form).getByLabelText('Name'), ' later');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'Rename column' })).toBeNull();
    expect(await shownColumns()).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given a board, when a column is moved by keyboard, then it moves one place; the first cannot go left nor the last right', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();
    const left = await screen.findByRole('button', { name: 'Move Done left' });

    // Act
    left.focus();
    await userEvent.keyboard('{Enter}');

    // Assert
    await expect.poll(shownColumns).toEqual(['To do', 'Done', 'Doing']);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Move To do left' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Move Doing right' }).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Move To do right' }));
    await expect.poll(shownColumns).toEqual(['Done', 'To do', 'Doing']);
  });

  it("given a board, when a column is dragged onto another, then it takes that column's place", async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();
    await screen.findByRole('heading', { name: 'Done', level: 2 });
    const data = new Map<string, string>();
    const dataTransfer = {
      get types() {
        return [...data.keys()];
      },
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      effectAllowed: 'all',
      dropEffect: 'none',
    };

    // Act
    fireEvent.dragStart(screen.getByRole('heading', { name: 'Done', level: 2 }), { dataTransfer });
    const target = screen.getByRole('listitem', { name: 'To do' });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    // Assert
    await expect.poll(shownColumns).toEqual(['Done', 'To do', 'Doing']);
  });

  it('given something else dragged onto a column, when dropped, then nothing moves', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = showColumns();
    await screen.findByRole('heading', { name: 'Done', level: 2 });
    const dataTransfer = { types: ['text/plain'], getData: () => '', dropEffect: 'none' };

    // Act
    const target = screen.getByRole('listitem', { name: 'To do' });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    // Assert
    expect(store.getState().changingColumns).toBe(false);
    expect(await shownColumns()).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given an empty column, when it is removed, then it leaves the board without asking; at 2 columns removing is not offered (AF-02)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showColumns();

    // Act
    await userEvent.click(await screen.findByRole('button', { name: 'Remove column Doing' }));

    // Assert
    await expect.poll(shownColumns).toEqual(['To do', 'Done']);
    expect(screen.queryByRole('form', { name: 'Remove column' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove column/u })).toBeNull();
  });

  it('given a column holding work items, when it is removed, then the board asks where they go, suggesting the column to its left, and moves them there', async () => {
    // Arrange
    const items: ColumnWorkItem[] = [];
    const moves: string[] = [];
    const workItems: BoardWorkItems = {
      of: () => Promise.resolve(items),
      move: (_project, ids, columnId) => {
        moves.push(`${ids.join(',')}>${columnId}`);
        return Promise.resolve();
      },
      lastColumnChanged: () => Promise.resolve(),
      settleDone: () => Promise.resolve(0),
    };
    device.close();
    device = await projectsDevice({ workItems });
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const board = await device.projects.board('home');
    const [todo, doing, done] = board?.columns ?? [];
    items.push(
      { id: 'task-1', columnId: doing?.id ?? '', done: false },
      { id: 'task-2', columnId: doing?.id ?? '', done: false },
    );
    showColumns();
    expect(await screen.findByText('2 work items.')).toBeTruthy();

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Remove column Doing' }));
    const form = screen.getByRole('form', { name: 'Remove column' });
    const target = within(form).getByLabelText<HTMLSelectElement>('Move its 2 work items to');
    const suggested = target.value;
    await userEvent.selectOptions(target, 'Done');
    await userEvent.click(within(form).getByRole('button', { name: 'Move and remove' }));

    // Assert
    expect(suggested).toBe(todo?.id);
    await expect.poll(() => moves).toEqual([`task-1,task-2>${done?.id ?? ''}`]);
    await expect.poll(shownColumns).toEqual(['To do', 'Done']);
  });

  it('given the remove form open, when it is cancelled, then the column stays', async () => {
    // Arrange
    const items: ColumnWorkItem[] = [];
    const workItems: BoardWorkItems = {
      of: () => Promise.resolve(items),
      move: () => Promise.resolve(),
      lastColumnChanged: () => Promise.resolve(),
      settleDone: () => Promise.resolve(0),
    };
    device.close();
    device = await projectsDevice({ workItems });
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    items.push({ id: 'task-1', columnId: (await device.projects.board('home'))?.columns[0]?.id ?? '', done: false });
    showColumns();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove column To do' }));
    const form = screen.getByRole('form', { name: 'Remove column' });
    expect(
      within(form).getByLabelText<HTMLSelectElement>('Move its 1 work item to').selectedOptions[0]?.textContent,
    ).toBe('Doing');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'Remove column' })).toBeNull();
    expect(await shownColumns()).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given a refused move or removal, when shown, then the board says why as an alert', () => {
    // Arrange
    const store = createStore<BoardState>()(() => ({
      available: true,
      opened: 'home',
      board: {
        project: {
          id: 'p',
          kind: 'Normal',
          name: 'Home',
          key: 'home',
          inbox: false,
          contentKeyId: 'k',
          createdAt: 1,
          openWorkItems: 0,
        },
        view: { id: 'v', name: 'Board', type: 'Board' },
        columns: [
          { id: 'a', name: 'To do', position: 0, workItems: 0 },
          { id: 'b', name: 'Done', position: 1, workItems: 0 },
        ],
      },
      tasks: new Map(),
      focusCounts: null,
      problem: null,
      renaming: false,
      renameProblem: null,
      open: () => Promise.resolve(),
      refresh: () => Promise.resolve(),
      rename: () => Promise.resolve(null),
      clearRenameProblem: () => undefined,
      changingColumns: false,
      columnProblem: {
        action: 'remove',
        columnId: 'a',
        field: null,
        message: 'A board keeps at least 2 columns: add one before removing another.',
      },
      addColumn: () => Promise.resolve(false),
      renameColumn: () => Promise.resolve(false),
      moveColumn: () => Promise.resolve(false),
      removeColumn: () => Promise.resolve(false),
      clearColumnProblem: () => undefined,
      deletion: null,
      deleting: false,
      deleteProblem: null,
      askDelete: () => Promise.resolve(),
      deleteProject: () => Promise.resolve(null),
      cancelDelete: () => undefined,
      tasksCameBack: [],
      clearTasksCameBack: () => undefined,
      movingTask: false,
      taskMoved: null,
      moveProblem: null,
      moveTask: () => Promise.resolve(false),
      setTaskDone: () => Promise.resolve(false),
      planningTask: false,
      planProblem: null,
      setTaskPlanned: () => Promise.resolve(false),
      views: [],
      activeView: null,
      arranged: null,
      milestoneOptions: [],
      changingView: false,
      viewProblem: null,
      showView: () => Promise.resolve(),
      addView: () => Promise.resolve(false),
      renameView: () => Promise.resolve(false),
      setViewType: () => Promise.resolve(false),
      editView: () => Promise.resolve(false),
      deleteView: () => Promise.resolve(false),
      clearViewProblem: () => undefined,
      savingCell: false,
      cellProblem: null,
      editCell: () => Promise.resolve(false),
      clearCellProblem: () => undefined,
      savingDates: false,
      roadmapProblem: null,
      setItemDates: () => Promise.resolve(false),
      setMilestoneDue: () => Promise.resolve(false),
      roadmapPlace: null,
      keepRoadmapPlace: () => Promise.resolve(),
      forget: () => undefined,
    }));

    // Act
    render(<BoardScreen store={store} projectKey="home" />);

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'A board keeps at least 2 columns: add one before removing another.',
    );
  });
});

/** The work items deleting a project finds (UC-31): `count` in the project `holder`, recording where they went. */
function holdingWorkItems(count: number) {
  const went: string[] = [];
  let holder = '';
  const workItems: ProjectWorkItems = {
    held: (projectId) => Promise.resolve({ workItems: projectId === holder ? count : 0, milestones: 0 }),
    move: (from, target) => {
      went.push(`${from}>${target.projectId}`);
      return Promise.resolve();
    },
    trash: (projectId) => {
      went.push(`${projectId}>trash`);
      return Promise.resolve();
    },
    trashedWith: () => Promise.resolve([]),
    open: () => Promise.resolve(new Map()),
  };
  return {
    workItems,
    went,
    hold: (projectId: string) => {
      holder = projectId;
    },
  };
}

function showDeleting(projectKey: string) {
  const store = createBoardStore({ projects: () => device.projects, sync: null });
  const onDeleted = vi.fn<(inboxKey: string | null) => void>();
  render(<BoardScreen store={store} projectKey={projectKey} onDeleted={onDeleted} />);
  return { store, onDeleted };
}

async function askDelete() {
  await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
  return screen.findByRole('alertdialog');
}

describe('BoardScreen deleting its project (UC-31)', () => {
  it('given a project without work items, when Delete is confirmed, then it goes to the Trash and the Inbox opens (AF-02)', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const { onDeleted } = showDeleting('home');
    const dialog = await askDelete();

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    expect(within(dialog).getByRole('heading').textContent).toBe('Delete the project “Home”?');
    expect(dialog.textContent).toContain('It goes to the Trash with its board for 30 days');
    expect(within(dialog).queryByRole('radio')).toBeNull();
    await expect.poll(() => onDeleted.mock.calls).toEqual([['inbox']]);
    expect((await device.projects.trashEntries()).map((entry) => entry.path)).toEqual(['Home']);
  });

  it('given the Delete question, when cancelled, then nothing changes and the board stays (AF-03)', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const { onDeleted } = showDeleting('home');
    const dialog = await askDelete();

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Home', level: 1 })).toBeTruthy();
    expect(onDeleted).not.toHaveBeenCalled();
    expect((await device.projects.list()).map((project) => project.key)).toEqual(['inbox', 'home']);
  });

  it("given the Inbox's board, when shown, then it offers no Delete (AF-01)", async () => {
    // Arrange
    await device.makeInbox();

    // Act
    showDeleting('inbox');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Inbox', level: 1 })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('given a normal project holding tasks, when Delete is asked, then it asks where they go, the Inbox first; deleting them with it, they go to the Trash', async () => {
    // Arrange
    const fake = holdingWorkItems(3);
    device.close();
    device = await projectsDevice({ projectWorkItems: fake.workItems });
    await device.makeInbox();
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    fake.hold(home.id);
    const { onDeleted } = showDeleting('home');
    const dialog = await askDelete();
    const group = within(dialog).getByRole('radiogroup', { name: 'The project holds 3 tasks' });
    const suggested = within(group).getByRole<HTMLInputElement>('radio', { name: 'Move them to the Inbox' }).checked;

    // Act
    await userEvent.click(within(group).getByRole('radio', { name: 'Delete them with it' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    expect(suggested).toBe(true);
    await expect.poll(() => onDeleted.mock.calls).toEqual([['inbox']]);
    expect(fake.went).toEqual([`${home.id}>trash`]);
  });

  it('given an issue project holding issues and another issue project, when they are moved to it, then they go there first', async () => {
    // Arrange
    const fake = holdingWorkItems(2);
    device.close();
    device = await projectsDevice({ projectWorkItems: fake.workItems });
    await device.makeInbox();
    const app = await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const api = await device.projects.create({ kind: 'Issue', name: 'Mosaic api', key: 'api' });
    await device.projects.create({ kind: 'Issue', name: 'Docs', key: 'docs' });
    fake.hold(app.id);
    showDeleting('app');
    const dialog = await askDelete();

    // Act
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Move them to another issue project' }));
    await userEvent.selectOptions(within(dialog).getByLabelText('Issue project'), 'Mosaic api (api)');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    await expect.poll(() => fake.went).toEqual([`${app.id}>${api.id}`]);
  });

  it('given an issue project holding issues and no other issue project, when Delete is asked, then it says they go with it (AF-04)', async () => {
    // Arrange
    const fake = holdingWorkItems(2);
    device.close();
    device = await projectsDevice({ projectWorkItems: fake.workItems });
    await device.makeInbox();
    const app = await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    fake.hold(app.id);
    showDeleting('app');

    // Act
    const dialog = await askDelete();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    // Assert
    expect(dialog.textContent).toContain(
      'The project holds 2 issues: there is no other issue project to move them to, so they are deleted with it.',
    );
    expect(within(dialog).queryByRole('radio')).toBeNull();
    await expect.poll(() => fake.went).toEqual([`${app.id}>trash`]);
  });

  it('given a refusal, when deleting, then the board says why as an alert', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showDeleting('home');
    await screen.findByRole('heading', { name: 'Home', level: 1 });
    await device.storage.delete('mosaic.vault-keys');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(
      "The vault's keys are not on this device: unlock the vault to delete a project.",
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

/** A board with its tasks and the task form, as the app shows it (UC-32): a task created reads the board again. */
function showWithTasks(projectKey: string) {
  const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
  const tasks = createTaskStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    onCreated: () => void store.getState().refresh(),
  });
  const onOpenProject = vi.fn<(key: string) => void>();
  render(<BoardScreen store={store} taskStore={tasks} projectKey={projectKey} onOpenProject={onOpenProject} />);
  return { store, tasks, onOpenProject };
}

async function openTaskForm() {
  await userEvent.click(await screen.findByRole('button', { name: 'New task' }));
  return screen.getByRole('form', { name: 'New task' });
}

function cardsIn(columnName: string): string[] {
  const column = screen.getByRole('listitem', { name: columnName });
  const cards = within(column).queryByRole('list', { name: `Tasks in ${columnName}` });
  return cards === null
    ? []
    : within(cards)
        .getAllByRole('article')
        .map((card) => card.getAttribute('aria-label') ?? '');
}

describe('BoardScreen creating tasks (UC-32)', () => {
  it('given a normal project, when a task is created with its details, then its card shows at the end of the first column', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({ project: 'home', title: 'Call the plumber' });
    showWithTasks('home');
    const form = await openTaskForm();

    // Act
    await userEvent.type(within(form).getByLabelText('Title'), 'Paint the hall');
    await userEvent.type(within(form).getByLabelText('Description'), 'Two coats');
    fireEvent.change(within(form).getByLabelText('Due date'), { target: { value: '2026-12-12' } });
    fireEvent.change(within(form).getByLabelText('Due time'), { target: { value: '18:30' } });
    await userEvent.type(within(form).getByLabelText('Tags'), 'diy, paint');
    await userEvent.type(within(form).getByLabelText('Estimate'), '3');
    await userEvent.type(within(form).getByLabelText('Subtasks'), 'Buy paint{Enter}Tape the edges');
    await userEvent.click(within(form).getByRole('button', { name: 'Create task' }));

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Call the plumber', 'Paint the hall']);
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull();
    const card = screen.getByRole('article', { name: 'Paint the hall' });
    expect(within(card).getByText('Due 2026-12-12 18:30')).toBeTruthy();
    expect(within(card).getByText('diy')).toBeTruthy();
    expect(within(card).getByText('paint')).toBeTruthy();
    expect(within(card).getByText('3 sessions')).toBeTruthy();
    expect(within(card).getByText('0/2 subtasks')).toBeTruthy();
  });

  it('given an issue project, when its board is shown, then it offers New issue, not New task (UC-61 step 1)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    showWithTasks('app');

    // Assert
    expect(await screen.findByRole('button', { name: 'New issue' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
  });

  it.each([
    ['an empty title (AF-01)', {}, 'Title', 'A task needs a title.'],
    [
      'a due time without a date (AF-02)',
      { 'Due time': '09:00' },
      'Due date',
      'A due time needs a due date: set the date it is due.',
    ],
    [
      'an estimate of 0 (AF-03)',
      { Estimate: '0' },
      'Estimate',
      'The estimate is a whole number of Pomodoro sessions, at least 1.',
    ],
  ])(
    'given %s, when created, then the form says why under the field, and no card is added',
    async (_case, values, field, message) => {
      // Arrange
      await device.projects.create({ kind: 'Normal', name: 'Home' });
      showWithTasks('home');
      const form = await openTaskForm();
      if (field !== 'Title') {
        await userEvent.type(within(form).getByLabelText('Title'), 'Call');
      }
      for (const [label, value] of Object.entries(values)) {
        fireEvent.change(within(form).getByLabelText(label), { target: { value } });
      }

      // Act
      await userEvent.click(within(form).getByRole('button', { name: 'Create task' }));

      // Assert
      await expect.poll(() => said(within(form).getByLabelText(field))).toBe(message);
      expect(cardsIn('To do')).toEqual([]);
    },
  );

  it('given a start date after the due date, when created, then the form says why under the start date (AF-05)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showWithTasks('home');
    const form = await openTaskForm();
    await userEvent.type(within(form).getByLabelText('Title'), 'Call');
    fireEvent.change(within(form).getByLabelText('Start date'), { target: { value: '2026-12-13' } });
    fireEvent.change(within(form).getByLabelText('Due date'), { target: { value: '2026-12-12' } });

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Create task' }));

    // Assert
    await expect.poll(() => said(within(form).getByLabelText('Start date'))).toContain('start date');
  });

  it('given a link to a note that does not exist, when created, then it offers to create the note; created, the task links it (AF-04)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showWithTasks('home');
    const form = await openTaskForm();
    await userEvent.type(within(form).getByLabelText('Title'), 'Call the plumber');
    await userEvent.type(within(form).getByLabelText('Linked notes'), 'House/Plumbers');
    await userEvent.click(within(form).getByRole('button', { name: 'Create task' }));

    // Act
    await userEvent.click(await within(form).findByRole('button', { name: 'Create the note House/Plumbers' }));

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Call the plumber']);
    const card = screen.getByRole('article', { name: 'Call the plumber' });
    expect(within(card).getByText('House/Plumbers')).toBeTruthy();
  });

  it('given the task form open, when cancelled, then it closes and nothing is created', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showWithTasks('home');
    const form = await openTaskForm();
    await userEvent.type(within(form).getByLabelText('Title'), 'Call');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull();
    expect(await device.workItems.tasks()).toEqual([]);
  });

  it('given a task linking a note, when the link on its card is chosen, then the note opens (FR-TK-06)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.notes.create({ name: 'Paint', folder: 'House' });
    await device.workItems.createTask({ project: 'home', title: 'Paint the hall', links: ['House/Paint'] });
    const onOpenNote = vi.fn<(path: string) => void>();
    render(
      <BoardScreen
        store={createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null })}
        projectKey="home"
        onOpenNote={onOpenNote}
      />,
    );
    const card = await screen.findByRole('article', { name: 'Paint the hall' });

    // Act
    await userEvent.click(within(card).getByRole('button', { name: 'House/Paint' }));

    // Assert
    expect(onOpenNote).toHaveBeenCalledExactlyOnceWith('House/Paint.md');
  });
});

describe("BoardScreen picking a task's project (UC-32 step 2, FR-TK-01)", () => {
  it("given the task form on a board, when it opens, then its Project lists the projects, the Inbox first, the board's picked", async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Normal', name: 'Work' });
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    showWithTasks('work');

    // Act
    const form = await openTaskForm();

    // Assert
    const project = within(form).getByLabelText<HTMLSelectElement>('Project');
    await expect
      .poll(() =>
        within(project)
          .getAllByRole('option')
          .map((option) => option.textContent),
      )
      .toEqual(['Inbox (inbox)', 'Home (home)', 'Mosaic app (app)', 'Work (work)']);
    expect(project.selectedOptions[0]?.textContent).toBe('Work (work)');
  });

  it('given another project picked, when the task is created, then it goes to that board, and the board says where, offering to open it', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const work = await device.projects.create({ kind: 'Normal', name: 'Work' });
    const { onOpenProject } = showWithTasks('home');
    const form = await openTaskForm();
    const project = within(form).getByLabelText('Project');
    await within(project).findByRole('option', { name: 'Work (work)' });
    await userEvent.selectOptions(project, 'Work (work)');
    await userEvent.type(within(form).getByLabelText('Title'), 'Plan the week');

    // Act
    await userEvent.click(within(form).getByRole('button', { name: 'Create task' }));

    // Assert
    const status = await screen.findByRole('status');
    expect(status.textContent).toContain('The task is in Work, column To do.');
    expect(cardsIn('To do')).toEqual([]);
    expect((await device.workItems.tasks(work.id)).map((task) => task.title)).toEqual(['Plan the week']);
    await userEvent.click(within(status).getByRole('button', { name: 'Open Work' }));
    expect(onOpenProject).toHaveBeenCalledExactlyOnceWith('work');
  });
});

describe('BoardScreen moving tasks (UC-34)', () => {
  /** Home's board on screen with its tasks `titles` in To do, in order, once their cards show. */
  async function homeWith(...titles: string[]) {
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    for (const title of titles) {
      await device.workItems.createTask({ project: 'home', title });
    }
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
    const edits = createTaskEditStore({ workItems: () => device.workItems, notes: () => device.notes, sync: null });
    render(<BoardScreen store={store} taskEditStore={edits} projectKey="home" />);
    await screen.findByRole('article', { name: titles[0] });
    return { store };
  }

  /** A drag's data, as the browser carries it from dragstart to drop. */
  function dragData() {
    const data = new Map<string, string>();
    return {
      get types() {
        return [...data.keys()];
      },
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      effectAllowed: 'all',
      dropEffect: 'none',
    };
  }

  /** Drags the card `title` onto `target`, at `clientY` over it (jsdom has no DragEvent to carry it: it is added). */
  function drag(title: string, target: HTMLElement, clientY = 0) {
    const dataTransfer = dragData();
    fireEvent.dragStart(screen.getByRole('article', { name: title }), { dataTransfer });
    for (const make of [createEvent.dragOver, createEvent.drop]) {
      const event = make(target, { dataTransfer });
      Object.defineProperty(event, 'clientY', { value: clientY });
      fireEvent(target, event);
    }
  }

  /** The card `title`'s place in its column's list: what a drop onto it aims at. */
  function cardPlace(title: string): HTMLElement {
    const place = screen.getByRole('article', { name: title }).closest('li');
    if (place === null) {
      throw new Error('no card');
    }
    return place;
  }

  function status(): string {
    return screen.queryByRole('status')?.textContent ?? '';
  }

  it('given a card, when it is dragged onto another column, then it goes to the end of it, said', async () => {
    // Arrange
    await homeWith('Paint', 'Sand');

    // Act
    drag('Paint', screen.getByRole('listitem', { name: 'Doing' }));

    // Assert
    await expect.poll(() => cardsIn('Doing')).toEqual(['Paint']);
    expect(cardsIn('To do')).toEqual(['Sand']);
    expect(status()).toBe('Moved “Paint” to Doing, 1 of 1.');
  });

  it('given a card, when it is dragged onto the top or the bottom half of another card, then it goes before or after it', async () => {
    // Arrange
    await homeWith('Paint', 'Sand', 'Tape');
    const sand = cardPlace('Sand');
    vi.spyOn(sand, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 40));

    // Act
    drag('Tape', sand, 110);
    await expect.poll(() => cardsIn('To do')).toEqual(['Paint', 'Tape', 'Sand']);
    drag('Paint', cardPlace('Sand'), 0);
    await expect.poll(() => cardsIn('To do')).toEqual(['Tape', 'Paint', 'Sand']);
    const target = cardPlace('Tape');
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 40));
    drag('Sand', target, 130);

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Tape', 'Sand', 'Paint']);
  });

  it('given a card dragged onto itself, when dropped, then nothing moves; a column dragged onto a card moves as onto its column', async () => {
    // Arrange
    const { store } = await homeWith('Paint', 'Sand');
    const columnData = dragData();

    // Act
    drag('Paint', cardPlace('Paint'));
    const moving = store.getState().movingTask;
    fireEvent.dragStart(screen.getByRole('heading', { name: 'Done', level: 2 }), { dataTransfer: columnData });
    fireEvent.dragOver(cardPlace('Sand'), { dataTransfer: columnData });
    fireEvent.drop(cardPlace('Sand'), { dataTransfer: columnData });

    // Assert
    expect(moving).toBe(false);
    await expect
      .poll(() => store.getState().board?.columns.map((column) => column.name))
      .toEqual(['Done', 'To do', 'Doing']);
    expect(cardsIn('To do')).toEqual(['Paint', 'Sand']);
    expect(status()).toBe('');
  });

  it('given a focused card, when Alt and the arrow keys are pressed, then it moves within and across columns, keeping the focus, each move said', async () => {
    // Arrange
    await homeWith('Paint', 'Sand');
    const described = (name: string) =>
      document.getElementById(screen.getByRole('button', { name }).getAttribute('aria-describedby') ?? '')?.textContent;
    expect(described('Paint')).toBe(
      'Alt and the arrow keys move a focused card: up and down its column, left and right to the columns beside.',
    );
    expect(described('Sand')).toBe(described('Paint'));
    expect(screen.getByRole('article', { name: 'Paint' }).textContent).not.toContain('Alt');
    screen.getByRole('button', { name: 'Paint' }).focus();

    // Act & Assert: down within To do.
    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await expect.poll(() => cardsIn('To do')).toEqual(['Sand', 'Paint']);
    await expect.poll(() => document.activeElement?.textContent).toBe('Paint');
    expect(status()).toBe('Moved “Paint” to To do, 2 of 2.');

    // Right to Doing, then right to Done, which makes it done.
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await expect.poll(() => cardsIn('Doing')).toEqual(['Paint']);
    await expect.poll(() => document.activeElement?.textContent).toBe('Paint');
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await expect.poll(() => cardsIn('Done')).toEqual(['Paint']);
    expect(status()).toBe('Moved “Paint” to Done, 1 of 1. It is done.');
    await expect.poll(() => document.activeElement?.textContent).toBe('Paint');

    // Right of the last column and up from the first place, nothing moves.
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(cardsIn('Done')).toEqual(['Paint']);

    // Left to Doing: open again.
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    await expect.poll(() => cardsIn('Doing')).toEqual(['Paint']);
    expect(status()).toBe('Moved “Paint” to Doing, 1 of 1. It is open again.');
  });

  it('given a focused card, when an arrow is pressed without Alt, then nothing moves', async () => {
    // Arrange
    const { store } = await homeWith('Paint', 'Sand');
    screen.getByRole('button', { name: 'Paint' }).focus();

    // Act
    await userEvent.keyboard('{ArrowDown}');

    // Assert
    expect(store.getState().movingTask).toBe(false);
    expect(cardsIn('To do')).toEqual(['Paint', 'Sand']);
  });

  it('given a card, when it is ticked, then it goes to the last column, done and styled so; unticked, back to the first (AF-01, AF-02)', async () => {
    // Arrange
    await homeWith('Paint', 'Sand');

    // Act
    await userEvent.click(screen.getByRole('checkbox', { name: 'Done: Paint' }));

    // Assert
    await expect.poll(() => cardsIn('Done')).toEqual(['Paint']);
    const card = screen.getByRole('article', { name: 'Paint' });
    expect(card.className).toContain('task-card-done');
    expect(within(card).getByRole<HTMLInputElement>('checkbox').checked).toBe(true);
    expect(within(card).getByRole('button', { name: 'Paint' }).getAttribute('aria-keyshortcuts')).toBe(
      'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight',
    );
    await userEvent.click(within(card).getByRole('checkbox'));
    await expect.poll(() => cardsIn('To do')).toEqual(['Sand', 'Paint']);
    expect(screen.getByRole('article', { name: 'Paint' }).className).not.toContain('task-card-done');
    expect(status()).toBe('Moved “Paint” to To do, 2 of 2. It is open again.');
  });

  it('given a repeating card, when its Done box is ticked, then its next occurrence shows in the first column, said with its due date (UC-36)', async () => {
    // Arrange
    await homeWith('Paint', 'Water');
    const water = (await device.workItems.tasks('home')).find((task) => task.title === 'Water');
    await device.workItems.editTask(water?.id ?? '', { dueDate: '2098-01-05' });
    await device.workItems.setRecurrence(water?.id ?? '', { kind: 'Schedule', interval: 1, intervalUnit: 'weeks' });

    // Act
    await userEvent.click(screen.getByRole('checkbox', { name: 'Done: Water' }));

    // Assert
    await expect.poll(() => cardsIn('Done')).toEqual(['Water']);
    await expect.poll(() => cardsIn('To do')).toEqual(['Paint', 'Water']);
    expect(status()).toBe('Moved “Water” to Done, 1 of 1. It is done. Next on 2098-01-12.');
  });

  it('given a repeating card, when dragged onto the last column, then its next occurrence is made and said; unticked, nothing more is said of it', async () => {
    // Arrange
    await homeWith('Water');
    const [water] = await device.workItems.tasks('home');
    await device.workItems.editTask(water?.id ?? '', { dueDate: '2098-01-05' });
    await device.workItems.setRecurrence(water?.id ?? '', { kind: 'Schedule', interval: 1, intervalUnit: 'weeks' });

    // Act
    drag('Water', screen.getByRole('listitem', { name: 'Done' }));
    await expect.poll(() => cardsIn('Done')).toEqual(['Water']);
    await expect.poll(() => cardsIn('To do')).toEqual(['Water']);
    const said = status();
    await userEvent.click(within(screen.getByRole('listitem', { name: 'Done' })).getByRole('checkbox'));

    // Assert
    expect(said).toBe('Moved “Water” to Done, 1 of 1. It is done. Next on 2098-01-12.');
    await expect.poll(() => cardsIn('To do')).toEqual(['Water', 'Water']);
    expect(status()).toBe('Moved “Water” to To do, 2 of 2. It is open again.');
  });

  it('given a refused move, when shown, then the board says why as an alert', () => {
    // Arrange
    const store = createStore<BoardState>()(() => ({
      ...createBoardStore({ projects: null, sync: null }).getState(),
      available: true,
      board: {
        project: {
          id: 'p',
          kind: 'Normal',
          name: 'Home',
          key: 'home',
          inbox: false,
          contentKeyId: 'k',
          createdAt: 0,
          openWorkItems: 0,
        },
        view: null,
        columns: [],
      },
      moveProblem: 'The task cannot be moved right now. Try again.',
    }));

    // Act
    render(<BoardScreen store={store} projectKey="home" />);

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The task cannot be moved right now. Try again.');
  });
});

describe('BoardScreen planning tasks for today from their cards (UC-39)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Home's board on screen with its tasks `titles` in To do, once their cards show; answers their ids. */
  async function homeWith(...titles: string[]) {
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const ids: string[] = [];
    for (const title of titles) {
      ids.push((await device.workItems.createTask({ project: 'home', title })).id);
    }
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
    return {
      store,
      ids,
      show: async () => {
        render(<BoardScreen store={store} projectKey="home" />);
        await screen.findByRole('article', { name: titles[0] });
      },
    };
  }

  function card(title: string) {
    return screen.getByRole('article', { name: title });
  }

  it('given an open task, when its card adds it to today, then the card says it is planned and offers to remove it; removed, it offers to add again', async () => {
    // Arrange
    const { show } = await homeWith('Paint');
    await show();

    // Act
    await userEvent.click(within(card('Paint')).getByRole('button', { name: 'Add to today: Paint' }));

    // Assert
    const remove = await within(card('Paint')).findByRole('button', { name: 'Remove from today: Paint' });
    expect(card('Paint').textContent).toContain('Planned for today');
    await userEvent.click(remove);
    await within(card('Paint')).findByRole('button', { name: 'Add to today: Paint' });
    expect(card('Paint').textContent).not.toContain('Planned');
  });

  it('given a card, when its today action is reached by keyboard, then Enter adds the task to today', async () => {
    // Arrange
    const { show } = await homeWith('Paint');
    await show();
    within(card('Paint')).getByRole('checkbox', { name: 'Done: Paint' }).focus();

    // Act
    await userEvent.tab();
    const focused = document.activeElement?.getAttribute('aria-label');
    await userEvent.keyboard('{Enter}');

    // Assert
    expect(focused).toBe('Add to today: Paint');
    await within(card('Paint')).findByRole('button', { name: 'Remove from today: Paint' });
  });

  it('given tasks due today, overdue and done, when shown, then their cards offer no today action (AF-01, AF-02)', async () => {
    // Arrange
    const today = localDate(new Date());
    const { ids, show } = await homeWith('Due', 'Overdue', 'Done', 'Later');
    await device.workItems.editTask(ids[0] ?? '', { dueDate: today });
    await device.workItems.editTask(ids[1] ?? '', { dueDate: shiftDate(today, -3) });
    await device.workItems.planForToday(ids[2] ?? '');
    await device.workItems.completeTask(ids[2] ?? '');
    await device.workItems.editTask(ids[3] ?? '', { dueDate: shiftDate(today, 3) });

    // Act
    await show();

    // Assert
    for (const title of ['Due', 'Overdue', 'Done']) {
      expect(within(card(title)).queryByRole('button', { name: /today/u })).toBeNull();
    }
    expect(within(card('Later')).getByRole('button', { name: 'Add to today: Later' })).toBeTruthy();
  });

  it('given a task planned on an earlier day, when shown, then its card says the day and offers to remove it', async () => {
    // Arrange
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T12:00:00'));
    const { ids, show } = await homeWith('Paint');
    await device.workItems.planForToday(ids[0] ?? '');
    vi.setSystemTime(new Date('2026-12-09T12:00:00'));

    // Act
    await show();

    // Assert
    expect(card('Paint').textContent).toContain('Planned Dec 7');
    expect(within(card('Paint')).getByRole('button', { name: 'Remove from today: Paint' })).toBeTruthy();
  });

  it('given a refused plan, when shown, then the board says why as an alert', () => {
    // Arrange
    const store = createStore<BoardState>()(() => ({
      ...createBoardStore({ projects: null, sync: null }).getState(),
      available: true,
      board: {
        project: {
          id: 'p',
          kind: 'Normal',
          name: 'Home',
          key: 'home',
          inbox: false,
          contentKeyId: 'k',
          createdAt: 0,
          openWorkItems: 0,
        },
        view: null,
        columns: [],
      },
      planProblem: 'The task is due today or overdue: it is on today already.',
    }));

    // Act
    render(<BoardScreen store={store} projectKey="home" />);

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The task is due today or overdue: it is on today already.');
  });
});

describe('BoardScreen opening a task a link named (UC-37)', () => {
  it('given a task to open, when the board shows, then the task opens in its dialog', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const task = await device.workItems.createTask({ project: 'home', title: 'Buy paint' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
    const edits = createTaskEditStore({ workItems: () => device.workItems, notes: () => device.notes, sync: null });

    // Act
    render(<BoardScreen store={store} taskEditStore={edits} projectKey="home" openTask={task.id} />);

    // Assert
    const dialog = await screen.findByRole('dialog', { name: 'Task Buy paint' });
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe('Edit task');
  });
});

describe('BoardScreen closing and reopening issues from their cards (UC-63)', () => {
  /** The issue project Mosaic app (`app`) with Fix the login, its board shown once its card shows. */
  async function appWithIssue() {
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
    render(<BoardScreen store={store} projectKey="app" />);
    return screen.findByRole('article', { name: 'Fix the login' });
  }

  function status(): string {
    return screen.queryByRole('status')?.textContent ?? '';
  }

  it('given an open issue, when its card is shown, then it says it is open and offers Close, without a Done box', async () => {
    // Act
    const card = await appWithIssue();

    // Assert
    expect(within(card).getByText('Open')).toBeTruthy();
    expect(within(card).queryByRole('checkbox')).toBeNull();
    expect(within(card).getByRole('button', { name: 'Close “Fix the login” as completed' }).textContent).toBe('Close');
    expect(within(card).queryByRole('button', { name: /^Reopen/u })).toBeNull();
  });

  it('given an open issue, when Close is pressed on its card, then it is closed as completed in the last column, said; Reopen takes it to the first column, open', async () => {
    // Arrange
    const card = await appWithIssue();

    // Act
    await userEvent.click(within(card).getByRole('button', { name: 'Close “Fix the login” as completed' }));

    // Assert
    await expect.poll(() => cardsIn('Closed')).toEqual(['Fix the login']);
    const closed = screen.getByRole('article', { name: 'Fix the login' });
    expect(closed.className).toContain('task-card-done');
    expect(within(closed).getByText('Closed — completed')).toBeTruthy();
    expect(status()).toBe('Moved “Fix the login” to Closed, 1 of 1. It is closed as completed.');

    // Act
    await userEvent.click(within(closed).getByRole('button', { name: 'Reopen “Fix the login”' }));

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Fix the login']);
    expect(within(screen.getByRole('article', { name: 'Fix the login' })).getByText('Open')).toBeTruthy();
    expect(status()).toBe('Moved “Fix the login” to To do, 1 of 1. It is open again.');
  });

  it('given an issue closed as not planned, when its card is shown, then it says so', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await device.workItems.closeIssue(issue.id, 'NotPlanned');

    // Act
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
    render(<BoardScreen store={store} projectKey="app" />);

    // Assert
    const card = await screen.findByRole('article', { name: 'Fix the login' });
    expect(within(card).getByText('Closed — not planned')).toBeTruthy();
  });

  it('given an open issue, when its card is moved by the keys into the last column and out, then it closes as completed and reopens there, said (AF-01, AF-02)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync: null });
    const edits = createTaskEditStore({ workItems: () => device.workItems, notes: () => device.notes, sync: null });
    render(<BoardScreen store={store} taskEditStore={edits} projectKey="app" />);
    (await screen.findByRole('button', { name: 'Fix the login' })).focus();

    // Act
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await expect.poll(() => cardsIn('Doing')).toEqual(['Fix the login']);
    await userEvent.keyboard('{Alt>}{ArrowRight}{/Alt}');

    // Assert
    await expect.poll(() => cardsIn('Closed')).toEqual(['Fix the login']);
    expect(status()).toBe('Moved “Fix the login” to Closed, 1 of 1. It is closed as completed.');
    await expect.poll(() => document.activeElement?.textContent).toBe('Fix the login');

    // Act
    await userEvent.keyboard('{Alt>}{ArrowLeft}{/Alt}');

    // Assert
    await expect.poll(() => cardsIn('Doing')).toEqual(['Fix the login']);
    expect(status()).toBe('Moved “Fix the login” to Doing, 1 of 1. It is open again.');
    expect(within(screen.getByRole('article', { name: 'Fix the login' })).getByText('Open')).toBeTruthy();
  });
});

describe('BoardScreen creating issues (UC-61)', () => {
  async function openIssueForm() {
    await userEvent.click(await screen.findByRole('button', { name: 'New issue' }));
    return screen.getByRole('form', { name: 'New issue' });
  }

  it('given an issue project, when an issue is created, then its card is a draft at the end of the first column, and shows its number once synced', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const { store } = showWithTasks('app');
    const form = await openIssueForm();

    // Act
    await userEvent.type(within(form).getByLabelText('Title'), 'Fix the login');
    fireEvent.change(within(form).getByLabelText('Due date'), { target: { value: '2026-12-20' } });
    await userEvent.type(within(form).getByLabelText('Labels'), 'bug, auth');
    await userEvent.click(within(form).getByRole('button', { name: 'Create issue' }));

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Fix the login']);
    const draft = screen.getByRole('article', { name: 'Fix the login' });
    expect(within(draft).getByText('Draft — no number yet')).toBeTruthy();
    expect(within(draft).getByText('Due 2026-12-20')).toBeTruthy();
    expect(within(draft).getByText('bug')).toBeTruthy();

    // Act: its first sync numbers it, as the sync engine writes the number taken (UC-61 step 3).
    const [issue] = await device.workItems.tasks('app');
    const item = await device.engine.item(issue?.id ?? '');
    await device.engine.save({
      itemId: item?.itemId ?? '',
      kind: 'work-item',
      name: 'work-item',
      contentKeyId: item?.contentKeyId ?? '',
      body: changeRecord(item?.body ?? new Uint8Array(), { number: 1 }, Date.now()),
    });
    await store.getState().refresh();

    // Assert
    const numbered = screen.getByRole('article', { name: 'Fix the login' });
    await expect.poll(() => within(numbered).queryByText('#1')).not.toBeNull();
    expect(within(numbered).queryByText('Draft — no number yet')).toBeNull();
  });

  it('given the issue form, when shown, then it has labels and a due time, as a task has (the owner’s decision of 2026-12-12)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    showWithTasks('app');

    // Act
    const form = await openIssueForm();

    // Assert
    expect(within(form).getByLabelText('Due time')).toBeTruthy();
    expect(within(form).queryByLabelText('Tags')).toBeNull();
    expect(within(form).getByLabelText('Labels')).toBeTruthy();
  });

  it('given an issue with a due time, when it is created, then it keeps it, and its card shows it', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    showWithTasks('app');
    const form = await openIssueForm();

    // Act
    await userEvent.type(within(form).getByLabelText('Title'), 'Release 1.0');
    fireEvent.change(within(form).getByLabelText('Due date'), { target: { value: '2026-12-20' } });
    fireEvent.change(within(form).getByLabelText('Due time'), { target: { value: '18:00' } });
    await userEvent.click(within(form).getByRole('button', { name: 'Create issue' }));

    // Assert
    await expect.poll(() => cardsIn('To do')).toEqual(['Release 1.0']);
    expect(within(screen.getByRole('article', { name: 'Release 1.0' })).getByText('Due 2026-12-20 18:00')).toBeTruthy();
    expect((await device.workItems.tasks('app')).map((issue) => [issue.kind, issue.dueTime])).toEqual([
      ['Issue', '18:00'],
    ]);
  });

  it.each([
    ['an empty title (AF-01)', {}, 'Title', 'A task needs a title.'],
    [
      'a start after the due date (AF-02)',
      { 'Start date': '2026-12-21', 'Due date': '2026-12-20' },
      'Start date',
      'The start date is after the due date: start on the due date or before.',
    ],
    [
      'a due time without a due date',
      { 'Due time': '18:00' },
      'Due date',
      'A due time needs a due date: set the date it is due.',
    ],
  ])(
    'given %s, when an issue is created, then the form says why under the field, and no card is added',
    async (_case, values, field, message) => {
      // Arrange
      await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
      showWithTasks('app');
      const form = await openIssueForm();
      if (field !== 'Title') {
        await userEvent.type(within(form).getByLabelText('Title'), 'Fix');
      }
      for (const [label, value] of Object.entries(values)) {
        fireEvent.change(within(form).getByLabelText(label), { target: { value } });
      }

      // Act
      await userEvent.click(within(form).getByRole('button', { name: 'Create issue' }));

      // Assert
      await expect.poll(() => said(within(form).getByLabelText(field))).toBe(message);
      expect(cardsIn('To do')).toEqual([]);
    },
  );

  it('given the form of a normal board, when an issue project is picked, then it is the issue form and creates an issue there, said where it went', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const { onOpenProject } = showWithTasks('home');
    const form = await openTaskForm();
    await expect.poll(() => within(form).getAllByRole('option').length).toBeGreaterThan(1);

    // Act
    await userEvent.selectOptions(within(form).getByLabelText('Project'), 'Mosaic app (app)');
    await userEvent.type(within(screen.getByRole('form', { name: 'New issue' })).getByLabelText('Title'), 'Fix');
    await userEvent.click(screen.getByRole('button', { name: 'Create issue' }));

    // Assert
    const status = await screen.findByText(/The issue is in Mosaic app, column To do\./u);
    await userEvent.click(within(status).getByRole('button', { name: 'Open Mosaic app' }));
    expect(onOpenProject).toHaveBeenCalledWith('app');
    expect((await device.workItems.tasks('app')).map((issue) => [issue.kind, issue.title])).toEqual([['Issue', 'Fix']]);
  });
});

/** The classes of `element`. */
const classesOf = (element: Element) => [...element.classList];

describe('the look of the board', () => {
  it("given a board, when shown, then New task is the one main action, and a column's and a card's own are quiet and small", async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act
    showWithTasks('home');

    // Assert
    await screen.findByRole('article', { name: 'Paint' });
    expect([...document.querySelectorAll('.button-primary')].map(({ textContent }) => textContent)).toEqual([
      'New task',
    ]);
    const small = [
      'Rename column To do',
      'Move To do left',
      'Move To do right',
      'Remove column To do',
      'New column',
      'Add to today: Paint',
    ];
    for (const name of small) {
      expect(classesOf(screen.getByRole('button', { name }))).toEqual(['button-quiet', 'button-small']);
    }
    expect(document.querySelectorAll('.button-danger')).toHaveLength(0);
  });

  it('given a column with work items, when it is asked to go, then what moves them and removes it is destructive', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({ project: 'home', title: 'Paint' });
    showWithTasks('home');
    await screen.findByRole('article', { name: 'Paint' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Remove column To do' }));

    // Assert
    const form = within(screen.getByRole('form', { name: 'Remove column' }));
    expect(classesOf(form.getByRole('button', { name: 'Move and remove' }))).toEqual(['button-danger']);
    expect(document.querySelectorAll('.button-danger')).toHaveLength(1);
  });

  it('given a project to delete, when asked, then only what confirms is destructive', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    showDeleting('home');

    // Act
    const dialog = await askDelete();

    // Assert
    expect(classesOf(within(dialog).getByRole('button', { name: 'Delete' }))).toEqual(['button-danger']);
    expect(document.querySelectorAll('.button-danger')).toHaveLength(1);
  });

  it('given the board not read yet, and then a column with nothing, when it says so, then each is a state line', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    show('home');

    // Assert
    expect(classesOf(screen.getByText('Reading the board…'))).toEqual(['state-note']);
    const [empty] = await screen.findAllByText('No work items.');
    expect(empty === undefined ? [] : classesOf(empty)).toContain('state-note');
  });
});
