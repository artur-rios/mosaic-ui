import { type Task } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMilestonesStore } from './milestones-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-65: an issue project's milestones listed with their state, due date and progress (step 1); one created, edited,
// closed and reopened (steps 2 and 3), the list read again after each; a title missing or taken refused under its field
// (AF-01); one deleted to the Trash, cleared from its issues (AF-02); "No issues" being a progress of none (AF-04); what
// another device changed, and its issues' closing, shown once a sync brought it.

let device: ProjectsDevice;
let issue: Task;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
  await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
});

afterEach(() => {
  device.close();
});

function storeOf(sync: FakeProjectsSync | null = null, onChanged?: () => void) {
  return createMilestonesStore({
    milestones: () => device.milestones,
    projects: () => device.projects,
    sync,
    ...(onChanged === undefined ? {} : { onChanged }),
  });
}

describe('the milestones store', () => {
  it('given an issue project’s milestones, when opened, then it lists them open first by due date, each with its progress', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Later' });
    await device.milestones.create('app', { title: 'Beta', dueDate: '2027-01-15' });
    await device.workItems.editTask(issue.id, { milestone: 'Beta' });
    const store = storeOf();

    // Act
    await store.getState().open('app');

    // Assert
    expect(store.getState().project?.name).toBe('Mosaic app');
    expect(store.getState().milestones?.map((each) => [each.title, each.dueDate, each.progress])).toEqual([
      ['Beta', '2027-01-15', { closed: 0, total: 1 }],
      ['Later', null, { closed: 0, total: 0 }],
    ]);
  });

  it('given a milestone created, edited, closed and reopened, then the list shows each change, and the board is told', async () => {
    // Arrange
    const onChanged = vi.fn();
    const store = storeOf(null, onChanged);
    await store.getState().open('app');

    // Act
    const created = await store.getState().create({ title: 'Beta', description: 'The **first** cut' });
    const id = store.getState().milestones?.[0]?.id ?? '';
    const edited = await store.getState().edit(id, { title: 'Beta 1', dueDate: '2027-01-15' });
    const closed = await store.getState().setClosed(id, true);
    const afterClosing = store.getState().milestones?.[0];
    const reopened = await store.getState().setClosed(id, false);

    // Assert
    expect([created, edited, closed, reopened]).toEqual([true, true, true, true]);
    expect(afterClosing).toMatchObject({ title: 'Beta 1', closed: true });
    expect(store.getState().milestones).toEqual([
      expect.objectContaining({
        title: 'Beta 1',
        description: 'The **first** cut',
        dueDate: '2027-01-15',
        closed: false,
      }),
    ]);
    expect(onChanged).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['no title', { title: ' ' }, 'title', 'A milestone needs a title.'],
    ['a title taken, ignoring case', { title: 'BETA' }, 'title', 'Another milestone of this project'],
    ['a due date that is no day', { title: 'Gamma', dueDate: '2027-02-30' }, 'dueDate', 'YYYY-MM-DD'],
  ])('given %s, when created, then it is refused under its field (AF-01)', async (_case, input, field, message) => {
    // Arrange
    await device.milestones.create('app', { title: 'Beta' });
    const store = storeOf();
    await store.getState().open('app');

    // Act
    const created = await store.getState().create(input);

    // Assert
    expect(created).toBe(false);
    expect(store.getState().problem).toEqual({ of: field, message: expect.stringContaining(message) as string });
    expect(store.getState().milestones).toHaveLength(1);
    store.getState().clearProblem();
    expect(store.getState().problem).toBeNull();
  });

  it('given a milestone on an issue, when deleted, then it leaves the list and the issue, and says how many issues it was cleared from (AF-02)', async () => {
    // Arrange
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.workItems.editTask(issue.id, { milestone: beta.id });
    const store = storeOf();
    await store.getState().open('app');

    // Act
    const removed = await store.getState().remove(beta.id);

    // Assert
    expect(removed).toBe(true);
    expect(store.getState().milestones).toEqual([]);
    expect(store.getState().deleted).toEqual({ title: 'Beta', issues: 1 });
    expect((await device.workItems.task(issue.id))?.milestone).toBeNull();
  });

  it('given a milestone whose issue is closed on another device, when a sync finishes, then its progress follows (UC-63 AF-03)', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Beta' });
    await device.workItems.editTask(issue.id, { milestone: 'Beta' });
    const sync = new FakeProjectsSync();
    const store = storeOf(sync);
    await store.getState().open('app');

    // Act
    await device.workItems.closeIssue(issue.id, 'Completed');
    sync.synced(new Date());
    await vi.waitFor(() => {
      expect(store.getState().milestones?.[0]?.progress).toEqual({ closed: 1, total: 1 });
    });

    // Assert
    expect(store.getState().loadProblem).toBeNull();
  });

  it.each([
    ['a normal project', 'inbox', 'not-issue'],
    ['no project with that key', 'gone', 'not-found'],
  ])('given %s, when opened, then it says why there are no milestones', async (_case, key, problem) => {
    // Arrange
    const store = storeOf();

    // Act
    await store.getState().open(key);

    // Assert
    expect(store.getState().loadProblem).toBe(problem);
    expect(store.getState().milestones).toBeNull();
  });

  it('given the milestones open, when forgotten, then nothing of them stays', async () => {
    // Arrange
    await device.milestones.create('app', { title: 'Beta' });
    const store = storeOf();
    await store.getState().open('app');

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState()).toMatchObject({ projectKey: null, project: null, milestones: null, deleted: null });
  });
});
