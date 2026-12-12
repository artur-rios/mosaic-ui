import {
  Notes,
  RecordStoreSyncItems,
  SyncEngine,
  type DeletionRefusal,
  type RecordStore,
  type SyncState,
  type TrashEntry,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTrashStore, type TrashStoreOptions, type TrashSyncSource } from './trash-store';
import { projectsDevice } from './testing/projects';

// UC-51: the Trash on screen, listed (step 1), and an entry restored (steps 2 and 3), a name taken since numbered
// (AF-01); the list follows what a sync brought. UC-31: a project deleted is one entry, restored with its board under a
// numbered name or key when they were taken since, and deleted permanently whole.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const encoder = new TextEncoder();

/** A sync whose finished syncs, and refused deletions, the test announces. */
class FakeSync implements TrashSyncSource {
  private readonly listeners = new Set<(state: SyncState) => void>();
  private readonly refusals = new Set<(refusal: DeletionRefusal) => void>();

  onDeletionRefused(listener: (refusal: DeletionRefusal) => void) {
    this.refusals.add(listener);
    return () => this.refusals.delete(listener);
  }

  refused(refusal: DeletionRefusal) {
    for (const listener of this.refusals) {
      listener(refusal);
    }
  }

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  synced(at: Date) {
    for (const listener of this.listeners) {
      listener({ status: 'synced', pending: 0, rejected: 0, lastSyncedAt: at, failure: null });
    }
  }
}

let store: RecordStore;
let close: () => void;
let vault: MemoryVaultStore;
let trash: MemoryVaultStore;
let items: RecordStoreSyncItems;
let engine: SyncEngine;
let notes: Notes;

beforeEach(async () => {
  ({ store, close } = await createMemoryRecordStore());
  vault = new MemoryVaultStore();
  trash = new MemoryVaultStore();
  items = new RecordStoreSyncItems(store, { vault, trash });
  engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve({ keys: new Map([[PERSONAL, new Uint8Array(32).fill(7)]]), personalKeyId: PERSONAL }),
    device: () => Promise.resolve(null),
  });
  notes = new Notes({
    vault: () => Promise.resolve(vault),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
});

afterEach(() => {
  close();
});

async function note(path: string, text = 'text\n'): Promise<string> {
  return (await engine.save({ kind: 'note', name: path, body: encoder.encode(text) })).itemId;
}

async function paths(): Promise<string[]> {
  return (await vault.list()).map((entry) => entry.path).sort();
}

