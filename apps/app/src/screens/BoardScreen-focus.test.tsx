import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBoardStore } from '../stores/board-store';
import { createTaskEditStore } from '../stores/task-edit-store';
import { createTaskStore } from '../stores/task-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from '../stores/testing/projects';
import { BoardScreen } from './BoardScreen';

// UC-47 step 3 and AF-03 on screen (FR-PO-11): a task's completed focus sessions count against its estimate, shown beside
// it wherever the estimate shows, on its card and in its detail: "1 of 2 sessions", above the estimate once past it.
// The count comes from the completed sessions and follows each sync; without it (no Pomodoro on the device), the estimate
// shows alone.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.projects.create({ kind: 'Normal', name: 'Home' });
});

afterEach(() => {
  device.close();
});

/** A board with its tasks and their detail, its focus counts read from `counts`, or none without it. */
function showBoard(counts: Map<string, number> | null, sync: FakeProjectsSync | null = null) {
  const focusCounts = counts === null ? null : () => Promise.resolve(new Map(counts));
  const store = createBoardStore({
    projects: () => device.projects,
    workItems: () => device.workItems,
    sync,
    focusCounts,
  });
  const tasks = createTaskStore({ workItems: () => device.workItems, notes: () => device.notes });
  const editing = createTaskEditStore({
    workItems: () => device.workItems,
    notes: () => device.notes,
    projects: () => device.projects,
    sync,
    focusCounts,
  });
  render(<BoardScreen store={store} taskStore={tasks} taskEditStore={editing} projectKey="home" />);
  return { store, editing };
}

describe('focus sessions counted against the estimate (UC-47 step 3, AF-03)', () => {
  it('given a task estimated at two sessions with one completed, when its board is shown, then its card says 1 of 2 sessions', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 2 });

    // Act
    showBoard(new Map([[task.id, 1]]));

    // Assert
    const card = await screen.findByRole('article', { name: 'Paint the hall' });
    expect(await within(card).findByText('1 of 2 sessions')).toBeTruthy();
  });

  it('given a task with none completed, when shown, then its card says 0 of its estimate', async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 1 });

    // Act
    showBoard(new Map());

    // Assert
    const card = await screen.findByRole('article', { name: 'Paint the hall' });
    expect(await within(card).findByText('0 of 1 session')).toBeTruthy();
  });

  it('given a task past its estimate, when shown, then the count shows above it (AF-03)', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 2 });

    // Act
    showBoard(new Map([[task.id, 3]]));

    // Assert
    const card = await screen.findByRole('article', { name: 'Paint the hall' });
    expect(await within(card).findByText('3 of 2 sessions')).toBeTruthy();
  });

  it('given no count on this device, when shown, then the estimate shows alone', async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 2 });

    // Act
    showBoard(null);

    // Assert
    const card = await screen.findByRole('article', { name: 'Paint the hall' });
    expect(await within(card).findByText('2 sessions')).toBeTruthy();
  });

  it('given a session completed on another device, when the sync that brings it finishes, then the card counts it', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 2 });
    const counts = new Map<string, number>();
    const sync = new FakeProjectsSync();
    showBoard(counts, sync);
    const card = await screen.findByRole('article', { name: 'Paint the hall' });
    expect(await within(card).findByText('0 of 2 sessions')).toBeTruthy();
    counts.set(task.id, 1);

    // Act
    sync.synced(new Date());

    // Assert
    expect(await within(card).findByText('1 of 2 sessions')).toBeTruthy();
  });

  it('given a task with focus sessions completed, when its detail is opened, then the estimate says how many of it are done', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 4 });
    showBoard(new Map([[task.id, 3]]));
    const card = await screen.findByRole('article', { name: 'Paint the hall' });

    // Act
    await userEvent.click(within(card).getByRole('button', { name: 'Paint the hall' }));
    const detail = await screen.findByRole('dialog', { name: 'Task Paint the hall' });

    // Assert
    expect(await within(detail).findByText('Pomodoro sessions: 3 of 4 done.')).toBeTruthy();
  });

  it('given a task with no estimate but sessions completed, when its detail is opened, then it says how many are done', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall' });
    showBoard(new Map([[task.id, 2]]));
    const card = await screen.findByRole('article', { name: 'Paint the hall' });

    // Act
    await userEvent.click(within(card).getByRole('button', { name: 'Paint the hall' }));
    const detail = await screen.findByRole('dialog', { name: 'Task Paint the hall' });

    // Assert
    expect(await within(detail).findByText('Pomodoro sessions: 2 done.')).toBeTruthy();
  });

  it('given no count on this device, when the detail is opened, then the estimate says what it is in alone', async () => {
    // Arrange
    await device.workItems.createTask({ project: 'home', title: 'Paint the hall', estimate: 4 });
    showBoard(null);
    const card = await screen.findByRole('article', { name: 'Paint the hall' });

    // Act
    await userEvent.click(within(card).getByRole('button', { name: 'Paint the hall' }));
    const detail = await screen.findByRole('dialog', { name: 'Task Paint the hall' });

    // Assert
    expect(within(detail).getByText('Pomodoro sessions.')).toBeTruthy();
  });
});
