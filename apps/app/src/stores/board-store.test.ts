import { changeRecord } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBoardStore } from './board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-28 step 4: the new project's board opens, its columns first to last; it follows what a sync brought.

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