describe('createTrashStore (UC-51)', () => {
  it('given a note and a folder deleted, when loaded, then lists both, the latest first (step 1)', async () => {
    // Arrange
    await note('Plan.md');
    await note('Work/Idea.md');
    await notes.trash('Plan.md');
    await new Promise((resolve) => setTimeout(resolve, 2));
    await notes.trash('Work');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });

    // Act
    await trashStore.getState().load();

    // Assert
    const { entries, loadProblem, available } = trashStore.getState();
    expect(available).toBe(true);
    expect(loadProblem).toBeNull();
    expect(entries?.map((entry) => [entry.kind, entry.path, entry.files])).toEqual([
      ['folder', 'Work', ['Work/Idea.md']],
      ['note', 'Plan.md', ['Plan.md']],
    ]);
  });

  it('given nothing deleted, when loaded, then the Trash is empty', async () => {
    // Arrange
    await note('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });

    // Act
    await trashStore.getState().load();

    // Assert
    expect(trashStore.getState().entries).toEqual([]);
  });

  it('given a note in the Trash, when restored, then it is back, the list without it, the notes told, and it says what came back (steps 2 and 3)', async () => {
    // Arrange
    const itemId = await note('Projects/Plan.md');
    await notes.trash('Projects/Plan.md');
    const onRestored = vi.fn();
    const trashStore = createTrashStore({ notes: () => notes, sync: null, onRestored });
    await trashStore.getState().load();

    // Act
    const restored = await trashStore.getState().restore(itemId);

    // Assert
    expect(restored).toBe(true);
    expect(await paths()).toEqual(['Projects/Plan.md']);
    expect(trashStore.getState()).toMatchObject({
      entries: [],
      restoring: null,
      restoreProblem: null,
      restored: { kind: 'note', from: 'Projects/Plan.md', path: 'Projects/Plan.md', files: 1, folders: 0, renamed: [] },
    });
    expect(onRestored).toHaveBeenCalledOnce();
  });

  it("given a note made at a deleted one's path since, when the deleted one is restored, then it says the numbered name it took (AF-01)", async () => {
    // Arrange
    const itemId = await note('Plan.md', 'old\n');
    await notes.trash('Plan.md');
    await note('Plan.md', 'new\n');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();

    // Act
    await trashStore.getState().restore(itemId);

    // Assert
    expect(trashStore.getState().restored).toEqual({
      kind: 'note',
      from: 'Plan.md',
      path: 'Plan 1.md',
      files: 1,
      folders: 0,
      renamed: [{ from: 'Plan.md', to: 'Plan 1.md' }],
    });
    expect(await paths()).toEqual(['Plan 1.md', 'Plan.md']);
  });

  it('given an entry restored meanwhile on another device, when restored here, then it says it is no longer in the Trash and lists the Trash again', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();
    await notes.restore(itemId);

    // Act
    const restored = await trashStore.getState().restore(itemId);

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState()).toMatchObject({ restoreProblem: { kind: 'not-found' }, restored: null, entries: [] });
  });

  it('given the notes failing, when loaded or restored, then each says the Trash cannot be read right now', async () => {
    // Arrange
    const broken = {
      trashEntries: () => Promise.reject(new Error('disk')),
      restore: () => Promise.reject(new Error('disk')),
    };
    const trashStore = createTrashStore({ notes: () => broken as unknown as Notes, sync: null });

    // Act
    await trashStore.getState().load();
    const restored = await trashStore.getState().restore('x');

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState()).toMatchObject({
      entries: null,
      loadProblem: { kind: 'unavailable' },
      restoreProblem: { kind: 'unavailable' },
    });
  });

  it('given no vault on this device, when loaded, then the Trash is not available', async () => {
    // Arrange
    const trashStore = createTrashStore({ notes: null, sync: null });

    // Act
    await trashStore.getState().load();
    const restored = await trashStore.getState().restore('x');

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState()).toMatchObject({ available: false, entries: null });
  });

  it("given the Trash shown, when a sync brings another device's deletion, then it is listed again with it", async () => {
    // Arrange
    const sync = new FakeSync();
    const trashStore = createTrashStore({ notes: () => notes, sync });
    await trashStore.getState().load();
    await note('Plan.md');
    await notes.trash('Plan.md');

    // Act
    sync.synced(new Date('2027-01-14T09:00:00.000Z'));
    await vi.waitFor(() => {
      expect(trashStore.getState().entries?.length).toBe(1);
    });

    // Assert
    expect(trashStore.getState().entries?.[0]?.path).toBe('Plan.md');
  });

  it('given what was shown, when forgotten, then nothing of the Trash stays', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();
    await trashStore.getState().restore(itemId);

    // Act
    trashStore.getState().forget();

    // Assert
    expect(trashStore.getState()).toMatchObject({
      entries: null,
      restored: null,
      restoreProblem: null,
      loadProblem: null,
    });
  });

  it('given an earlier reading of the Trash finishing after a later one, when both were loaded, then the later reading stays', async () => {
    // Arrange
    await note('Plan.md');
    await notes.trash('Plan.md');
    const before = await notes.trashEntries();
    const readings: ((entries: TrashEntry[]) => void)[] = [];
    const slow = {
      trashEntries: () => new Promise<TrashEntry[]>((resolve) => readings.push(resolve)),
    } as unknown as Notes;
    const trashStore = createTrashStore({ notes: () => slow, sync: null });

    // Act
    const earlier = trashStore.getState().load();
    const later = trashStore.getState().load();
    const [first, second] = readings;
    second?.([]);
    await later;
    first?.(before);
    await earlier;

    // Assert
    expect(readings).toHaveLength(2);
    expect(trashStore.getState().entries).toEqual([]);
  });

  it('given a reading of the Trash under way, when forgotten before it finishes, then nothing of it is shown', async () => {
    // Arrange
    await note('Plan.md');
    await notes.trash('Plan.md');
    const before = await notes.trashEntries();
    const readings: ((entries: TrashEntry[]) => void)[] = [];
    const slow = {
      trashEntries: () => new Promise<TrashEntry[]>((resolve) => readings.push(resolve)),
    } as unknown as Notes;
    const trashStore = createTrashStore({ notes: () => slow, sync: null });
    const reading = trashStore.getState().load();

    // Act
    trashStore.getState().forget();
    readings[0]?.(before);
    await reading;

    // Assert
    expect(readings).toHaveLength(1);
    expect(trashStore.getState().entries).toBeNull();
  });
});

