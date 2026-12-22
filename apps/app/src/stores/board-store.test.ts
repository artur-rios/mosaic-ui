import {
  BOARD_COLUMN_KIND,
  changeRecord,
  PROJECT_KIND,
  WORK_ITEM_KIND,
  writeBoardColumnRecord,
  localDate,
  writeProjectRecord,
  type BoardWorkItems,
  type ColumnWorkItem,
  type ProjectWorkItems,
} from '@mosaic/core';
import { PROJECT_A_KEY_ID } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createBoardStore } from './board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-28 step 4: the new project's board opens, its columns first to last; it follows what a sync brought. UC-29: the
// open project is renamed or given another key, each refusal said by its field. UC-30: its columns are added, renamed,
// moved and removed, each refusal said by its field or of the board. UC-31: the open project is deleted to the Trash,
// asked first where its work items go when it holds some; the Inbox's board opens then.

let device: ProjectsDevice;
let sync: FakeProjectsSync;

beforeEach(async () => {
  device = await projectsDevice();
  sync = new FakeProjectsSync();
});

afterEach(() => {
  device.close();
});

describe('the board store', () => {
  it('given an issue project, when its board is opened by its key, then it shows its columns and its Board view', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const store = createBoardStore({ projects: () => device.projects, sync });

    // Act
    await store.getState().open('app');

    // Assert
    const { board, problem } = store.getState();
    expect(problem).toBeNull();
    expect(board?.project).toMatchObject({ name: 'Mosaic app', key: 'app', kind: 'Issue' });
    expect(board?.view?.name).toBe('Board');
    expect(board?.columns.map((column) => column.name)).toEqual(['To do', 'Doing', 'Closed']);
  });

  it('given no project with the key, when its board is opened, then it is not found', async () => {
    // Arrange
    const store = createBoardStore({ projects: () => device.projects, sync });

    // Act
    await store.getState().open('nothing');

    // Assert
    expect(store.getState()).toMatchObject({ board: null, problem: { kind: 'not-found' } });
  });

  it('given no vault to sync, when a board is opened, then it is not available', async () => {
    // Arrange
    const store = createBoardStore({ projects: null, sync: null });

    // Act
    await store.getState().open('app');

    // Assert
    expect(store.getState()).toMatchObject({ available: false, board: null });
  });

  it('given a board open, when its project is given another key and a sync finishes, then the same board stays open', async () => {
    // Arrange
    const created = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');
    const item = await device.engine.item(created.id);
    await device.engine.save({
      itemId: created.id,
      kind: 'project',
      name: 'project',
      contentKeyId: created.contentKeyId,
      body: changeRecord(item?.body ?? new Uint8Array(), { key: 'house' }, Date.now()),
    });

    // Act
    sync.synced(new Date('2026-12-07T10:00:00.000Z'));

    // Assert
    await expect.poll(() => store.getState().board?.project.key).toBe('house');
  });

  it('given a board open, when forgotten (signed out), then nothing of it stays', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState()).toMatchObject({ board: null, problem: null });
  });
});

