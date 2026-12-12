import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createBoardStore } from './board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-67 in the board store: a table's cell edited (steps 2 and 3, FR-VW-06) is the same edit of the work item as its
// detail makes (WorkItems.editTask), or, its column, the same move as the board makes (WorkItems.moveTask), so a task
// moved into the last column is done and an issue closed (UC-34, UC-63); a refusal keeps the old value and says why
// under the cell, with the detail's words (AF-01). Dates are fixed days, never compared with a clock.

let device: ProjectsDevice;
let sync: FakeProjectsSync;

beforeEach(async () => {
  device = await projectsDevice();
  sync = new FakeProjectsSync();
});

afterEach(() => {
  device.close();
});

function storeOf(onTaskChanged?: () => void) {
  return createBoardStore({
    projects: () => device.projects,
    workItems: () => device.workItems,
    views: () => device.views,
    milestones: () => device.milestones,
    sync,
    ...(onTaskChanged === undefined ? {} : { onTaskChanged }),
  });
}

/** Home, shown as the table Sheet, with Paint (tagged house, due 2030-03-20) in To do. */
async function home() {
  await device.projects.create({ kind: 'Normal', name: 'Home' });
  const paint = await device.workItems.createTask({
    project: 'home',
    title: 'Paint',
    tags: ['house'],
    dueDate: '2030-03-20',
  });
  const sheet = await device.views.add('home', { name: 'Sheet', type: 'table' });
  await device.views.use(sheet.id);
  return paint;
}

/** The task `id` as the store shows it. */
function shown(store: ReturnType<typeof storeOf>, id: string) {
  return [...store.getState().tasks.values()].flat().find((task) => task.id === id);
}

describe('the board store and a table cell edited (UC-67 steps 2 and 3)', () => {
  it('given a title cell, when saved, then the task holds it, the table shows it, and what shows tasks is told', async () => {
    // Arrange
    const paint = await home();
    const changed = vi.fn();
    const store = storeOf(changed);
    await store.getState().open('home');

    // Act
    const saved = await store.getState().editCell(paint.id, 'title', { changes: { title: 'Paint the hall' } });

    // Assert
    expect(saved).toBe(true);
    expect((await device.workItems.task(paint.id))?.title).toBe('Paint the hall');
    expect(shown(store, paint.id)?.title).toBe('Paint the hall');
    expect(store.getState().arranged?.groups[0]?.tasks.map((task) => task.title)).toEqual(['Paint the hall']);
    expect(store.getState().cellProblem).toBeNull();
    expect(store.getState().savingCell).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('given a labels, dates and estimate edit, when saved, then only those fields change, as the detail writes them', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    await store.getState().editCell(paint.id, 'tags', { changes: { addTags: ['paint'], removeTags: ['house'] } });
    await store.getState().editCell(paint.id, 'due', { changes: { dueDate: '2030-03-25', dueTime: '09:30' } });
    await store.getState().editCell(paint.id, 'start', { changes: { startDate: '2030-03-01' } });
    await store.getState().editCell(paint.id, 'estimate', { changes: { estimate: 3 } });

    // Assert
    expect(await device.workItems.task(paint.id)).toMatchObject({
      title: 'Paint',
      tags: ['paint'],
      startDate: '2030-03-01',
      dueDate: '2030-03-25',
      dueTime: '09:30',
      estimate: 3,
    });
  });

  it('given an empty title, when saved, then it is refused, the old title kept, and the cell says the detail’s words (AF-01)', async () => {
    // Arrange
    const paint = await home();
    const changed = vi.fn();
    const store = storeOf(changed);
    await store.getState().open('home');

    // Act
    const saved = await store.getState().editCell(paint.id, 'title', { changes: { title: '  ' } });

    // Assert
    expect(saved).toBe(false);
    expect(shown(store, paint.id)?.title).toBe('Paint');
    expect(store.getState().cellProblem).toEqual({
      taskId: paint.id,
      field: 'title',
      message: 'A task needs a title.',
    });
    expect(changed).not.toHaveBeenCalled();
  });

  it('given a start after the due date, when saved, then the start cell says why, and the next edit clears it (AF-01)', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    await store.getState().editCell(paint.id, 'start', { changes: { startDate: '2030-04-01' } });
    const refused = store.getState().cellProblem;
    await store.getState().editCell(paint.id, 'start', { changes: { startDate: '2030-03-01' } });

    // Assert
    expect(refused).toMatchObject({ taskId: paint.id, field: 'start' });
    expect(refused?.message).toMatch(/start/iu);
    expect(store.getState().cellProblem).toBeNull();
    expect((await device.workItems.task(paint.id))?.startDate).toBe('2030-03-01');
  });

  it('given a refusal said, when cleared, then it is no longer said', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');
    await store.getState().editCell(paint.id, 'estimate', { changes: { estimate: 0 } });

    // Act
    store.getState().clearCellProblem();

    // Assert
    expect(store.getState().cellProblem).toBeNull();
  });

  it('given a column cell set to the last column, when saved, then the task moves there, done, the move said (UC-34)', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');
    const done = store.getState().board?.columns.at(-1);

    // Act
    const saved = await store.getState().editCell(paint.id, 'column', { column: done?.id ?? '' });

    // Assert
    expect(saved).toBe(true);
    expect(await device.workItems.task(paint.id)).toMatchObject({ columnId: done?.id, done: true });
    expect(store.getState().taskMoved).toMatchObject({ title: 'Paint', columnName: 'Done', state: 'done' });
    expect(store.getState().cellProblem).toBeNull();
  });

  it('given an issue’s column cell set to the last column, when saved, then the issue is closed as completed (UC-63 AF-01)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const store = storeOf();
    await store.getState().open('app');
    const last = store.getState().board?.columns.at(-1);

    // Act
    await store.getState().editCell(issue.id, 'column', { column: last?.id ?? '' });

    // Assert
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: true, closeReason: 'Completed' });
  });

  it('given a column cell set to a column not on the board, when saved, then the column cell says why, not the board', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const saved = await store.getState().editCell(paint.id, 'column', { column: 'gone' });

    // Assert
    expect(saved).toBe(false);
    expect(store.getState().cellProblem).toMatchObject({ taskId: paint.id, field: 'column' });
    expect(store.getState().cellProblem?.message).not.toBe('');
    expect(store.getState().moveProblem).toBeNull();
  });

  it('given a cell being saved, when another is asked, then it is not made, one edit at a time', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const first = store.getState().editCell(paint.id, 'title', { changes: { title: 'One' } });
    const second = await store.getState().editCell(paint.id, 'title', { changes: { title: 'Two' } });

    // Assert
    expect(second).toBe(false);
    expect(await first).toBe(true);
    expect((await device.workItems.task(paint.id))?.title).toBe('One');
  });

  it('given no board open, when a cell is saved, then nothing is', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();

    // Act
    const saved = await store.getState().editCell(paint.id, 'title', { changes: { title: 'One' } });

    // Assert
    expect(saved).toBe(false);
  });

  it('given an issue project, when its board opens, then its milestones are offered with whether each is closed', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.milestones.create('app', { title: 'Alpha' });
    await device.milestones.close(beta.id);
    const store = storeOf();

    // Act
    await store.getState().open('app');

    // Assert
    expect(
      [...store.getState().milestoneOptions]
        .sort((a, b) => (a.title < b.title ? -1 : 1))
        .map(({ title, closed }) => [title, closed]),
    ).toEqual([
      ['Alpha', false],
      ['Beta', true],
    ]);
  });
});