describe('createTrashStore deleting permanently (UC-52)', () => {
  it('given a note in the Trash, when deleted permanently, then it is gone from the list and the Trash area, and it says so (step 2)', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();

    // Act
    const deleted = await trashStore.getState().deletePermanently(itemId);

    // Assert
    expect(deleted).toBe(true);
    expect(trashStore.getState()).toMatchObject({
      entries: [],
      deleting: null,
      deleteProblem: null,
      deleted: { kind: 'note', path: 'Plan.md', files: 1, folders: 0 },
    });
    expect(await trash.list()).toEqual([]);
  });

  it('given a folder deleted with its contents, when its entry is deleted permanently, then its whole group goes and it says what was in it', async () => {
    // Arrange
    await note('Work/Idea.md');
    await note('Work/Sub/Deep.md');
    await notes.trash('Work');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();
    const id = trashStore.getState().entries?.[0]?.id ?? '';

    // Act
    await trashStore.getState().deletePermanently(id);

    // Assert
    expect(trashStore.getState()).toMatchObject({ entries: [], deleted: { kind: 'folder', path: 'Work', files: 2 } });
    expect(await trash.list()).toEqual([]);
  });

  it('given several entries, when the Trash is emptied, then it is empty and it says how many went', async () => {
    // Arrange
    await note('Plan.md');
    await note('Work/Idea.md');
    await notes.trash('Plan.md');
    await notes.trash('Work');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();

    // Act
    const emptied = await trashStore.getState().emptyTrash();

    // Assert
    expect(emptied).toBe(true);
    expect(trashStore.getState()).toMatchObject({ entries: [], deleting: null, emptied: { entries: 2 } });
    expect(await trash.list()).toEqual([]);
  });

  it('given an entry restored meanwhile, when deleted permanently here, then it says it is no longer in the Trash', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const trashStore = createTrashStore({ notes: () => notes, sync: null });
    await trashStore.getState().load();
    await notes.restore(itemId);

    // Act
    const deleted = await trashStore.getState().deletePermanently(itemId);

    // Assert
    expect(deleted).toBe(false);
    expect(trashStore.getState()).toMatchObject({ deleteProblem: { kind: 'not-found' }, deleted: null });
    expect(await paths()).toEqual(['Plan.md']);
  });

  it('given the notes failing, when deleting or emptying, then each says the Trash cannot be used right now', async () => {
    // Arrange
    const broken = {
      trashEntries: () => Promise.reject(new Error('disk')),
      deletePermanently: () => Promise.reject(new Error('disk')),
      emptyTrash: () => Promise.reject(new Error('disk')),
    };
    const trashStore = createTrashStore({ notes: () => broken as unknown as Notes, sync: null });

    // Act
    const deleted = await trashStore.getState().deletePermanently('x');
    const emptied = await trashStore.getState().emptyTrash();

    // Assert
    expect([deleted, emptied]).toEqual([false, false]);
    expect(trashStore.getState().deleteProblem).toEqual({ kind: 'unavailable' });
  });

  it("given a deletion another device's restoring won over, when sync says so, then the Trash says it is back and the notes are told", () => {
    // Arrange
    const sync = new FakeSync();
    const onRestored = vi.fn();
    const trashStore = createTrashStore({ notes: () => notes, sync, onRestored });

    // Act
    sync.refused({ itemId: 'n1', kind: 'note', name: 'Plan.md' });
    sync.refused({ itemId: 'p1', kind: 'pin', name: 'pin' });

    // Assert
    expect(trashStore.getState().restoredElsewhere).toEqual(['Plan.md']);
    expect(onRestored).toHaveBeenCalledOnce();
  });

  it('given what deleting said, when forgotten, then nothing of it stays', async () => {
    // Arrange
    const itemId = await note('Plan.md');
    await notes.trash('Plan.md');
    const sync = new FakeSync();
    const trashStore = createTrashStore({ notes: () => notes, sync });
    await trashStore.getState().deletePermanently(itemId);
    sync.refused({ itemId: 'n1', kind: 'note', name: 'Other.md' });

    // Act
    trashStore.getState().forget();

    // Assert
    expect(trashStore.getState()).toMatchObject({
      deleted: null,
      emptied: null,
      deleteProblem: null,
      deleting: null,
      restoredElsewhere: [],
    });
  });
});

