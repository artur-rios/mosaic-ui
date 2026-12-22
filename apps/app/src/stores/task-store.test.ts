import { VaultLockedError, type Projects, type WorkItems } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTaskStore } from './task-store';
import { projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-32: a task created from the form (step 2) in the project the form is for, or the Inbox when it is for none (the
// dashboard's form); each refusal said under the field it is about (AF-01 to AF-03, AF-05); a link to a note that does
// not exist offered for creation, the note made and the task created with it (AF-04). In an issue project, an issue
// (UC-61). The form's projects to pick from (step 2, FR-TK-01): the normal and issue projects out of the Trash, the
// Inbox first; a work item created in another project than the form's says where it went.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
});

afterEach(() => {
  device.close();
});

function storeOf(options: { onCreated?: () => void; onNoteCreated?: () => void } = {}) {
  return createTaskStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    ...options,
  });
}

describe('the task store', () => {
  it('given every field, when created in a project, then it answers the task in the first column and calls back', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.notes.create({ name: 'Paint', folder: 'House' });
    const onCreated = vi.fn();
    const store = storeOf({ onCreated });

    // Act
    const task = await store.getState().create({
      project: 'home',
      title: 'Paint the hall',
      description: 'Two coats',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: ['diy'],
      estimate: 3,
      links: ['House/Paint'],
      subtasks: ['Buy paint'],
    });

    // Assert
    expect(task).toMatchObject({
      title: 'Paint the hall',
      dueTime: '18:30',
      links: [{ path: 'House/Paint.md' }],
      subtasks: [{ text: 'Buy paint', done: false }],
    });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(task);
    expect(store.getState()).toMatchObject({ creating: false, problem: null, missingNote: null });
  });

  it('given a form for no project, when a task is created, then it goes to the Inbox', async () => {
    // Arrange
    const store = storeOf();

    // Act
    const task = await store.getState().create({ title: 'Call the bank' });

    // Assert
    const inbox = (await device.projects.list()).find((project) => project.inbox);
    expect(task?.projectId).toBe(inbox?.id);
  });

  it.each([
    ['an empty title (AF-01)', { title: ' ' }, 'title', 'A task needs a title.'],
    ['a time without a date (AF-02)', { title: 'Call', dueTime: '09:00' }, 'dueDate', 'A due time needs a due date'],
    ['an estimate of 0 (AF-03)', { title: 'Call', estimate: 0 }, 'estimate', 'at least 1'],
    [
      'a start after the due date (AF-05)',
      { title: 'Call', startDate: '2026-12-13', dueDate: '2026-12-12' },
      'startDate',
      'start',
    ],
  ])(
    'given %s, when created, then it is refused, said under its field, and nothing is created',
    async (_case, input, field, message) => {
      // Arrange
      const onCreated = vi.fn();
      const store = storeOf({ onCreated });

      // Act
      const task = await store.getState().create(input);

      // Assert
      expect(task).toBeNull();
      expect(store.getState().problem).toEqual({ field, message: expect.stringContaining(message) as string });
      expect(onCreated).not.toHaveBeenCalled();
      expect(await device.workItems.tasks()).toEqual([]);
    },
  );

  it('given a link to a missing note, when created, then the note is offered; created, the task is too, linking it (AF-04)', async () => {
    // Arrange
    const onNoteCreated = vi.fn();
    const store = storeOf({ onNoteCreated });
    const input = { title: 'Call', links: ['House/Plumbers'] };

    // Act
    const refused = await store.getState().create(input);
    const offered = store.getState().missingNote;
    const said = store.getState().problem;
    const task = await store.getState().createMissingNote(input);

    // Assert
    expect(refused).toBeNull();
    expect(offered).toBe('House/Plumbers');
    expect(said).toMatchObject({ field: 'links' });
    expect(task?.links).toEqual([{ noteId: expect.any(String) as string, path: 'House/Plumbers.md' }]);
    expect(onNoteCreated).toHaveBeenCalledOnce();
    expect(store.getState()).toMatchObject({ problem: null, missingNote: null });
  });

  it('given an issue project, when a work item is created in it, then it is an issue, a draft without a number (UC-61)', async () => {
    // Arrange
    const app = await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const onCreated = vi.fn();
    const store = storeOf({ onCreated });

    // Act
    const issue = await store.getState().create({ project: 'app', title: 'Fix the login', tags: ['bug'] });

    // Assert
    expect(issue).toMatchObject({ kind: 'Issue', number: null, projectId: app.id, title: 'Fix the login' });
    expect(store.getState().placed).toMatchObject({ kind: 'Issue', projectKey: 'app', columnName: 'To do' });
    expect(onCreated).toHaveBeenCalledOnce();
  });

  it.each([
    ['an empty title (AF-01)', { title: ' ' }, 'title'],
    [
      'a start after the due date (AF-02)',
      { title: 'Fix', startDate: '2026-12-21', dueDate: '2026-12-20' },
      'startDate',
    ],
    ['a due time without a due date (UC-62)', { title: 'Fix', dueTime: '18:00' }, 'dueDate'],
  ])('given %s, when an issue is created, then it is refused under its field (UC-61)', async (_case, input, field) => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const store = storeOf();

    // Act
    const issue = await store.getState().create({ project: 'app', ...input });

    // Assert
    expect(issue).toBeNull();
    expect(store.getState().problem).toMatchObject({ field });
    expect(await device.workItems.tasks('app')).toEqual([]);
  });

  it('given no vault to sync, when a task is created, then it is not available and nothing happens', async () => {
    // Arrange
    const store = createTaskStore({ workItems: null, notes: null });

    // Act
    const task = await store.getState().create({ title: 'Call' });

    // Assert
    expect(task).toBeNull();
    expect(store.getState().available).toBe(false);
  });

  it('given a refusal said, when cleared, then it is gone', async () => {
    // Arrange
    const store = storeOf();
    await store.getState().create({ title: '' });

    // Act
    store.getState().clear();

    // Assert
    expect(store.getState()).toMatchObject({ problem: null, missingNote: null });
  });
});

