import { firstOccurrence, localDate } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTaskEditStore } from './task-edit-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-33: a task opened from its card (step 1), its fields changed and saved, only what changed written (step 2), each
// refusal said under its field as UC-32's (AF-01); moved to another normal project, into its board's first column (step
// 3); its subtasks ticked, added, renamed, moved and removed; its links added, a missing note offered for creation, and
// removed; deleted to the Trash. What another device changed shows once a sync brought it (AF-02). UC-35: the task made
// to repeat, its first due date set when it had none (step 3), a rule refused under the repeat (AF-01), and stopped (AF-02).

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
  await device.projects.create({ kind: 'Normal', name: 'Home' });
  await device.projects.create({ kind: 'Normal', name: 'Garden' });
});

afterEach(() => {
  device.close();
});

function storeOf(
  options: { onChanged?: () => void; onNoteCreated?: () => void; sync?: FakeProjectsSync; agent?: boolean } = {},
) {
  return createTaskEditStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    sync: options.sync ?? null,
    ...(options.onChanged === undefined ? {} : { onChanged: options.onChanged }),
    ...(options.onNoteCreated === undefined ? {} : { onNoteCreated: options.onNoteCreated }),
  });
}

async function paint() {
  return device.workItems.createTask({
    project: 'home',
    title: 'Paint the hall',
    dueDate: '2026-12-12',
    dueTime: '18:30',
    subtasks: ['Buy paint', 'Tape the edges'],
  });
}

