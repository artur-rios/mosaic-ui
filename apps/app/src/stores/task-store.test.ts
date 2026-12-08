import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTaskStore } from './task-store';
import { projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-32: a task created from the form (step 2) in the project the form is for, or the Inbox when it is for none (the
// dashboard's form, UC-41); each refusal said under the field it is about (AF-01 to AF-03, AF-05); a link to a note
// that does not exist offered for creation, the note made and the task created with it (AF-04).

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

  it('given an issue project, when a task is created in it, then it is refused, said of the project', async () => {
    // Arrange
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const store = storeOf();

    // Act
    const task = await store.getState().create({ project: 'app', title: 'Fix' });

    // Assert
    expect(task).toBeNull();
    expect(store.getState().problem).toMatchObject({ field: 'project' });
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