describe('the board store renaming its project (UC-29)', () => {
  it('given a board open, when its project is given a new name and key, then the board shows both and the project is answered', async () => {
    // Arrange
    const created = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');

    // Act
    const renamed = await store.getState().rename({ name: ' House ', key: 'house' });

    // Assert
    expect(renamed).toMatchObject({ id: created.id, name: 'House', key: 'house' });
    expect(store.getState()).toMatchObject({
      renaming: false,
      renameProblem: null,
      board: { project: { id: created.id, name: 'House', key: 'house' } },
    });
    expect((await device.projects.get('house'))?.id).toBe(created.id);
    expect(await device.projects.get('home')).toBeNull();
  });

  it.each([
    ['an empty name (AF-01)', { name: ' ' }, 'name', 'A project needs a name.'],
    ['a taken name (AF-01)', { name: 'OFFICE' }, 'name', 'Another project already has this name'],
    ["the Inbox's name (AF-01)", { name: 'inbox' }, 'name', 'The name Inbox is left to the Inbox'],
    ['a key with capitals (AF-02)', { key: 'House' }, 'key', 'only lowercase letters'],
    ['a key too long (AF-02)', { key: 'h'.repeat(21) }, 'key', 'at most 20 characters'],
    ['a taken key (AF-02)', { key: 'office' }, 'key', 'Another project already has this key.'],
    ["the Inbox's key (AF-02)", { key: 'inbox' }, 'key', 'The key inbox is left to the Inbox'],
  ])(
    'given %s, when the project is renamed, then it is refused saying why, by its field',
    async (_case, changes, field, message) => {
      // Arrange
      await device.projects.create({ kind: 'Normal', name: 'Home' });
      await device.projects.create({ kind: 'Normal', name: 'Office' });
      const store = createBoardStore({ projects: () => device.projects, sync });
      await store.getState().open('home');

      // Act
      const renamed = await store.getState().rename(changes);

      // Assert
      expect(renamed).toBeNull();
      expect(store.getState().renameProblem).toMatchObject({
        field,
        message: expect.stringContaining(message) as string,
      });
      expect(store.getState().board?.project).toMatchObject({ name: 'Home', key: 'home' });
    },
  );

  it('given an agent device with a board open, when it renames the project, then it is refused: only a full device can', async () => {
    // Arrange
    const agent = await projectsDevice({ agent: true });
    await agent.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Home', key: 'home', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    const store = createBoardStore({ projects: () => agent.projects, sync });
    await store.getState().open('home');

    // Act
    const renamed = await store.getState().rename({ name: 'House' });

    // Assert
    expect(renamed).toBeNull();
    expect(store.getState().renameProblem).toEqual({
      field: null,
      message: 'An agent device cannot rename projects. Use a full device.',
    });
    agent.close();
  });

  it('given a locked vault, when the project is renamed, then it asks to unlock first', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');
    await device.storage.delete('mosaic.vault-keys');

    // Act
    await store.getState().rename({ name: 'House' });

    // Assert
    expect(store.getState().renameProblem).toEqual({
      field: null,
      message: "The vault's keys are not on this device: unlock the vault to rename a project.",
    });
  });

  it('given no board open, when a project is renamed, then nothing happens', async () => {
    // Arrange
    const store = createBoardStore({ projects: () => device.projects, sync });

    // Act
    const renamed = await store.getState().rename({ name: 'House' });

    // Assert
    expect(renamed).toBeNull();
    expect(store.getState().renameProblem).toBeNull();
  });

  it('given a refusal said, when the form is closed, then the refusal is gone', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');
    await store.getState().rename({ name: ' ' });

    // Act
    store.getState().clearRenameProblem();

    // Assert
    expect(store.getState().renameProblem).toBeNull();
  });

  it('given its project given another key, when the board is opened by the new key, then it stays on screen while it is read again', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');
    await store.getState().rename({ key: 'house' });

    // Act
    const opening = store.getState().open('house');
    const meanwhile = store.getState();
    await opening;

    // Assert
    expect(meanwhile.board?.project.key).toBe('house');
    expect(meanwhile.opened).toBe('house');
    expect(store.getState()).toMatchObject({ opened: 'house', problem: null, board: { project: { key: 'house' } } });
  });
});

/** The names of the open board's columns, first to last. */
function columnNames(store: ReturnType<typeof createBoardStore>): string[] | undefined {
  return store.getState().board?.columns.map((column) => column.name);
}

/** The identifier of the open board's column named `name`. */
function columnOf(store: ReturnType<typeof createBoardStore>, name: string): string {
  return store.getState().board?.columns.find((column) => column.name === name)?.id ?? 'none';
}

async function openHome() {
  await device.projects.create({ kind: 'Normal', name: 'Home' });
  const store = createBoardStore({ projects: () => device.projects, sync });
  await store.getState().open('home');
  return store;
}

