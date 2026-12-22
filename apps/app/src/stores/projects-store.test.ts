import { PROJECT_A_KEY_ID } from '@mosaic/core/testing';
import { BOARD_COLUMN_KIND, PROJECT_KIND, WORK_ITEM_KIND, writeProjectRecord } from '@mosaic/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createProjectsStore } from './projects-store';
import { FakeProjectsSync, projectsDevice, type ProjectsDevice } from './testing/projects';

// UC-28: the projects list (step 1, FR-PJ-09), the key suggested from the name (step 2) and creating a project
// (step 3), each refusal saying why (AF-01 to AF-04); the list follows what a sync brought. UC-31: a project deleted
// here that another device changed meanwhile comes back whole, and the list says so, naming that device (FR-SY-27).

let device: ProjectsDevice;
let sync: FakeProjectsSync;

beforeEach(async () => {
  device = await projectsDevice();
  sync = new FakeProjectsSync();
});

afterEach(() => {
  device.close();
});

describe('the projects store', () => {
  it('given no vault to sync, when loaded, then it says projects are not available and lists none', async () => {
    // Arrange
    const store = createProjectsStore({ projects: null, sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: false, projects: null });
  });

  it('given a project created, when listed, then it shows with its kind, key and open work items', async () => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });

    // Act
    const created = await store.getState().create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Assert
    expect(created).toMatchObject({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    expect(store.getState().projects).toEqual([
      expect.objectContaining({ kind: 'Issue', name: 'Mosaic app', key: 'app', openWorkItems: 0 }),
    ]);
    expect(store.getState()).toMatchObject({ creating: false, createProblem: null });
  });

  it('given a name, when a key is suggested, then it is made from the name and numbered when taken', async () => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await store.getState().create({ kind: 'Normal', name: 'Home' });

    // Act
    const suggested = await store.getState().suggestKey('Home');

    // Assert
    expect(suggested).toBe('home-2');
  });

  it.each([
    ['an empty name (AF-01)', { name: ' ' }, 'name', 'A project needs a name.'],
    ['a taken name (AF-02)', { name: 'HOME', key: 'other' }, 'name', 'Another project already has this name'],
    ['a key with capitals (AF-03)', { name: 'Office', key: 'Office' }, 'key', 'only lowercase letters'],
    ['a taken key (AF-03)', { name: 'Office', key: 'home' }, 'key', 'Another project already has this key.'],
    ['a key too long (AF-03)', { name: 'Office', key: 'o'.repeat(21) }, 'key', 'at most 20 characters'],
    ["the Inbox's name (AF-02, UC-29)", { name: 'INBOX', key: 'mail' }, 'name', 'The name Inbox is left to the Inbox'],
    ["the Inbox's key (AF-03, UC-29)", { name: 'Mail', key: 'inbox' }, 'key', 'The key inbox is left to the Inbox'],
  ])('given %s, when created, then it is refused saying why, by its field', async (_case, input, field, message) => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await store.getState().create({ kind: 'Normal', name: 'Home' });

    // Act
    const created = await store.getState().create({ kind: 'Normal', ...input });

    // Assert
    expect(created).toBeNull();
    expect(store.getState().createProblem).toMatchObject({
      field,
      message: expect.stringContaining(message) as string,
    });
    expect(store.getState().projects).toHaveLength(1);
  });

  it('given an agent device, when it creates a project, then it is refused: only a full device can (AF-04)', async () => {
    // Arrange
    const agent = await projectsDevice({ agent: true });
    const store = createProjectsStore({ projects: () => agent.projects, sync });

    // Act
    const created = await store.getState().create({ kind: 'Normal', name: 'Home' });

    // Assert
    expect(created).toBeNull();
    expect(store.getState().createProblem).toEqual({
      field: null,
      message: 'An agent device cannot create projects. Use a full device.',
    });
    agent.close();
  });

  it('given a locked vault, when a project is created, then it asks to unlock first', async () => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await device.storage.delete('mosaic.vault-keys');

    // Act
    await store.getState().create({ kind: 'Normal', name: 'Home' });

    // Assert
    expect(store.getState().createProblem).toEqual({
      field: null,
      message: "The vault's keys are not on this device: unlock the vault to create a project.",
    });
  });

  it('given another device created a project, when a sync finishes, then the list shows it', async () => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await store.getState().load();
    await device.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    sync.synced(new Date('2026-12-07T10:00:00.000Z'));

    // Assert
    await expect.poll(() => store.getState().projects?.map((project) => project.name)).toEqual(['Home']);
  });

  it('given another device created a project of the same name meanwhile, when a sync finishes, then the younger one is numbered for good', async () => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await store.getState().create({ kind: 'Normal', name: 'Home' });
    await device.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        {
          kind: 'Issue',
          name: 'home',
          key: 'home',
          contentKeyId: PROJECT_A_KEY_ID,
          inbox: false,
          createdAt: Date.now() + 60_000,
        },
        Date.now(),
      ),
    });

    // Act
    sync.synced(new Date('2026-12-07T10:00:00.000Z'));

    // Assert
    await expect
      .poll(() => store.getState().projects?.map((project) => `${project.name}/${project.key}`))
      .toEqual(['Home/home', 'home 2/home-2']);
    await expect.poll(() => device.projects.settle()).toBe(0);
  });

  it('given the list shown, when forgotten (signed out), then nothing of it stays', async () => {
    // Arrange
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await store.getState().create({ kind: 'Normal', name: 'Home' });

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState()).toMatchObject({ projects: null, createProblem: null, loadProblem: null });
  });
});

