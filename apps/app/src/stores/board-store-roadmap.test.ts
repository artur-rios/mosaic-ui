import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { TaskNotFoundError, type Task, type WorkItems } from '@mosaic/core';

import { createBoardStore } from './board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-68 in the board store: a roadmap's dates changed on its timeline (steps 2 and 3, FR-VW-07) are the very edit of the
// work item its detail and a table's cell make (WorkItems.editTask), so validation, history, sync and a repeating task's
// rules follow, its due time kept; a milestone's marker moved is the milestone's own edit (Milestones.edit, UC-65). The
// changes are made one after another, none dropped; a refusal is said and the old dates shown. Where each roadmap was
// left, its zoom and first day, is kept on the device (AF-02). Dates are fixed days, never compared with a clock.

let device: ProjectsDevice;
let sync: FakeProjectsSync;

beforeEach(async () => {
  device = await projectsDevice();
  sync = new FakeProjectsSync();
});

afterEach(() => {
  device.close();
});

function storeOf(
  more: { onTaskChanged?: () => void; onMilestoneChanged?: () => void; workItems?: () => WorkItems } = {},
) {
  return createBoardStore({
    projects: () => device.projects,
    workItems: more.workItems ?? (() => device.workItems),
    views: () => device.views,
    milestones: () => device.milestones,
    sync,
    ...(more.onTaskChanged === undefined ? {} : { onTaskChanged: more.onTaskChanged }),
    ...(more.onMilestoneChanged === undefined ? {} : { onMilestoneChanged: more.onMilestoneChanged }),
  });
}

/** Home, shown as the roadmap Plan, with Paint (2030-03-01 to 2030-03-20, due at 14:30) and Call (no dates). */
async function home() {
  await device.projects.create({ kind: 'Normal', name: 'Home' });
  const paint = await device.workItems.createTask({
    project: 'home',
    title: 'Paint',
    startDate: '2030-03-01',
    dueDate: '2030-03-20',
    dueTime: '14:30',
  });
  const call = await device.workItems.createTask({ project: 'home', title: 'Call' });
  const plan = await device.views.add('home', { name: 'Plan', type: 'roadmap' });
  await device.views.use(plan.id);
  return { paint, call, plan };
}

/** The task `id` as the store shows it. */
function shown(store: ReturnType<typeof storeOf>, id: string) {
  return [...store.getState().tasks.values()].flat().find((task) => task.id === id);
}

describe('the board store and a roadmap’s dates (UC-68 steps 2 and 3)', () => {
  it('given a sync read while a change is read, when the change ends, then the board already shows it, not the read before', async () => {
    // Arrange: each read after the board opens waits for its focus counts until let go.
    const { paint } = await home();
    const reads: (() => void)[] = [];
    let held = false;
    const store = createBoardStore({
      projects: () => device.projects,
      workItems: () => device.workItems,
      views: () => device.views,
      milestones: () => device.milestones,
      sync,
      focusCounts: () =>
        held
          ? new Promise((resolve) => {
              reads.push(() => {
                resolve(new Map());
              });
            })
          : Promise.resolve(new Map()),
    });
    await store.getState().open('home');
    held = true;
    let whenSaved: Task | undefined;

    // Act: the change's read, then a sync's started after it, the change's ending first.
    const saving = store
      .getState()
      .setItemDates(paint.id, { startDate: '2030-03-04', dueDate: '2030-03-23' })
      .then((saved) => {
        whenSaved = shown(store, paint.id);
        return saved;
      });
    await vi.waitFor(() => {
      expect(reads).toHaveLength(1);
    });
    sync.synced(new Date('2030-03-01T09:00:00Z'));
    await vi.waitFor(() => {
      expect(reads).toHaveLength(2);
    });
    reads[0]?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    reads[1]?.();

    // Assert
    expect(await saving).toBe(true);
    expect(whenSaved).toMatchObject({ startDate: '2030-03-04', dueDate: '2030-03-23' });
  });

  it('given a bar moved, when saved, then the work item holds both dates, its due time kept, the roadmap shows it, and what shows tasks is told', async () => {
    // Arrange
    const { paint } = await home();
    const changed = vi.fn();
    const store = storeOf({ onTaskChanged: changed });
    await store.getState().open('home');

    // Act
    const saved = await store.getState().setItemDates(paint.id, { startDate: '2030-03-04', dueDate: '2030-03-23' });

    // Assert
    expect(saved).toBe(true);
    expect(await device.workItems.task(paint.id)).toMatchObject({
      startDate: '2030-03-04',
      dueDate: '2030-03-23',
      dueTime: '14:30',
    });
    expect(shown(store, paint.id)).toMatchObject({ startDate: '2030-03-04', dueDate: '2030-03-23' });
    expect(store.getState().roadmapProblem).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('given an undated item placed, when saved, then it has the dates and leaves the undated', async () => {
    // Arrange
    const { call } = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    await store.getState().setItemDates(call.id, { startDate: '2030-03-11', dueDate: '2030-03-17' });

    // Assert
    expect(store.getState().arranged?.undated).toEqual([]);
    expect(store.getState().arranged?.groups[0]?.tasks.map((task) => task.title)).toEqual(['Paint', 'Call']);
  });

  it('given a repeating task’s due date moved, when saved, then its series moves with it, as its detail’s edit does (UC-35, UC-36)', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const rent = await device.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: '2030-03-05' });
    await device.workItems.setRecurrence(rent.id, { kind: 'Schedule', interval: 1, intervalUnit: 'months' });
    const store = storeOf();
    await store.getState().open('home');

    // Act
    await store.getState().setItemDates(rent.id, { dueDate: '2030-03-10' });

    // Assert
    const task = await device.workItems.task(rent.id);
    expect(task?.dueDate).toBe('2030-03-10');
    expect(task?.recurrence).toMatchObject({ interval: 1, intervalUnit: 'months', anchorDay: 10 });
  });

  it('given a start after the due date, when saved, then it is refused with the detail’s words, the old dates kept (AF-01 guard)', async () => {
    // Arrange
    const { paint } = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const saved = await store.getState().setItemDates(paint.id, { startDate: '2030-03-25' });

    // Assert
    expect(saved).toBe(false);
    expect(store.getState().roadmapProblem).toEqual({
      id: paint.id,
      message: 'The start date is after the due date: start on the due date or before.',
    });
    expect(shown(store, paint.id)).toMatchObject({ startDate: '2030-03-01', dueDate: '2030-03-20' });
  });

  it('given a work item gone meanwhile, when its dates are saved, then the refusal is said, and the next change clears it', async () => {
    // Arrange
    const { paint } = await home();
    const refusing = Object.create(device.workItems) as WorkItems;
    refusing.editTask = () => Promise.reject(new TaskNotFoundError());
    let service = refusing;
    const store = storeOf({ workItems: () => service });
    await store.getState().open('home');

    // Act
    const refused = await store.getState().setItemDates(paint.id, { dueDate: '2030-03-21' });
    const problem = store.getState().roadmapProblem;
    service = device.workItems;
    await store.getState().setItemDates(paint.id, { dueDate: '2030-03-22' });

    // Assert
    expect(refused).toBe(false);
    expect(problem).toEqual({ id: paint.id, message: new TaskNotFoundError().message });
    expect(store.getState().roadmapProblem).toBeNull();
  });

  it('given changes asked one after another, when saved, then each is made in turn, none dropped', async () => {
    // Arrange
    const { paint } = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    const first = store.getState().setItemDates(paint.id, { startDate: '2030-03-02', dueDate: '2030-03-21' });
    const second = store.getState().setItemDates(paint.id, { startDate: '2030-03-03', dueDate: '2030-03-22' });
    const results = await Promise.all([first, second]);

    // Assert
    expect(results).toEqual([true, true]);
    expect(await device.workItems.task(paint.id)).toMatchObject({ startDate: '2030-03-03', dueDate: '2030-03-22' });
    expect(store.getState().savingDates).toBe(false);
  });

  it('given no board open, when dates are saved, then nothing is', async () => {
    // Arrange
    const { paint } = await home();
    const store = storeOf();

    // Act, Assert
    expect(await store.getState().setItemDates(paint.id, { dueDate: '2030-03-21' })).toBe(false);
    expect(await store.getState().setMilestoneDue('any', '2030-03-21')).toBe(false);
    expect((await device.workItems.task(paint.id))?.dueDate).toBe('2030-03-20');
  });
});