describe('the board store managing its columns (UC-30)', () => {
  it('given a board open, when a column is added, then it shows before the last column', async () => {
    // Arrange
    const store = await openHome();

    // Act
    const added = await store.getState().addColumn(' Review ');

    // Assert
    expect(added).toBe(true);
    expect(columnNames(store)).toEqual(['To do', 'Doing', 'Review', 'Done']);
    expect(store.getState()).toMatchObject({ changingColumns: false, columnProblem: null });
  });

  it.each([
    ['an empty name', '  ', 'A column needs a name.'],
    ['a name the board has, in other letter case', 'doing', 'Another column of this board already has this name'],
  ])('given %s, when a column is added, then it is refused by its field (AF-03)', async (_case, name, message) => {
    // Arrange
    const store = await openHome();

    // Act
    const added = await store.getState().addColumn(name);

    // Assert
    expect(added).toBe(false);
    expect(store.getState().columnProblem).toMatchObject({
      action: 'add',
      columnId: null,
      field: 'name',
      message: expect.stringContaining(message) as string,
    });
    expect(columnNames(store)).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given a board of 8 columns, when another is added, then it is refused, said of the board (AF-01)', async () => {
    // Arrange
    const store = await openHome();
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      await store.getState().addColumn(name);
    }

    // Act
    const added = await store.getState().addColumn('Six');

    // Assert
    expect(added).toBe(false);
    expect(store.getState().columnProblem).toEqual({
      action: 'add',
      columnId: null,
      field: null,
      message: 'A board has at most 8 columns: remove one before adding another.',
    });
  });

  it('given a column, when it is renamed, then the board shows its new name; a name taken is refused by its field', async () => {
    // Arrange
    const store = await openHome();
    const doing = columnOf(store, 'Doing');

    // Act
    const taken = await store.getState().renameColumn(doing, 'DONE');
    const problem = store.getState().columnProblem;
    const renamed = await store.getState().renameColumn(doing, 'In progress');

    // Assert
    expect([taken, renamed]).toEqual([false, true]);
    expect(problem).toMatchObject({ action: 'rename', columnId: doing, field: 'name' });
    expect(columnNames(store)).toEqual(['To do', 'In progress', 'Done']);
    expect(store.getState().columnProblem).toBeNull();
  });

  it('given a column, when it is moved to another place, then the board shows the new order', async () => {
    // Arrange
    const store = await openHome();

    // Act
    const moved = await store.getState().moveColumn(columnOf(store, 'Done'), 0);

    // Assert
    expect(moved).toBe(true);
    expect(columnNames(store)).toEqual(['Done', 'To do', 'Doing']);
  });

  it('given a column being renamed, when a column is moved before the rename ends, then both are made, in turn', async () => {
    // Arrange: a drag dropped while the rename the board already shows is still being saved.
    const store = await openHome();
    const renaming = store.getState().renameColumn(columnOf(store, 'Doing'), 'In progress');

    // Act
    const moving = store.getState().moveColumn(columnOf(store, 'Done'), 0);

    // Assert
    expect(await Promise.all([renaming, moving])).toEqual([true, true]);
    expect(columnNames(store)).toEqual(['Done', 'To do', 'In progress']);
    expect(store.getState()).toMatchObject({ changingColumns: false, columnProblem: null });
  });

  it('given column changes under way, when another board is opened, then they are made on their board and the one open stays', async () => {
    // Arrange
    const store = await openHome();
    await device.projects.create({ kind: 'Normal', name: 'House' });
    const renaming = store.getState().renameColumn(columnOf(store, 'Doing'), 'In progress');
    const moving = store.getState().moveColumn(columnOf(store, 'Done'), 0);

    // Act
    const opening = store.getState().open('house');
    const results = await Promise.all([renaming, moving]);
    await opening;

    // Assert
    expect(results).toEqual([true, true]);
    expect(store.getState().board?.project.key).toBe('house');
    expect(columnNames(store)).toEqual(['To do', 'Doing', 'Done']);
    expect(store.getState()).toMatchObject({ changingColumns: false, columnProblem: null });
    await store.getState().open('home');
    expect(columnNames(store)).toEqual(['Done', 'To do', 'In progress']);
  });

  it('given a column moved past the board, when moved, then it is refused, said of the board', async () => {
    // Arrange
    const store = await openHome();

    // Act
    const moved = await store.getState().moveColumn(columnOf(store, 'Done'), 3);

    // Assert
    expect(moved).toBe(false);
    expect(store.getState().columnProblem).toMatchObject({
      action: 'move',
      field: null,
      message: "A column's position on this board is from 1 to 3.",
    });
  });

  it('given a column, when it is removed, then it leaves the board; at 2 columns removing is refused (AF-02)', async () => {
    // Arrange
    const store = await openHome();

    // Act
    const removed = await store.getState().removeColumn(columnOf(store, 'Doing'));
    const refused = await store.getState().removeColumn(columnOf(store, 'To do'));

    // Assert
    expect([removed, refused]).toEqual([true, false]);
    expect(columnNames(store)).toEqual(['To do', 'Done']);
    expect(store.getState().columnProblem).toMatchObject({
      action: 'remove',
      field: null,
      message: 'A board keeps at least 2 columns: add one before removing another.',
    });
  });

  it('given a column holding work items, when it is removed into the column chosen, then they move there first', async () => {
    // Arrange
    const moves: { ids: string[]; columnId: string }[] = [];
    const items: ColumnWorkItem[] = [];
    const workItems: BoardWorkItems = {
      of: () => Promise.resolve(items),
      move: (_project, ids, columnId) => {
        moves.push({ ids: [...ids], columnId });
        return Promise.resolve();
      },
      lastColumnChanged: () => Promise.resolve(),
      settleDone: () => Promise.resolve(0),
    };
    device.close();
    device = await projectsDevice({ workItems });
    const store = await openHome();
    items.push({ id: 'task-1', columnId: columnOf(store, 'Doing'), done: false });
    await store.getState().open('home');

    // Act
    await store.getState().removeColumn(columnOf(store, 'Doing'), columnOf(store, 'Done'));

    // Assert
    expect(moves).toEqual([{ ids: ['task-1'], columnId: columnOf(store, 'Done') }]);
    expect(columnNames(store)).toEqual(['To do', 'Done']);
  });

  it('given an agent device, when it adds a column, then it is refused, said of the board', async () => {
    // Arrange
    const agent = await projectsDevice({ agent: true });
    const project = await agent.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Home', key: 'home', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, name] of ['To do', 'Done'].entries()) {
      await agent.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
      });
    }
    const store = createBoardStore({ projects: () => agent.projects, sync });
    await store.getState().open('home');

    // Act
    const added = await store.getState().addColumn('Review');

    // Assert
    expect(added).toBe(false);
    expect(store.getState().columnProblem).toEqual({
      action: 'add',
      columnId: null,
      field: null,
      message: "An agent device cannot change a board's columns. Use a full device.",
    });
    agent.close();
  });

  it('given a locked vault, when a column is added, then it asks to unlock first', async () => {
    // Arrange
    const store = await openHome();
    await device.storage.delete('mosaic.vault-keys');

    // Act
    await store.getState().addColumn('Review');

    // Assert
    expect(store.getState().columnProblem).toMatchObject({
      field: null,
      message: "The vault's keys are not on this device: unlock the vault to change the board's columns.",
    });
  });

  it('given no board open, when a column is added, renamed, moved or removed, then nothing happens', async () => {
    // Arrange
    const store = createBoardStore({ projects: () => device.projects, sync });

    // Act
    const results = [
      await store.getState().addColumn('Review'),
      await store.getState().renameColumn('c', 'Review'),
      await store.getState().moveColumn('c', 0),
      await store.getState().removeColumn('c'),
    ];

    // Assert
    expect(results).toEqual([false, false, false, false]);
    expect(store.getState().columnProblem).toBeNull();
  });

  it('given a refusal said, when cleared, then it is gone', async () => {
    // Arrange
    const store = await openHome();
    await store.getState().addColumn(' ');

    // Act
    store.getState().clearColumnProblem();

    // Assert
    expect(store.getState().columnProblem).toBeNull();
  });
});