describe('the task edit store', () => {
  it('given a task, when opened, then it holds the task, where it is, and the projects it can move to', async () => {
    // Arrange
    const task = await paint();
    const store = storeOf();

    // Act
    await store.getState().open(task.id);

    // Assert
    expect(store.getState()).toMatchObject({
      task: { id: task.id, title: 'Paint the hall' },
      place: { projectName: 'Home', projectKey: 'home', columnName: 'To do' },
      gone: false,
      problem: null,
    });
    expect(store.getState().choices?.map((project) => project.key)).toEqual(['inbox', 'garden', 'home']);
  });

  it('given changes, when saved, then the task holds them, the board is told, and only they were written', async () => {
    // Arrange
    const task = await paint();
    const onChanged = vi.fn();
    const store = storeOf({ onChanged });
    await store.getState().open(task.id);

    // Act
    const saved = await store.getState().save({ title: 'Paint the hall twice', estimate: 2, addTags: ['diy'] });

    // Assert
    expect(saved).toMatchObject({ title: 'Paint the hall twice', estimate: 2, tags: ['diy'], dueTime: '18:30' });
    expect(store.getState().task).toEqual(saved);
    expect(onChanged).toHaveBeenCalledExactlyOnceWith(saved);
  });

  it.each([
    ['an empty title', { title: ' ' }, 'title', 'A task needs a title.'],
    ['the due date cleared under its time', { dueDate: null }, 'dueDate', 'A due time needs a due date'],
    ['an estimate of 0', { estimate: 0 }, 'estimate', 'at least 1'],
    ['a start after the due date', { startDate: '2026-12-13' }, 'startDate', 'start'],
  ])(
    'given %s, when saved, then it is refused, said under its field, and nothing changes (AF-01)',
    async (_case, changes, field, message) => {
      // Arrange
      const task = await paint();
      const onChanged = vi.fn();
      const store = storeOf({ onChanged });
      await store.getState().open(task.id);

      // Act
      const saved = await store.getState().save(changes);

      // Assert
      expect(saved).toBeNull();
      expect(store.getState().problem).toEqual({ field, message: expect.stringContaining(message) as string });
      expect(onChanged).not.toHaveBeenCalled();
      expect(await device.workItems.task(task.id)).toEqual(task);
    },
  );

  it('given another project, when saved, then it is at the end of that board first column, and the place says so (step 3)', async () => {
    // Arrange
    const task = await paint();
    const garden = (await device.projects.list()).find((project) => project.key === 'garden');
    const store = storeOf();
    await store.getState().open(task.id);

    // Act
    const saved = await store.getState().save({ project: garden?.id ?? '' });

    // Assert
    expect(saved?.projectId).toBe(garden?.id);
    expect(store.getState().place).toMatchObject({ projectName: 'Garden', projectKey: 'garden', columnName: 'To do' });
  });

  it('given a link to a missing note, when saved, then it is offered; created, the link is saved with it', async () => {
    // Arrange
    const task = await paint();
    const onNoteCreated = vi.fn();
    const store = storeOf({ onNoteCreated });
    await store.getState().open(task.id);

    // Act
    const refused = await store.getState().save({ addLinks: ['House/Plumbers'] });
    const offered = store.getState().missingNote;
    const saved = await store.getState().createMissingNote({ addLinks: ['House/Plumbers'] });

    // Assert
    expect(refused).toBeNull();
    expect(offered).toBe('House/Plumbers');
    expect(saved?.links).toMatchObject([{ path: 'House/Plumbers.md' }]);
    expect(onNoteCreated).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({ missingNote: null, problem: null });
  });

  it('given a linked note, when its link is removed, then the task links to none', async () => {
    // Arrange
    await device.notes.create({ name: 'Plan', folder: '' });
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint', links: ['Plan'] });
    const store = storeOf();
    await store.getState().open(task.id);

    // Act
    const saved = await store.getState().save({ removeLinks: [task.links[0]?.noteId ?? ''] });

    // Assert
    expect(saved?.links).toEqual([]);
  });

  it('given its subtasks, when ticked, added, renamed, moved and removed, then the checklist holds the result', async () => {
    // Arrange
    const task = await paint();
    const [buy, tape] = task.subtasks;
    const onChanged = vi.fn();
    const store = storeOf({ onChanged });
    await store.getState().open(task.id);

    // Act
    await store.getState().setSubtaskDone(buy?.id ?? '', true);
    await store.getState().addSubtask('Sand');
    await store.getState().renameSubtask(tape?.id ?? '', 'Tape');
    await store.getState().moveSubtask(tape?.id ?? '', 0);
    await store.getState().removeSubtask(buy?.id ?? '');

    // Assert
    expect(store.getState().task?.subtasks.map(({ text, done }) => [text, done])).toEqual([
      ['Tape', false],
      ['Sand', false],
    ]);
    expect(onChanged).toHaveBeenCalledTimes(5);
  });

  it('given an empty subtask, when added, then it is refused under the subtasks', async () => {
    // Arrange
    const task = await paint();
    const store = storeOf();
    await store.getState().open(task.id);

    // Act
    const added = await store.getState().addSubtask(' ');

    // Assert
    expect(added).toBe(false);
    expect(store.getState().problem?.field).toBe('subtasks');
  });

  it('given a task without a due date, when made to repeat, then it holds the rule and its first due date (UC-35)', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Water the plants' });
    const onChanged = vi.fn();
    const store = storeOf({ onChanged });
    await store.getState().open(task.id);
    const rule = { kind: 'Schedule', weekdays: ['mon', 'wed'] } as const;

    // Act
    const repeated = await store.getState().repeat({ ...rule, weekdays: [...rule.weekdays] });

    // Assert
    expect(repeated).toBe(true);
    expect(store.getState().task).toMatchObject({
      recurrence: rule,
      dueDate: firstOccurrence({ ...rule, weekdays: [...rule.weekdays] }, localDate(new Date())),
    });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it.each([
    ['no day of the week', { kind: 'Schedule', weekdays: [] }, 'Pick at least one day of the week'],
    ['an interval of 0', { kind: 'Schedule', interval: 0, intervalUnit: 'weeks' }, 'from 1 to 999'],
    ['0 days after completion', { kind: 'AfterCompletion', daysAfterCompletion: 0 }, 'from 1 to 999'],
  ] as const)(
    'given %s, when made to repeat, then it is refused under the repeat, and nothing changes (UC-35 AF-01)',
    async (_case, rule, message) => {
      // Arrange
      const task = await paint();
      const onChanged = vi.fn();
      const store = storeOf({ onChanged });
      await store.getState().open(task.id);

      // Act
      const repeated = await store.getState().repeat(JSON.parse(JSON.stringify(rule)) as never);

      // Assert
      expect(repeated).toBe(false);
      expect(store.getState().problem).toEqual({
        field: 'recurrence',
        message: expect.stringContaining(message) as string,
      });
      expect(onChanged).not.toHaveBeenCalled();
      expect(await device.workItems.task(task.id)).toEqual(task);
    },
  );

  it('given a repeating task, when stopped, then it does not repeat and keeps its due date (UC-35 AF-02)', async () => {
    // Arrange
    const task = await paint();
    await device.workItems.setRecurrence(task.id, { kind: 'Schedule', dayOfMonth: 12 });
    const store = storeOf();
    await store.getState().open(task.id);

    // Act
    const stopped = await store.getState().repeat(null);

    // Assert
    expect(stopped).toBe(true);
    expect(store.getState().task).toMatchObject({ recurrence: null, dueDate: '2026-12-12', dueTime: '18:30' });
  });

  it('given the task, when deleted, then it is in the Trash, the board is told, and the store holds none', async () => {
    // Arrange
    const task = await paint();
    const onDeleted = vi.fn();
    const store = createTaskEditStore({
      workItems: () => device.workItems,
      notes: () => device.notes,
      projects: () => device.projects,
      sync: null,
      onDeleted,
    });
    await store.getState().open(task.id);

    // Act
    const deleted = await store.getState().remove();

    // Assert
    expect(deleted).toBe(true);
    expect(onDeleted).toHaveBeenCalledOnce();
    expect(store.getState().task).toBeNull();
    expect((await device.workItems.trashEntries()).map((entry) => entry.id)).toEqual([task.id]);
  });

  it('given the task open, when a sync brought a change to it, then it shows it; deleted meanwhile, then it says so', async () => {
    // Arrange
    const task = await paint();
    const sync = new FakeProjectsSync();
    const store = storeOf({ sync });
    await store.getState().open(task.id);

    // Act
    await device.workItems.editTask(task.id, { title: 'Paint it' });
    sync.synced(new Date('2026-12-08T10:00:00Z'));
    await vi.waitFor(() => {
      expect(store.getState().task?.title).toBe('Paint it');
    });
    await device.workItems.deleteTask(task.id);
    sync.synced(new Date('2026-12-08T10:01:00Z'));

    // Assert
    await vi.waitFor(() => {
      expect(store.getState().gone).toBe(true);
    });
  });

  it('given a task id no task has, when opened, then it says the task is gone', async () => {
    // Arrange
    const store = storeOf();

    // Act
    await store.getState().open('nope');

    // Assert
    expect(store.getState()).toMatchObject({ task: null, gone: true });
  });

  it('given the task open, when closed, then nothing of it stays', async () => {
    // Arrange
    const task = await paint();
    const store = storeOf();
    await store.getState().open(task.id);
    await store.getState().save({ title: ' ' });

    // Act
    store.getState().close();

    // Assert
    expect(store.getState()).toMatchObject({ task: null, place: null, problem: null, missingNote: null, gone: false });
  });
});

describe('the task edit store planning the task for today (UC-39)', () => {
  it('given an open task, when added to today and removed, then the task holds its plan each time, and the board is told', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Sort the post' });
    const onChanged = vi.fn();
    const store = storeOf({ onChanged });
    await store.getState().open(task.id);

    // Act
    const added = await store.getState().setPlanned(true);
    const planned = store.getState().task?.plannedFor;
    const removed = await store.getState().setPlanned(false);

    // Assert
    expect([added, removed]).toEqual([true, true]);
    expect(planned).toBe(localDate(new Date()));
    expect(store.getState().task?.plannedFor).toBeNull();
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it('given a done task, when added to today, then it says why, of the task (AF-02)', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Sort the post' });
    await device.workItems.completeTask(task.id);
    const store = storeOf();
    await store.getState().open(task.id);

    // Act
    const added = await store.getState().setPlanned(true);

    // Assert
    expect(added).toBe(false);
    expect(store.getState().problem).toEqual({
      field: null,
      message: 'The task is done: only an open task can be added to today.',
    });
  });
});

describe('the task edit store on an agent device', () => {
  it('given an agent device, when it deletes a task, then it is refused, saying why', async () => {
    // Arrange
    const agent = await projectsDevice({ agent: true });
    const store = createTaskEditStore({
      workItems: () => agent.workItems,
      notes: () => agent.notes,
      projects: () => agent.projects,
      sync: null,
    });
    store.setState({
      task: { ...(await paint()) },
    });

    // Act
    const deleted = await store.getState().remove();

    // Assert
    expect(deleted).toBe(false);
    expect(store.getState().problem).toEqual({ field: null, message: expect.stringContaining('agent') as string });
    agent.close();
  });
});

describe('the task edit store closing and reopening an issue (UC-63)', () => {
  async function issue() {
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    return device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
  }

  it('given an open issue, when it is closed as not planned, its reason changed and reopened, then the issue and where it is follow each time, and the board is told', async () => {
    // Arrange
    const made = await issue();
    const onChanged = vi.fn();
    const store = storeOf({ onChanged });
    await store.getState().open(made.id);

    // Act
    const closed = await store.getState().setClosed('NotPlanned');
    const afterClosing = { task: store.getState().task, place: store.getState().place };
    const changed = await store.getState().setClosed('Completed');
    const reason = store.getState().task?.closeReason;
    const reopened = await store.getState().setClosed(null);

    // Assert
    expect([closed, changed, reopened]).toEqual([true, true, true]);
    expect(afterClosing).toMatchObject({
      task: { done: true, closeReason: 'NotPlanned' },
      place: { columnName: 'Closed' },
    });
    expect(reason).toBe('Completed');
    expect(store.getState()).toMatchObject({
      task: { done: false, closeReason: null },
      place: { columnName: 'To do' },
      problem: null,
    });
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  it('given a task open, when it is closed as an issue, then it says why, of the task, and it is unchanged', async () => {
    // Arrange
    const task = await paint();
    const store = storeOf();
    await store.getState().open(task.id);

    // Act
    const closed = await store.getState().setClosed('Completed');

    // Assert
    expect(closed).toBe(false);
    expect(store.getState().problem).toMatchObject({ field: null });
    expect((await device.workItems.task(task.id))?.done).toBe(false);
  });
});