describe('createTrashStore and projects (UC-31)', () => {
  it('given a note and a project deleted, when loaded, then both are listed, the project with its key', async () => {
    // Arrange
    const device = await projectsDevice();
    await device.notes.create({ name: 'Plan', folder: '' });
    await device.notes.trash('Plan.md');
    await new Promise((resolve) => setTimeout(resolve, 2));
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.projects.delete('app');
    const trashStore = createTrashStore({ notes: () => device.notes, projects: () => device.projects, sync: null });

    // Act
    await trashStore.getState().load();

    // Assert
    expect(trashStore.getState().entries?.map((entry) => [entry.kind, entry.path, entry.project?.key])).toEqual([
      ['project', 'Mosaic app', 'app'],
      ['note', 'Plan.md', undefined],
    ]);
    device.close();
  });

  it('given a project deleted whose name was taken since, when restored, then it says the numbered name and key, and the projects are told', async () => {
    // Arrange
    const device = await projectsDevice();
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.delete('home');
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const onProjectsChanged = vi.fn();
    const trashStore = createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      sync: null,
      onProjectsChanged,
    });

    // Act
    const restored = await trashStore.getState().restore(home.id);

    // Assert
    expect(restored).toBe(true);
    expect(trashStore.getState().restored).toEqual({
      kind: 'project',
      from: 'Home',
      path: 'Home 2',
      files: 0,
      folders: 0,
      renamed: [],
      project: { kind: 'Normal', key: 'home-2', fromKey: 'home' },
    });
    expect(onProjectsChanged).toHaveBeenCalledOnce();
    expect(trashStore.getState().entries).toEqual([]);
    device.close();
  });

  it('given a project deleted, when its entry is deleted permanently, then it is gone and it says it was a project', async () => {
    // Arrange
    const device = await projectsDevice();
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.delete('home');
    const trashStore = createTrashStore({ notes: () => device.notes, projects: () => device.projects, sync: null });

    // Act
    const deleted = await trashStore.getState().deletePermanently(home.id);

    // Assert
    expect(deleted).toBe(true);
    expect(trashStore.getState().deleted).toEqual({ kind: 'project', path: 'Home', files: 0, folders: 0 });
    expect(await device.projects.trashEntries()).toEqual([]);
    device.close();
  });

  it("given a project's permanent deletion another device's restoring won over, when sync says so, then the Trash says the project is back by its name", async () => {
    // Arrange
    const device = await projectsDevice();
    const home = await device.projects.create({ kind: 'Normal', name: 'Home' });
    await device.projects.delete('home');
    const sync = new FakeSync();
    const onProjectsChanged = vi.fn();
    const trashStore = createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      sync,
      onProjectsChanged,
    });
    await trashStore.getState().deletePermanently(home.id);

    // Act
    sync.refused({ itemId: home.id, kind: 'project', name: 'project' });
    sync.refused({ itemId: 'column-1', kind: 'board-column', name: 'board-column' });

    // Assert
    expect(trashStore.getState().restoredElsewhere).toEqual(['Home']);
    expect(onProjectsChanged).toHaveBeenCalledOnce();
    device.close();
  });
});

