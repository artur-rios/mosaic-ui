import { changeRecord, PROJECT_KIND, writeProjectRecord } from '@mosaic/core';
import { PROJECT_A_KEY_ID } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBoardStore } from './board-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-28 step 4: the new project's board opens, its columns first to last; it follows what a sync brought. UC-29: the
// open project is renamed or given another key, each refusal said by its field.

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