describe('the board store and a table state cell (UC-67, UC-34 AF-01 and AF-02, UC-63)', () => {
  it('given a task ticked in its state cell, when saved, then it is done in the last column, said as the board says it', async () => {
    // Arrange
    const paint = await home();
    const changed = vi.fn();
    const store = storeOf(changed);
    await store.getState().open('home');
    const last = store.getState().board?.columns.at(-1);

    // Act
    const saved = await store.getState().editCell(paint.id, 'state', { done: true });

    // Assert
    expect(saved).toBe(true);
    expect(await device.workItems.task(paint.id)).toMatchObject({ done: true, columnId: last?.id });
    expect(store.getState().taskMoved).toMatchObject({ title: 'Paint', columnName: 'Done', state: 'done' });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('given a done task unticked in its state cell, when saved, then it is open again in the first column', async () => {
    // Arrange
    const paint = await home();
    await device.workItems.completeTask(paint.id);
    const store = storeOf();
    await store.getState().open('home');
    const first = store.getState().board?.columns[0];

    // Act
    await store.getState().editCell(paint.id, 'state', { done: false });

    // Assert
    expect(await device.workItems.task(paint.id)).toMatchObject({ done: false, columnId: first?.id });
    expect(store.getState().taskMoved).toMatchObject({ columnName: 'To do', state: 'reopened' });
  });

  it('given an open issue closed as not planned in its state cell, when saved, then it is closed so in the last column', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const store = storeOf();
    await store.getState().open('app');

    // Act
    await store.getState().editCell(issue.id, 'state', { close: 'NotPlanned' });

    // Assert
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: true, closeReason: 'NotPlanned' });
    expect(store.getState().taskMoved).toMatchObject({ state: 'done', closeReason: 'NotPlanned' });
  });

  it('given a closed issue, when its reason is changed, then it stays closed in its place with the new reason, said', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await device.workItems.closeIssue(issue.id, 'Completed');
    const store = storeOf();
    await store.getState().open('app');

    // Act
    await store.getState().editCell(issue.id, 'state', { close: 'NotPlanned' });

    // Assert
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: true, closeReason: 'NotPlanned' });
    expect(store.getState().taskMoved).toMatchObject({ state: 'reason', closeReason: 'NotPlanned' });
  });

  it('given a closed issue, when reopened in its state cell, then it is open in the first column, its reason cleared', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await device.workItems.closeIssue(issue.id, 'Completed');
    const store = storeOf();
    await store.getState().open('app');

    // Act
    await store.getState().editCell(issue.id, 'state', { close: null });

    // Assert
    expect(await device.workItems.task(issue.id)).toMatchObject({ done: false, closeReason: null });
    expect(store.getState().taskMoved).toMatchObject({ columnName: 'To do', state: 'reopened' });
  });

  it('given a task’s state cell given an issue’s closing, when saved, then the state cell says why, not the board', async () => {
    // Arrange
    const paint = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const saved = await store.getState().editCell(paint.id, 'state', { close: 'Completed' });

    // Assert
    expect(saved).toBe(false);
    expect(store.getState().cellProblem).toMatchObject({ taskId: paint.id, field: 'state' });
    expect(store.getState().moveProblem).toBeNull();
    expect((await device.workItems.task(paint.id))?.done).toBe(false);
  });
});