describe('createTrashStore and tasks (UC-33)', () => {
  async function withTask() {
    const device = await projectsDevice();
    await device.makeInbox();
    await device.projects.create({ kind: 'Normal', name: 'Home' });
    const task = await device.workItems.createTask({ project: 'home', title: 'Paint the hall' });
    await device.workItems.deleteTask(task.id);
    return { device, task };
  }

  function trashOf(device: Awaited<ReturnType<typeof projectsDevice>>, options: Partial<TrashStoreOptions> = {}) {
    return createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      workItems: () => device.workItems,
      sync: null,
      ...options,
    });
  }

  it('given a task deleted, when loaded, then it is an entry of its own, under its title, with its project', async () => {
    // Arrange
    const { device, task } = await withTask();
    const trashStore = trashOf(device);

    // Act
    await trashStore.getState().load();

    // Assert
    expect(trashStore.getState().entries).toMatchObject([
      { id: task.id, kind: 'work-item', path: 'Paint the hall', task: { project: { key: 'home' }, inbox: false } },
    ]);
    device.close();
  });

  it('given a task deleted, when restored, then it says where it went, and the tasks are told', async () => {
    // Arrange
    const { device, task } = await withTask();
    const onTasksChanged = vi.fn();
    const onRestored = vi.fn();
    const trashStore = trashOf(device, { onTasksChanged, onRestored });

    // Act
    const restored = await trashStore.getState().restore(task.id);

    // Assert
    expect(restored).toBe(true);
    expect(trashStore.getState().restored).toEqual({
      kind: 'work-item',
      from: 'Paint the hall',
      path: 'Paint the hall',
      files: 0,
      folders: 0,
      renamed: [],
      task: {
        project: expect.objectContaining({ key: 'home', name: 'Home' }) as unknown,
        column: 'To do',
        inbox: false,
        issue: false,
        projectRestored: false,
        moved: false,
      },
    });
    expect(onTasksChanged).toHaveBeenCalledOnce();
    expect(onRestored).not.toHaveBeenCalled();
    expect((await device.workItems.tasks()).map((each) => each.id)).toEqual([task.id]);
    device.close();
  });

  it('given a task deleted, when deleted permanently, then it is gone, and it says it was a task', async () => {
    // Arrange
    const { device, task } = await withTask();
    const trashStore = trashOf(device);

    // Act
    const deleted = await trashStore.getState().deletePermanently(task.id);

    // Assert
    expect(deleted).toBe(true);
    expect(trashStore.getState().deleted).toEqual({ kind: 'work-item', path: 'Paint the hall', files: 0, folders: 0 });
    expect(await device.workItems.trashEntries()).toEqual([]);
    device.close();
  });

  it("given a task's permanent deletion another device's restoring won over, when sync says so, then the Trash says it is back by its title", async () => {
    // Arrange
    const { device, task } = await withTask();
    const sync = new FakeSync();
    const onTasksChanged = vi.fn();
    const trashStore = trashOf(device, { sync, onTasksChanged });
    await trashStore.getState().deletePermanently(task.id);

    // Act
    sync.refused({ itemId: task.id, kind: 'work-item', name: 'work-item' });

    // Assert
    expect(trashStore.getState().restoredElsewhere).toEqual(['Paint the hall']);
    expect(onTasksChanged).toHaveBeenCalledOnce();
    device.close();
  });
});