/** A project's work items as UC-32 and UC-61 will hold them: `held` of each project, what moved and what went. */
function fakeWorkItems(held: Record<string, number>) {
  const moves: { from: string; to: string }[] = [];
  const trashed: string[] = [];
  const workItems: ProjectWorkItems = {
    held: (projectId) => Promise.resolve({ workItems: held[projectId] ?? 0, milestones: 0 }),
    move: (from, target) => {
      moves.push({ from, to: target.projectId });
      return Promise.resolve();
    },
    trash: (projectId) => {
      trashed.push(projectId);
      return Promise.resolve();
    },
    trashedWith: () => Promise.resolve([]),
    open: () => Promise.resolve(new Map()),
  };
  return { workItems, moves, trashed };
}

describe('the board store deleting its project (UC-31)', () => {
  it('given a board open, when asked to delete, then it reads what the project holds; confirmed, it is in the Trash and the Inbox opens', async () => {
    // Arrange
    await device.makeInbox();
    const store = await openHome();

    // Act
    await store.getState().askDelete();
    const asked = store.getState().deletion;
    const inbox = await store.getState().deleteProject({});

    // Assert
    expect(asked).toMatchObject({ project: { key: 'home' }, held: { workItems: 0, milestones: 0 } });
    expect(inbox).toEqual({ inbox: 'inbox' });
    expect(store.getState().deletion).toBeNull();
    expect((await device.projects.list()).map((project) => project.key)).toEqual(['inbox']);
    expect((await device.projects.trashEntries()).map((entry) => entry.path)).toEqual(['Home']);
  });

  it('given a project holding tasks, when deleted with them moved, then they go to the Inbox first (step 2)', async () => {
    // Arrange
    const fake = fakeWorkItems({});
    device.close();
    device = await projectsDevice({ projectWorkItems: fake.workItems });
    await device.makeInbox();
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const inboxId = (await device.projects.get('inbox'))?.id ?? 'none';
    Object.assign(fake.workItems, {
      held: (projectId: string) => Promise.resolve({ workItems: projectId === home.id ? 3 : 0, milestones: 0 }),
    });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');
    await store.getState().askDelete();

    // Act
    const opened = await store.getState().deleteProject({ workItems: 'move' });

    // Assert
    expect(opened).toEqual({ inbox: 'inbox' });
    expect(fake.moves).toEqual([{ from: home.id, to: inboxId }]);
  });

  it('given a project holding tasks, when deleted without saying where they go, then it is refused, said, and nothing is deleted', async () => {
    // Arrange
    const fake = fakeWorkItems({});
    device.close();
    device = await projectsDevice({ projectWorkItems: fake.workItems });
    await device.makeInbox();
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    Object.assign(fake.workItems, {
      held: (projectId: string) => Promise.resolve({ workItems: projectId === home.id ? 2 : 0, milestones: 0 }),
    });
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('home');
    await store.getState().askDelete();

    // Act
    const opened = await store.getState().deleteProject({});

    // Assert
    expect(opened).toBeNull();
    expect(store.getState().deleteProblem).toBe(
      'The project holds 2 tasks: move them to the Inbox, or delete them with it.',
    );
    expect((await device.projects.list()).map((project) => project.key)).toEqual(['inbox', 'home']);
  });

  it('given the delete asked, when cancelled, then nothing changes and the question is gone (AF-03)', async () => {
    // Arrange
    await device.makeInbox();
    const store = await openHome();
    await store.getState().askDelete();

    // Act
    store.getState().cancelDelete();

    // Assert
    expect(store.getState().deletion).toBeNull();
    expect(store.getState().deleteProblem).toBeNull();
    expect((await device.projects.list()).map((project) => project.key)).toEqual(['inbox', 'home']);
    expect(store.getState().board?.project.key).toBe('home');
  });

  it("given the Inbox's board open, when asked to delete, then it is refused, said (AF-01)", async () => {
    // Arrange
    await device.makeInbox();
    const store = createBoardStore({ projects: () => device.projects, sync });
    await store.getState().open('inbox');

    // Act
    await store.getState().askDelete();

    // Assert
    expect(store.getState().deletion).toBeNull();
    expect(store.getState().deleteProblem).toBe('The Inbox cannot be deleted.');
  });

  it('given an agent device, when it deletes the project, then it is refused, naming the rule (AF-05)', async () => {
    // Arrange
    const agent = await projectsDevice({ agent: true });
    await agent.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Home', key: 'home', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    const store = createBoardStore({ projects: () => agent.projects, sync });
    await store.getState().open('home');

    // Act
    await store.getState().askDelete();

    // Assert
    expect(store.getState().deleteProblem).toBe('An agent device cannot delete projects. Use a full device.');
    agent.close();
  });

  it('given a locked vault, when the delete is asked, then it asks to unlock first', async () => {
    // Arrange
    const store = await openHome();
    await device.storage.delete('mosaic.vault-keys');

    // Act
    await store.getState().askDelete();

    // Assert
    expect(store.getState().deleteProblem).toBe(
      "The vault's keys are not on this device: unlock the vault to delete a project.",
    );
  });

  it('given no board open, when the delete is asked or confirmed, then nothing happens', async () => {
    // Arrange
    const store = createBoardStore({ projects: () => device.projects, sync });

    // Act
    await store.getState().askDelete();
    const opened = await store.getState().deleteProject({});

    // Assert
    expect(opened).toBeNull();
    expect(store.getState().deletion).toBeNull();
    expect(store.getState().deleteProblem).toBeNull();
  });
});