describe('the board store and a roadmap’s milestones (UC-68 step 1 and 2, UC-65)', () => {
  it('given an issue project, when its board opens, then its milestones are offered with their due dates', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.milestones.create('app', { title: 'Beta', dueDate: '2030-04-30' });
    const store = storeOf();

    // Act
    await store.getState().open('app');

    // Assert
    expect(store.getState().milestoneOptions).toEqual([
      expect.objectContaining({ title: 'Beta', closed: false, dueDate: '2030-04-30' }),
    ]);
  });

  it('given a milestone’s marker moved, when saved, then the milestone holds its new due date, as its own edit, and what shows milestones is told', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const beta = await device.milestones.create('app', { title: 'Beta', dueDate: '2030-04-30' });
    const changed = vi.fn();
    const store = storeOf({ onMilestoneChanged: changed });
    await store.getState().open('app');

    // Act
    const saved = await store.getState().setMilestoneDue(beta.id, '2030-05-07');

    // Assert
    expect(saved).toBe(true);
    expect((await device.milestones.get(beta.id))?.dueDate).toBe('2030-05-07');
    expect(store.getState().milestoneOptions[0]?.dueDate).toBe('2030-05-07');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('given a milestone gone meanwhile, when its marker is saved, then the refusal is said of it', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const beta = await device.milestones.create('app', { title: 'Beta', dueDate: '2030-04-30' });
    const store = storeOf();
    await store.getState().open('app');
    await device.milestones.delete(beta.id);

    // Act
    const saved = await store.getState().setMilestoneDue(beta.id, '2030-05-07');

    // Assert
    expect(saved).toBe(false);
    expect(store.getState().roadmapProblem?.id).toBe(beta.id);
    expect(store.getState().roadmapProblem?.message).not.toBe('');
  });
});

describe('the board store and where a roadmap was left (UC-68 AF-02)', () => {
  it('given a roadmap left in months, when the board opens again on a new store, then it says where it was left; another view says nothing', async () => {
    // Arrange
    const { plan } = await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act
    await store.getState().keepRoadmapPlace(plan.id, { zoom: 'months', from: '2030-02-01' });
    const again = storeOf();
    await again.getState().open('home');

    // Assert
    expect(again.getState().roadmapPlace).toEqual({ zoom: 'months', from: '2030-02-01' });
    const board = again.getState().views[0]?.id ?? '';
    await again.getState().showView(board);
    expect(again.getState().roadmapPlace).toBeNull();
  });

  it('given a place that cannot be kept, when kept, then the roadmap shows all the same, nothing said', async () => {
    // Arrange
    await home();
    const store = storeOf();
    await store.getState().open('home');

    // Act, Assert
    await expect(
      store.getState().keepRoadmapPlace('no-such-view', { zoom: 'weeks', from: '2030-03-04' }),
    ).resolves.toBeUndefined();
    expect(store.getState().roadmapProblem).toBeNull();
  });
});