describe('createTrashStore and issues (UC-62 with UC-51 AF-04, AF-05)', () => {
  /**
   * A device with the issue projects Mosaic app and Mosaic web, and the issue Fix the login of Mosaic app deleted, then
   * Mosaic app deleted too; `gone`, deleted permanently.
   */
  async function withIssue(gone: boolean) {
    const device = await projectsDevice();
    await device.makeInbox();
    const app = await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const web = await device.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    const issue = await device.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await device.workItems.deleteTask(issue.id);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await device.projects.delete('app');
    if (gone) {
      await device.projects.deleteFromTrash(app.id);
    }
    return { device, app, web, issue };
  }

  function trashOf(device: Awaited<ReturnType<typeof projectsDevice>>, options: Partial<TrashStoreOptions> = {}) {
    return createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      workItems: () => device.workItems,
      sync: null,
      ...options,
    });
  }

  it('given an issue whose project is in the Trash, when restored, then the project comes back with it, and the projects and tasks are told (AF-04)', async () => {
    // Arrange
    const { device, app, issue } = await withIssue(false);
    const onTasksChanged = vi.fn();
    const onProjectsChanged = vi.fn();
    const trashStore = trashOf(device, { onTasksChanged, onProjectsChanged });
    await trashStore.getState().load();

    // Act
    const restored = await trashStore.getState().restore(issue.id);

    // Assert
    expect(restored).toBe(true);
    expect(trashStore.getState().restored?.task).toMatchObject({
      project: { id: app.id, key: 'app' },
      issue: true,
      projectRestored: true,
      moved: false,
    });
    expect(onTasksChanged).toHaveBeenCalledOnce();
    expect(onProjectsChanged).toHaveBeenCalledOnce();
    expect(await device.projects.get('app')).not.toBeNull();
    expect(trashStore.getState().entries).toEqual([]);
    device.close();
  });

  it('given an issue whose project is gone for good, when restored, then it asks for an issue project, and restores it into the one picked (AF-05)', async () => {
    // Arrange
    const { device, web, issue } = await withIssue(true);
    const trashStore = trashOf(device);
    await trashStore.getState().load();

    // Act
    const asked = await trashStore.getState().restore(issue.id);
    const picking = trashStore.getState().picking;
    const restored = await trashStore.getState().restore(issue.id, 'web');

    // Assert
    expect(asked).toBe(false);
    expect(picking).toEqual({
      id: issue.id,
      path: 'Fix the login',
      choices: [{ id: web.id, key: 'web', name: 'Mosaic web' }],
    });
    expect(restored).toBe(true);
    expect(trashStore.getState().picking).toBeNull();
    expect(trashStore.getState().restored?.task).toMatchObject({ project: { key: 'web' }, moved: true });
    expect(await device.workItems.task(issue.id)).toMatchObject({ projectId: web.id, number: null });
    device.close();
  });

  it('given an issue whose project is gone for good being picked for, when cancelled, then nothing is restored', async () => {
    // Arrange
    const { device, issue } = await withIssue(true);
    const trashStore = trashOf(device);
    await trashStore.getState().load();
    await trashStore.getState().restore(issue.id);

    // Act
    trashStore.getState().cancelPicking();

    // Assert
    expect(trashStore.getState().picking).toBeNull();
    expect((await device.workItems.trashEntries()).map((entry) => entry.id)).toEqual([issue.id]);
    device.close();
  });

  it('given an issue whose project is gone for good and no issue project left, when restored, then it says so and restores nothing (AF-05)', async () => {
    // Arrange
    const { device, web, issue } = await withIssue(true);
    await device.projects.delete('web');
    await device.projects.deleteFromTrash(web.id);
    const trashStore = trashOf(device);
    await trashStore.getState().load();

    // Act
    const restored = await trashStore.getState().restore(issue.id);

    // Assert
    expect(restored).toBe(false);
    expect(trashStore.getState().picking).toBeNull();
    expect(trashStore.getState().restoreProblem).toEqual({ kind: 'no-issue-project' });
    expect((await device.workItems.trashEntries()).map((entry) => entry.id)).toEqual([issue.id]);
    device.close();
  });
});