describe('the projects store and a project that came back (UC-31, FR-SY-27)', () => {
  it('given a project deleted here, when another device changed its column meanwhile and a sync brings it back, then the list says so, naming that device', async () => {
    // Arrange
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const column = (await device.projects.board('home'))?.columns[0]?.id ?? 'none';
    await device.projects.delete('home');
    const store = createProjectsStore({ projects: () => device.projects, sync });
    await store.getState().load();

    // Act: the sync's merge brought the column back, and settling brings the whole project back with it.
    sync.heard({
      itemId: column,
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      by: 'Phone',
      trashed: false,
      cameBack: true,
    });
    sync.heard({
      itemId: home.id,
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      by: 'Phone',
      trashed: false,
      cameBack: true,
    });
    await device.projects.restoreFromTrash(home.id);
    sync.synced(new Date('2026-12-07T10:00:00Z'));

    // Assert
    await expect.poll(() => store.getState().cameBack).toEqual([{ name: 'Home', by: 'Phone' }]);
    expect(store.getState().projects?.map((project) => project.key)).toEqual(['home']);
  });

  it('given a notice said, when dismissed or forgotten, then it is gone', async () => {
    // Arrange
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createProjectsStore({ projects: () => device.projects, sync });
    sync.heard({
      itemId: home.id,
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      by: 'Phone',
      trashed: false,
      cameBack: true,
    });
    sync.synced(new Date('2026-12-07T10:00:00Z'));
    await expect.poll(() => store.getState().cameBack).toHaveLength(1);

    // Act
    store.getState().clearCameBack();

    // Assert
    expect(store.getState().cameBack).toEqual([]);
  });

  it("given a note's change heard, or a project record kept elsewhere, when a sync finishes, then the list says nothing", async () => {
    // Arrange
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    const store = createProjectsStore({ projects: () => device.projects, sync });

    // Act
    sync.heard({ itemId: home.id, kind: 'note', name: 'Home.md', by: 'Phone', trashed: false, cameBack: true });
    sync.heard({
      itemId: home.id,
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      by: 'Phone',
      trashed: false,
      cameBack: false,
    });
    sync.synced(new Date('2026-12-07T10:00:00Z'));
    await expect.poll(() => store.getState().projects).not.toBeNull();

    // Assert
    expect(store.getState().cameBack).toEqual([]);
  });
});

describe('the projects store and a task that came back alone (UC-33)', () => {
  it('given a task deleted alone that another device changed, when it comes back, then the list says no project came back', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint' });
    const store = createProjectsStore({ projects: () => device.projects, sync });

    // Act
    sync.heard({
      itemId: task.id,
      kind: WORK_ITEM_KIND,
      name: WORK_ITEM_KIND,
      by: 'Phone',
      trashed: false,
      cameBack: true,
      withProject: false,
    });
    sync.synced(new Date('2026-12-08T10:00:00Z'));
    await expect.poll(() => store.getState().projects).not.toBeNull();

    // Assert
    expect(store.getState().cameBack).toEqual([]);
  });
});

describe('the projects store counting tasks (UC-32)', () => {
  it('given tasks in the Inbox and a project, when listed, then each shows its open work items', async () => {
    // Arrange
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.workItems.createTask({ title: 'Call the bank' });
    await device.workItems.createTask({ project: 'home', title: 'Paint' });
    await device.workItems.createTask({ project: 'home', title: 'Call the plumber' });
    const store = createProjectsStore({ projects: () => device.projects, sync });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().projects?.map((project) => [project.key, project.openWorkItems])).toEqual([
      ['inbox', 1],
      ['home', 2],
    ]);
  });
});