describe('the board store showing its tasks (UC-32)', () => {
  it('given tasks in a project, when its board is opened, then each column holds its tasks in their places', async () => {
    // Arrange
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({ project: 'home', title: 'Paint' });
    await device.workItems.createTask({ project: 'home', title: 'Call the plumber' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });

    // Act
    await store.getState().open('home');

    // Assert
    const [toDo, doing] = (await device.projects.board(home.id))?.columns ?? [];
    expect(
      store
        .getState()
        .tasks.get(toDo?.id ?? '')
        ?.map((task) => task.title),
    ).toEqual(['Paint', 'Call the plumber']);
    expect(store.getState().tasks.get(doing?.id ?? '')).toEqual([]);
  });

  it('given a board open, when a task is created elsewhere and a sync finishes, then it shows; read again, it shows too', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('home');
    await device.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act
    sync.synced(new Date('2026-12-08T10:00:00.000Z'));

    // Assert
    await expect.poll(() => [...store.getState().tasks.values()].flat().map((task) => task.title)).toEqual(['Paint']);
    await device.workItems.createTask({ project: 'home', title: 'Call' });
    await store.getState().refresh();
    expect([...store.getState().tasks.values()].flat().map((task) => task.title)).toEqual(['Paint', 'Call']);
  });

  it('given a board being opened, when a sync finishes while its first read is under way, then it shows what the sync brought', async () => {
    // Arrange: an open issue, which the board's first read finds open; before that read ends, the issue is closed, as a
    // sync bringing another device's close saves it, and the sync finishes.
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    let during: (() => Promise<void>) | null = async () => {
      await device.workItems.closeIssue(issue.id, 'Completed');
      sync.synced(new Date('2026-12-08T10:00:00.000Z'));
    };
    const taskBoard = device.workItems.taskBoard.bind(device.workItems);
    vi.spyOn(device.workItems, 'taskBoard').mockImplementation(async (projectId) => {
      const read = await taskBoard(projectId);
      const run = during;
      during = null;
      await run?.();
      return read;
    });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });

    // Act
    await store.getState().open('app');

    // Assert
    await expect
      .poll(() => [...store.getState().tasks.values()].flat().map(({ title, closeReason }) => ({ title, closeReason })))
      .toEqual([{ title: 'Fix the login', closeReason: 'Completed' }]);
  });

  it('given a board open with tasks, when forgotten (signed out), then none of them stays', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({ project: 'home', title: 'Paint' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('home');

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().tasks.size).toBe(0);
  });
});

