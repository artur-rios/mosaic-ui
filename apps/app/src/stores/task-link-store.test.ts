import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTaskLinkStore } from './task-link-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-37: a checklist line's link to its task, mosaic://task/<id>, opens the task: found, it is its project's board with
// the task open; in the Trash or gone, the link says so. A task not here yet is looked for again once a sync finished.

let device: ProjectsDevice;

beforeEach(async () => {
  device = await projectsDevice();
  await device.makeInbox();
  await device.projects.create({ kind: 'Normal', name: 'Home' });
});

afterEach(() => {
  device.close();
});

function storeOf(sync: FakeProjectsSync | null = null) {
  return createTaskLinkStore({ workItems: () => device.workItems, sync });
}

describe('the task link store (UC-37)', () => {
  it('given a task, when its link is followed, then it is found in its project', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall' });
    const store = storeOf();

    // Act
    await store.getState().find(task.id);

    // Assert
    expect(store.getState().found).toEqual({ state: 'open', taskId: task.id, projectKey: 'home' });
  });

  it('given a task in the Trash, when its link is followed, then it says so', async () => {
    // Arrange
    const task = await device.workItems.createTask({ title: 'Paint the hall' });
    await device.workItems.deleteTask(task.id);
    const store = storeOf();

    // Act
    await store.getState().find(task.id);

    // Assert
    expect(store.getState().found).toEqual({ state: 'trashed' });
  });

  it('given a task not here yet, when its link is followed and a sync then brings it, then it is gone until found', async () => {
    // Arrange
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall' });
    const sync = new FakeProjectsSync();
    let synced = false;
    const workItems = {
      locateTask: (id: string) => (synced ? device.workItems.locateTask(id) : Promise.resolve({ state: 'gone' })),
    };
    const store = createTaskLinkStore({ workItems: () => workItems as never, sync });
    await store.getState().find(task.id);
    const before = store.getState().found;

    // Act
    synced = true;
    sync.synced(new Date('2026-12-08T10:00:00Z'));
    await vi.waitFor(() => {
      expect(store.getState().found.state).toBe('open');
    });

    // Assert
    expect(before).toEqual({ state: 'gone' });
    expect(store.getState().found).toEqual({ state: 'open', taskId: task.id, projectKey: 'home' });
  });

  it('given a link followed while another was being looked for, when both are found, then only the last one shows', async () => {
    // Arrange
    const first = await device.workItems.createTask({ project: 'home', title: 'First' });
    const second = await device.workItems.createTask({ title: 'Second' });
    const store = storeOf();

    // Act
    const slow = store.getState().find(first.id);
    await store.getState().find(second.id);
    await slow;

    // Assert
    expect(store.getState().found).toEqual({ state: 'open', taskId: second.id, projectKey: 'inbox' });
  });

  it('given no vault here, when a link is followed, then the task cannot be looked for', async () => {
    // Arrange
    const store = createTaskLinkStore({ workItems: null, sync: null });

    // Act
    await store.getState().find('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d');

    // Assert
    expect([store.getState().available, store.getState().found]).toEqual([false, { state: 'unavailable' }]);
  });

  it('given the vault cannot be read, when a link is followed, then it says the task cannot be looked for now', async () => {
    // Arrange
    const store = createTaskLinkStore({
      workItems: () => ({ locateTask: () => Promise.reject(new Error('locked')) }),
      sync: null,
    });

    // Act
    await store.getState().find('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d');

    // Assert
    expect(store.getState().found).toEqual({ state: 'unavailable' });
  });
});
