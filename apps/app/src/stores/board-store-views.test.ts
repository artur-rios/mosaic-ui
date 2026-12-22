import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBoardStore } from './board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-66 in the board store: a project's views, the one shown (the one last shown on this device, or the first:
// FR-VW-08), its work items as it arranges them (FR-TK-09), and adding, renaming, retyping, editing and deleting views,
// each refusal said by its field or of the views (AF-01 to AF-03). Dates are fixed days, never compared with a clock.

let device: ProjectsDevice;
let sync: FakeProjectsSync;

beforeEach(async () => {
  device = await projectsDevice();
  sync = new FakeProjectsSync();
});

afterEach(() => {
  device.close();
});

function storeOf() {
  return createBoardStore({
    projects: () => device.projects,
    workItems: () => device.workItems,
    views: () => device.views,
    milestones: () => device.milestones,
    sync,
  });
}

/** Home with Paint (tagged home, due 2026-12-20) and Shop (due 2026-12-15) in To do, and Call (tagged home) in Doing. */
async function home() {
  const project = await device.projects.create({ kind: 'Normal', name: 'Home' });
  await device.workItems.createTask({ project: 'home', title: 'Paint', tags: ['home'], dueDate: '2026-12-20' });
  await device.workItems.createTask({ project: 'home', title: 'Shop', dueDate: '2026-12-15' });
  const call = await device.workItems.createTask({ project: 'home', title: 'Call', tags: ['home'] });
  const board = await device.projects.board(project.id);
  await device.workItems.moveTask(call.id, { column: board?.columns[1]?.id ?? '' });
  return project;
}

const titles = (tasks: readonly { title: string }[] | undefined) => tasks?.map((task) => task.title);

describe('the board store and a project views (UC-66)', () => {
  it('given a new project, when its board opens, then it shows its one view, the Board, its columns all there (step 1)', async () => {
    // Arrange
    await home();
    const store = storeOf();

    // Act
    await store.getState().open('home');

    // Assert
    const { views, activeView, arranged } = store.getState();
    expect(views.map((view) => [view.name, view.type])).toEqual([['Board', 'Board']]);
    expect(activeView?.name).toBe('Board');
    expect(arranged?.groups.map((group) => [group.name, titles(group.tasks)])).toEqual([
      ['To do', ['Paint', 'Shop']],
      ['Doing', ['Call']],
      ['Done', []],
    ]);
  });

  it('given a view added, when it is shown, then the project opens on it next on this device, and on the first once it is deleted (FR-VW-08)', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const added = await store.getState().addView('Due soon', 'list');
    const shownAfterAdding = store.getState().activeView?.name;
    const again = storeOf();
    await again.getState().open('home');
    const reopened = again.getState().activeView?.name;
    await again.getState().deleteView(again.getState().activeView?.id ?? '');

    // Assert
    expect(added).toBe(true);
    expect(shownAfterAdding).toBe('Due soon');
    expect(reopened).toBe('Due soon');
    expect(again.getState().activeView?.name).toBe('Board');
    expect(again.getState().views.map((view) => view.name)).toEqual(['Board']);
  });

  it('given a list, when it is filtered by a tag and sorted by due date, then it shows the matching work items in that order (step 3)', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');
    await store.getState().addView('Home jobs', 'list');
    const id = store.getState().activeView?.id ?? '';

    // Act
    const edited = await store.getState().editView(id, {
      filters: { tags: ['HOME'] },
      sorting: { field: 'due', direction: 'asc' },
    });

    // Assert
    expect(edited).toBe(true);
    const { arranged } = store.getState();
    expect(arranged).toMatchObject({ type: 'List', grouped: false, sorted: true, count: 2 });
    expect(arranged?.groups.map((group) => titles(group.tasks))).toEqual([['Paint', 'Call']]);
  });

  it('given a view, when another is shown, then its own work items show, and showing the first again shows the board', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');
    const board = store.getState().activeView?.id ?? '';
    await store.getState().addView('Plan', 'roadmap');

    // Act
    const roadmap = store.getState().arranged;
    await store.getState().showView(board);

    // Assert
    expect(roadmap?.groups.map((group) => titles(group.tasks))).toEqual([['Shop', 'Paint']]);
    expect(titles(roadmap?.undated ?? [])).toEqual(['Call']);
    expect(store.getState().activeView?.name).toBe('Board');
    expect(store.getState().arranged?.type).toBe('Board');
  });

  it('given a view renamed and given another type, when read, then it keeps its filters and sorting (FR-VW-04)', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');
    await store.getState().addView('Home jobs', 'list');
    const id = store.getState().activeView?.id ?? '';
    await store.getState().editView(id, { filters: { tags: ['home'] }, grouping: { field: 'column' } });

    // Act
    await store.getState().renameView(id, 'Chores');
    await store.getState().setViewType(id, 'table');

    // Assert
    expect(store.getState().activeView).toMatchObject({
      name: 'Chores',
      type: 'Table',
      filters: { tags: ['home'] },
      grouping: { field: 'column' },
    });
    expect(store.getState().arranged?.groups.map((group) => [group.name, titles(group.tasks)])).toEqual([
      ['To do', ['Paint']],
      ['Doing', ['Call']],
    ]);
  });

  it.each([
    [
      'taken in other case',
      'BOARD',
      'Another view of this project already has this name (names are compared ignoring case).',
    ],
    ['empty', ' ', 'A view needs a name.'],
  ])(
    'given a name %s, when a view is added, then it is refused under the name (AF-03)',
    async (_case, name, message) => {
      // Arrange
      await home();
      const store = storeOf();
      await store.getState().open('home');

      // Act
      const added = await store.getState().addView(name, 'list');

      // Assert
      expect(added).toBe(false);
      expect(store.getState().viewProblem).toEqual({ action: 'add', viewId: null, field: 'name', message });
      expect(store.getState().views).toHaveLength(1);
    },
  );

  it('given the last view, when it is deleted, then it is refused saying why, and it stays (AF-02)', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');
    const id = store.getState().activeView?.id ?? '';

    // Act
    const deleted = await store.getState().deleteView(id);

    // Assert
    expect(deleted).toBe(false);
    expect(store.getState().viewProblem).toEqual({
      action: 'delete',
      viewId: id,
      field: null,
      message: 'A project keeps at least 1 view: add another before deleting this one.',
    });
    store.getState().clearViewProblem();
    expect(store.getState().viewProblem).toBeNull();
    expect(store.getState().views).toHaveLength(1);
  });

  it('given 20 views, when another is added, then it is refused saying why (AF-01)', async () => {
    // Arrange
    await home();
    for (let n = 2; n <= 20; n++) {
      await device.views.add('home', { name: `View ${String(n)}`, type: 'list' });
    }
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const added = await store.getState().addView('One more', 'list');

    // Assert
    expect(added).toBe(false);
    expect(store.getState().viewProblem?.message).toBe(
      'A project has at most 20 views: delete one before adding another.',
    );
    expect(store.getState().views).toHaveLength(20);
  });

  it('given an issue project with a milestone, when its board opens, then the filter offers the milestone', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const beta = await device.milestones.create('app', { title: 'Beta' });
    const store = storeOf();

    // Act
    await store.getState().open('app');

    // Assert
    expect(store.getState().milestoneOptions).toEqual([{ id: beta.id, title: 'Beta', closed: false, dueDate: null }]);
  });

  it('given a view shown, when another device deletes it and a sync finishes, then the board shows the first view', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');
    await store.getState().addView('Due soon', 'list');
    const id = store.getState().activeView?.id ?? '';

    // Act
    await device.views.delete(id);
    sync.synced(new Date('2026-12-12T10:00:00Z'));

    // Assert
    await expect.poll(() => store.getState().activeView?.name).toBe('Board');
  });

  it('given no views here, when a board opens, then it shows it whole with no view', async () => {
    // Arrange
    await home();
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });

    // Act
    await store.getState().open('home');

    // Assert
    expect(store.getState()).toMatchObject({ views: [], activeView: null, arranged: null });
    expect(await store.getState().addView('Due soon', 'list')).toBe(false);
  });
});