describe('the board store moving its tasks (UC-34)', () => {
  /** Home's board open on a store with its tasks `titles`, in To do, in order. */
  async function homeWith(...titles: string[]) {
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const ids: string[] = [];
    for (const title of titles) {
      ids.push((await device.workItems.createTask({ project: 'home', title })).id);
    }
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('home');
    return { store, ids };
  }

  /** The titles in each column of the board on screen, by its name; a done one marked ✓. */
  function shown(store: ReturnType<typeof createBoardStore>): Record<string, string[]> {
    const { board, tasks } = store.getState();
    return Object.fromEntries(
      (board?.columns ?? []).map((column) => [
        column.name,
        (tasks.get(column.id) ?? []).map((task) => `${task.title}${task.done ? ' ✓' : ''}`),
      ]),
    );
  }

  it('given a task, when it is moved to a place in another column, then the board shows it there, and says where', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint', 'Sand', 'Tape');
    await store.getState().moveTask(ids[1] ?? '', columnOf(store, 'Doing'));

    // Act
    const moved = await store.getState().moveTask(ids[2] ?? '', columnOf(store, 'Doing'), 0);

    // Assert
    expect(moved).toBe(true);
    expect(shown(store)).toEqual({ 'To do': ['Paint'], Doing: ['Tape', 'Sand'], Done: [] });
    expect(store.getState().taskMoved).toEqual({
      taskId: ids[2],
      title: 'Tape',
      columnName: 'Doing',
      place: 1,
      of: 2,
      state: null,
      closeReason: null,
      next: null,
    });
    expect(store.getState().movingTask).toBe(false);
  });

  it('given a task, when it is moved into the last column and out again, then it is said done, then reopened (FR-TK-11, FR-TK-12)', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint');

    // Act
    await store.getState().moveTask(ids[0] ?? '', columnOf(store, 'Done'));
    const finished = { board: shown(store), moved: store.getState().taskMoved };
    await store.getState().moveTask(ids[0] ?? '', columnOf(store, 'To do'));

    // Assert
    expect(finished.board).toEqual({ 'To do': [], Doing: [], Done: ['Paint ✓'] });
    expect(finished.moved).toMatchObject({ columnName: 'Done', state: 'done' });
    expect(shown(store)).toEqual({ 'To do': ['Paint'], Doing: [], Done: [] });
    expect(store.getState().taskMoved).toMatchObject({ columnName: 'To do', state: 'reopened' });
  });

  it('given a task, when it is ticked and unticked, then it goes to the last column, done, and back to the first (AF-01, AF-02)', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint', 'Sand');

    // Act
    await store.getState().setTaskDone(ids[0] ?? '', true);
    const ticked = shown(store);
    await store.getState().setTaskDone(ids[0] ?? '', false);

    // Assert
    expect(ticked).toEqual({ 'To do': ['Sand'], Doing: [], Done: ['Paint ✓'] });
    expect(shown(store)).toEqual({ 'To do': ['Sand', 'Paint'], Doing: [], Done: [] });
    expect(store.getState().taskMoved).toMatchObject({ title: 'Paint', place: 2, of: 2, state: 'reopened' });
  });

  it('given a repeating task, when it is ticked, then the board shows its next occurrence in the first column and says when it is due (UC-36)', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint', 'Water');
    await device.workItems.editTask(ids[1] ?? '', { dueDate: '2098-01-05' });
    await device.workItems.setRecurrence(ids[1] ?? '', { kind: 'Schedule', interval: 1, intervalUnit: 'weeks' });

    // Act
    await store.getState().setTaskDone(ids[1] ?? '', true);

    // Assert
    expect(shown(store)).toEqual({ 'To do': ['Paint', 'Water'], Doing: [], Done: ['Water ✓'] });
    const next = store.getState().tasks.get(columnOf(store, 'To do'))?.[1];
    expect(next?.id).not.toBe(ids[1]);
    expect(store.getState().taskMoved).toMatchObject({
      taskId: ids[1],
      state: 'done',
      next: { taskId: next?.id, dueDate: '2098-01-12' },
    });
  });

  it('given a repeating task, when it is moved into the last column, then its next occurrence is said; reopened and ticked again, no second one is made (AF-01, AF-02)', async () => {
    // Arrange
    const { store, ids } = await homeWith('Water');
    await device.workItems.editTask(ids[0] ?? '', { dueDate: '2098-01-05' });
    await device.workItems.setRecurrence(ids[0] ?? '', { kind: 'Schedule', interval: 1, intervalUnit: 'weeks' });

    // Act
    await store.getState().moveTask(ids[0] ?? '', columnOf(store, 'Done'));
    const moved = store.getState().taskMoved;
    await store.getState().setTaskDone(ids[0] ?? '', false);
    const reopened = { board: shown(store), moved: store.getState().taskMoved };
    await store.getState().setTaskDone(ids[0] ?? '', true);

    // Assert
    expect(moved).toMatchObject({ state: 'done', next: { dueDate: '2098-01-12' } });
    expect(reopened.board).toEqual({ 'To do': ['Water', 'Water'], Doing: [], Done: [] });
    expect(reopened.moved).toMatchObject({ state: 'reopened', next: null });
    expect(shown(store)).toEqual({ 'To do': ['Water'], Doing: [], Done: ['Water ✓'] });
  });

  it('given a locked vault, when a task is moved, then it asks to unlock first, and the board stays', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint');
    await device.storage.delete('mosaic.vault-keys');

    // Act
    const moved = await store.getState().moveTask(ids[0] ?? '', columnOf(store, 'Doing'));

    // Assert
    expect(moved).toBe(false);
    expect(store.getState().moveProblem).toBe(
      "The vault's keys are not on this device: unlock the vault to move a task.",
    );
    expect(store.getState().taskMoved).toBeNull();
  });

  it('given a task deleted meanwhile, when it is moved, then it says why, and a later move clears it', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint', 'Sand');
    await device.workItems.deleteTask(ids[0] ?? '');

    // Act
    await store.getState().moveTask(ids[0] ?? '', columnOf(store, 'Doing'));
    const problem = store.getState().moveProblem;
    await store.getState().moveTask(ids[1] ?? '', columnOf(store, 'Doing'));

    // Assert
    expect(problem).toBe('There is no such task: it was deleted, or its id is not that of a task.');
    expect(store.getState().moveProblem).toBeNull();
    expect(shown(store)).toEqual({ 'To do': [], Doing: ['Sand'], Done: [] });
  });

  it('given no board open or no tasks, when a task is moved or ticked, then nothing happens', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const closed = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    const taskless = createBoardStore({ projects: () => device.projects, sync });
    await taskless.getState().open('home');

    // Act
    const results = [
      await closed.getState().moveTask('t', 'c'),
      await closed.getState().setTaskDone('t', true),
      await taskless.getState().moveTask('t', 'c'),
    ];

    // Assert
    expect(results).toEqual([false, false, false]);
  });

  it('given a board read starting while a move reads the board again, when the move ends, then it says where the task went', async () => {
    // Arrange: Home's board, whose tasks' reading starts another read of the board (a sync coming in) once, during the
    // move's own read.
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const id = (await device.workItems.createTask({ project: 'home', title: 'Paint' })).id;
    let during: (() => void) | null = null;
    const taskBoard = device.workItems.taskBoard.bind(device.workItems);
    vi.spyOn(device.workItems, 'taskBoard').mockImplementation((projectId) => {
      const run = during;
      during = null;
      run?.();
      return taskBoard(projectId);
    });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('home');
    let refreshed: Promise<void> = Promise.resolve();
    during = () => {
      refreshed = store.getState().refresh();
    };

    // Act
    const moved = await store.getState().moveTask(id, columnOf(store, 'Done'));
    await refreshed;

    // Assert
    expect(moved).toBe(true);
    expect(store.getState().taskMoved).toMatchObject({ columnName: 'Done', place: 1, of: 1, state: 'done' });
  });

  it('given a move said, when the board is forgotten or another opened, then it is said no more', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint');
    await device.projects.create({ kind: 'Normal', name: 'Garden' });
    await store.getState().moveTask(ids[0] ?? '', columnOf(store, 'Doing'));

    // Act
    await store.getState().open('garden');
    const opened = store.getState().taskMoved;
    store.getState().forget();

    // Assert
    expect(opened).toBeNull();
    expect(store.getState()).toMatchObject({ taskMoved: null, moveProblem: null });
  });
});