describe('createTrashStore and events (UC-41)', () => {
  async function withEvent() {
    const device = await projectsDevice();
    const event = await device.events.create({
      title: 'Standup',
      start: '2030-01-07T09:00',
      end: '2030-01-07T09:15',
      reminders: [10],
      repeat: { frequency: 'weekly', interval: 1, weekdays: ['mon'], ends: { kind: 'never' } },
    });
    await device.events.delete(event.id);
    return { device, event };
  }

  function trashOf(device: Awaited<ReturnType<typeof projectsDevice>>, options: Partial<TrashStoreOptions> = {}) {
    return createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      workItems: () => device.workItems,
      events: () => device.events,
      sync: null,
      ...options,
    });
  }

  it('given an event deleted, when loaded, then it is an entry of its own, under its title, with its first day and time', async () => {
    // Arrange
    const { device, event } = await withEvent();
    const trashStore = trashOf(device);

    // Act
    await trashStore.getState().load();

    // Assert
    expect(trashStore.getState().entries).toMatchObject([
      { id: event.id, kind: 'event', path: 'Standup', event: { date: '2030-01-07', time: '09:00', repeats: true } },
    ]);
    device.close();
  });

  it('given an event deleted, when restored, then it says so, and the events are told, so the calendar and the reminders take it back', async () => {
    // Arrange
    const { device, event } = await withEvent();
    const onEventsChanged = vi.fn();
    const onRestored = vi.fn();
    const trashStore = trashOf(device, { onEventsChanged, onRestored });

    // Act
    const restored = await trashStore.getState().restore(event.id);

    // Assert
    expect(restored).toBe(true);
    expect(trashStore.getState().restored).toMatchObject({
      kind: 'event',
      from: 'Standup',
      event: { date: '2030-01-07', time: '09:00', repeats: true },
    });
    expect(onEventsChanged).toHaveBeenCalledOnce();
    expect(onRestored).not.toHaveBeenCalled();
    expect((await device.events.events()).map((each) => each.id)).toEqual([event.id]);
    device.close();
  });

  it('given an event deleted, when deleted permanently, then it is gone, and it says it was an event', async () => {
    // Arrange
    const { device, event } = await withEvent();
    const trashStore = trashOf(device);

    // Act
    const deleted = await trashStore.getState().deletePermanently(event.id);

    // Assert
    expect(deleted).toBe(true);
    expect(trashStore.getState().deleted).toEqual({ kind: 'event', path: 'Standup', files: 0, folders: 0 });
    expect(await device.events.trashEntries()).toEqual([]);
    device.close();
  });

  it("given an event's permanent deletion another device's restoring won over, when sync says so, then the Trash says it is back by its title, and the events are told", async () => {
    // Arrange
    const { device, event } = await withEvent();
    const sync = new FakeSync();
    const onEventsChanged = vi.fn();
    const trashStore = trashOf(device, { sync, onEventsChanged });
    await trashStore.getState().deletePermanently(event.id);

    // Act
    sync.refused({ itemId: event.id, kind: 'event', name: 'event' });

    // Assert
    expect(trashStore.getState().restoredElsewhere).toEqual(['Standup']);
    expect(onEventsChanged).toHaveBeenCalledOnce();
    device.close();
  });
});

describe('createTrashStore and milestones (UC-65 AF-02, with UC-51 AF-04, AF-05)', () => {
  it('given a milestone deleted, when loaded and restored, then it is listed as a milestone and comes back, the milestones told', async () => {
    // Arrange
    const device = await projectsDevice();
    await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.milestones.delete(beta.id);
    const onMilestonesChanged = vi.fn();
    const trashStore = createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      workItems: () => device.workItems,
      milestones: () => device.milestones,
      sync: null,
      onMilestonesChanged,
    });
    await trashStore.getState().load();
    const listed = trashStore
      .getState()
      .entries?.map((entry) => [entry.kind, entry.path, entry.milestone?.project?.key]);

    // Act
    const restored = await trashStore.getState().restore(beta.id);

    // Assert
    expect(listed).toEqual([['milestone', 'Beta', 'app']]);
    expect(restored).toBe(true);
    expect(trashStore.getState().restored).toMatchObject({
      kind: 'milestone',
      path: 'Beta',
      milestone: { project: { key: 'app' }, projectRestored: false, moved: false },
    });
    expect(onMilestonesChanged).toHaveBeenCalledOnce();
    expect((await device.milestones.list('app')).map((each) => each.title)).toEqual(['Beta']);
    device.close();
  });

  it('given a milestone whose issue project is gone for good, when restored, then the issue projects are offered, and it goes into the one picked', async () => {
    // Arrange
    const device = await projectsDevice();
    const app = await device.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await device.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    const beta = await device.milestones.create('app', { title: 'Beta' });
    await device.milestones.delete(beta.id);
    await device.projects.delete('app', { workItems: 'trash' });
    await device.projects.deleteFromTrash(app.id);
    const trashStore = createTrashStore({
      notes: () => device.notes,
      projects: () => device.projects,
      workItems: () => device.workItems,
      milestones: () => device.milestones,
      sync: null,
    });
    await trashStore.getState().load();

    // Act
    const asked = await trashStore.getState().restore(beta.id);
    const picking = trashStore.getState().picking;
    const restored = await trashStore.getState().restore(beta.id, 'web');

    // Assert
    expect(asked).toBe(false);
    expect(picking).toEqual({
      id: beta.id,
      path: 'Beta',
      choices: [{ id: expect.any(String) as string, key: 'web', name: 'Mosaic web' }],
      milestone: true,
    });
    expect(restored).toBe(true);
    expect(trashStore.getState().restored?.milestone).toMatchObject({ project: { key: 'web' }, moved: true });
    expect((await device.milestones.list('web')).map((each) => each.title)).toEqual(['Beta']);
    device.close();
  });
});