describe('the task store picking a project (UC-32 step 2, FR-TK-01)', () => {
  it('given normal, issue and deleted projects, when the choices are read, then they are those out of the Trash, the Inbox first', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Work' });
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.projects.create({ kind: 'Normal', name: 'Old' });
    await device.projects.delete('old');
    const store = storeOf();

    // Act
    await store.getState().loadChoices();

    // Assert
    expect(store.getState().choices?.map((project) => project.key)).toEqual(['inbox', 'home', 'app', 'work']);
  });

  it('given a task created in a project, when it is saved, then the store says where it went: the project and its column', async () => {
    // Arrange
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const work = await device.projects.create({ kind: 'Normal', name: 'Work' });
    const store = storeOf();

    // Act
    const task = await store.getState().create({ project: work.id, title: 'Plan' });

    // Assert
    expect(task?.projectId).toBe(work.id);
    expect(store.getState().placed).toEqual({
      kind: 'Task',
      projectId: work.id,
      projectName: 'Work',
      projectKey: 'work',
      columnName: 'To do',
    });
    store.getState().clear();
    expect(store.getState().placed).toBeNull();
  });

  it('given no projects to read, when the choices are read, then there are none and nothing fails', async () => {
    // Arrange
    const store = createTaskStore({ workItems: null, notes: null, projects: null });

    // Act
    await store.getState().loadChoices();

    // Assert
    expect(store.getState().choices).toBeNull();
  });
});

describe('the task store when something fails', () => {
  it.each([
    [
      'a locked vault',
      new VaultLockedError(),
      "The vault's keys are not on this device: unlock the vault to create a task.",
    ],
    ['an unexpected failure', new Error('disk'), 'The task cannot be created right now. Try again.'],
  ])('given %s, when a task is created, then it says why of the form', async (_case, error, message) => {
    // Arrange
    const workItems = { createWorkItem: () => Promise.reject(error) } as unknown as WorkItems;
    const store = createTaskStore({ workItems: () => workItems, notes: null });

    // Act
    const task = await store.getState().create({ title: 'Call' });

    // Assert
    expect(task).toBeNull();
    expect(store.getState().problem).toEqual({ field: null, message });
  });

  it('given a task being created, when another is asked, then only the first is created', async () => {
    // Arrange
    const store = storeOf();

    // Act
    const [first, second] = await Promise.all([
      store.getState().create({ title: 'Call' }),
      store.getState().create({ title: 'Write' }),
    ]);

    // Assert
    expect(first?.title).toBe('Call');
    expect(second).toBeNull();
    expect((await device.workItems.tasks()).map((task) => task.title)).toEqual(['Call']);
  });

  it('given no note offered, when the missing note is created, then nothing happens', async () => {
    // Arrange
    const store = storeOf();

    // Act
    const task = await store.getState().createMissingNote({ title: 'Call', links: ['Plumbers'] });

    // Assert
    expect(task).toBeNull();
    expect(await device.workItems.tasks()).toEqual([]);
  });

  it("given a task's board that cannot be read, when it is created, then it is answered without saying where it went", async () => {
    // Arrange
    const created = await device.workItems.createTask({ title: 'Call' });
    const workItems = {
      createWorkItem: () => Promise.resolve(created),
      taskBoard: () => Promise.reject(new Error('locked')),
    } as unknown as WorkItems;
    const store = createTaskStore({ workItems: () => workItems, notes: null });

    // Act
    const task = await store.getState().create({ title: 'Call' });

    // Assert
    expect(task).toBe(created);
    expect(store.getState().placed).toBeNull();
  });

  it('given the projects cannot be read, when the choices are read, then there are none', async () => {
    // Arrange
    const projects = { list: () => Promise.reject(new VaultLockedError()) } as unknown as Projects;
    const store = createTaskStore({ workItems: null, notes: null, projects: () => projects });

    // Act
    await store.getState().loadChoices();

    // Assert
    expect(store.getState().choices).toBeNull();
  });
});