describe('the board store closing and reopening issues (UC-63)', () => {
  it('given an open issue, when it is ticked done and unticked from its card, then it is said closed as completed in the last column, then reopened in the first', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('app');

    // Act
    await store.getState().setTaskDone(issue.id, true);
    const closed = store.getState().taskMoved;
    await store.getState().setTaskDone(issue.id, false);

    // Assert
    expect(closed).toMatchObject({ columnName: 'Closed', state: 'done', closeReason: 'Completed' });
    expect(store.getState().taskMoved).toMatchObject({ columnName: 'To do', state: 'reopened', closeReason: null });
  });

  it('given an issue, when it is moved into the last column, then it is said closed as completed', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('app');

    // Act
    await store.getState().moveTask(issue.id, columnOf(store, 'Closed'));

    // Assert
    expect(store.getState().taskMoved).toMatchObject({ state: 'done', closeReason: 'Completed' });
    expect(store.getState().tasks.get(columnOf(store, 'Closed'))?.[0]).toMatchObject({ closeReason: 'Completed' });
  });
});

describe('the board store planning its tasks for today (UC-39)', () => {
  async function homeWith(...titles: string[]) {
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const ids: string[] = [];
    for (const title of titles) {
      ids.push((await device.workItems.createTask({ project: 'home', title })).id);
    }
    const onPlanned = vi.fn();
    const store = createBoardStore({
      projects: () => device.projects,
      workItems: () => device.workItems,
      sync,
      onPlanned,
    });
    await store.getState().open('home');
    return { store, ids, onPlanned };
  }

  function planOf(store: ReturnType<typeof createBoardStore>, id: string): string | null | undefined {
    return [...store.getState().tasks.values()].flat().find((task) => task.id === id)?.plannedFor;
  }

  it('given a task, when it is added to today and removed, then the board shows its plan each time, and says it changed', async () => {
    // Arrange
    const { store, ids, onPlanned } = await homeWith('Paint');
    const id = ids[0] ?? '';

    // Act
    const added = await store.getState().setTaskPlanned(id, true);
    const planned = planOf(store, id);
    const removed = await store.getState().setTaskPlanned(id, false);

    // Assert
    expect([added, removed]).toEqual([true, true]);
    expect(planned).toBe(localDate(new Date()));
    expect(planOf(store, id)).toBeNull();
    expect(onPlanned).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({ planningTask: false, planProblem: null });
  });

  it('given a task due today, when it is added to today, then it says why not (AF-01), and a later change clears it', async () => {
    // Arrange
    const { store, ids, onPlanned } = await homeWith('Pay rent', 'Paint');
    await device.workItems.editTask(ids[0] ?? '', { dueDate: localDate(new Date()) });

    // Act
    const added = await store.getState().setTaskPlanned(ids[0] ?? '', true);
    const problem = store.getState().planProblem;
    await store.getState().setTaskPlanned(ids[1] ?? '', true);

    // Assert
    expect(added).toBe(false);
    expect(problem).toBe('The task is due today or overdue: it is on today already.');
    expect(store.getState().planProblem).toBeNull();
    expect(onPlanned).toHaveBeenCalledTimes(1);
  });

  it('given a locked vault, when a task is added to today, then it asks to unlock first', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint');
    await device.storage.delete('mosaic.vault-keys');

    // Act
    await store.getState().setTaskPlanned(ids[0] ?? '', true);

    // Assert
    expect(store.getState().planProblem).toBe(
      "The vault's keys are not on this device: unlock the vault to plan a task.",
    );
  });

  it('given no board open, when a task is added to today, then nothing happens', async () => {
    // Arrange
    const closed = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });

    // Act
    const added = await closed.getState().setTaskPlanned('t', true);

    // Assert
    expect(added).toBe(false);
  });

  it('given a refusal said, when another board opens or the board is forgotten, then it is said no more', async () => {
    // Arrange
    const { store, ids } = await homeWith('Paint');
    await device.projects.create({ kind: 'Normal', name: 'Garden' });
    await store.getState().setTaskPlanned(ids[0] ?? '', false);

    // Act
    const said = store.getState().planProblem;
    await store.getState().open('garden');
    const opened = store.getState().planProblem;
    store.getState().forget();

    // Assert
    expect(said).toBe('The task is not planned for today: there is nothing to remove.');
    expect(opened).toBeNull();
    expect(store.getState().planProblem).toBeNull();
  });
});

describe('the board store and tasks that came back (UC-33, FR-SY-27, FR-SY-28)', () => {
  it.each([
    ['restored by a change on another device', { cameBack: true, withProject: false }],
    ['kept as a new task after a permanent deletion', { cameBack: true, keptFrom: 'deleted-task' }],
  ])(
    'given a task %s, when the sync finishes, then the board says it came back, naming its project and the device',
    async (_case, change) => {
      // Arrange
      await device.makeInbox();
      await device.projects.create({ kind: 'Normal', name: 'Home' });
      const task = await device.workItems.createTask({ project: 'home', title: 'Paint' });
      const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
      await store.getState().open('inbox');

      // Act
      sync.heard({
        itemId: task.id,
        kind: WORK_ITEM_KIND,
        name: WORK_ITEM_KIND,
        by: 'Phone',
        trashed: false,
        ...change,
      });
      sync.synced(new Date('2026-12-08T10:00:00.000Z'));

      // Assert
      await expect
        .poll(() => store.getState().tasksCameBack)
        .toEqual([{ title: 'Paint', projectName: 'Home', by: 'Phone' }]);
      store.getState().clearTasksCameBack();
      expect(store.getState().tasksCameBack).toEqual([]);
    },
  );

  it('given a task that came back with its project, or a change that brought nothing back, when the sync finishes, then the board says nothing', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint' });
    const store = createBoardStore({ projects: () => device.projects, workItems: () => device.workItems, sync });
    await store.getState().open('home');
    const heard = { itemId: task.id, kind: WORK_ITEM_KIND, name: WORK_ITEM_KIND, by: 'Phone', trashed: false };

    // Act
    sync.heard({ ...heard, cameBack: true, withProject: true });
    sync.heard({ ...heard, cameBack: false });
    sync.synced(new Date('2026-12-08T10:00:00.000Z'));
    await expect.poll(() => [...store.getState().tasks.values()].flat()).toHaveLength(1);

    // Assert
    expect(store.getState().tasksCameBack).toEqual([]);
  });
});
