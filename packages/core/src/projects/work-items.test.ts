import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnavailableError } from '../remotes/errors';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { Notes } from '../notes/notes';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { SyncEngine, type RemoteChange } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { ProjectWorkItemsChoiceRequiredError } from './project-deletion';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  DELETION_MARK,
  PROJECT_KIND,
  readDeletionMark,
  WORK_ITEM_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import {
  LinkedNoteNotFoundError,
  TaskDueDateRequiredError,
  TaskInboxNotFoundError,
  TaskProjectNotNormalError,
  TaskTitleRequiredError,
} from './task-fields';
import { readWorkItemRecord, subtaskFields } from './work-item-records';
import { WorkItems, type Task } from './work-items';

// UC-32, creating a task (FR-TK-01 to FR-TK-07), over real records, keys and sync: where a task is saved, how it syncs
// and merges, the seams of the boards' columns (UC-30) and of deleting a project (UC-31), and agent devices (§7).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  name: string;
  folder: MemoryVaultStore;
  inbox: VaultInbox;
  projects: Projects;
  workItems: WorkItems;
  notes: Notes;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  heard: RemoteChange[];
}

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  { name = 'Device', agentKeys }: { name?: string; agentKeys?: Map<string, Uint8Array> } = {},
): Promise<Device> {
  const storage = new MemorySecureStorage();
  if (agentKeys === undefined) {
    await new VaultKeyStore(storage).save(vault.keys);
  } else {
    await new AgentKeyStore(storage).save({ contentKeys: agentKeys });
  }
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name,
    platform: 'Linux',
    client: 'App',
    kind: agentKeys === undefined ? 'Full' : 'Agent',
    projects: agentKeys === undefined ? null : [...agentKeys.keys()],
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: deviceKeys.encryptionPublicKey,
    signingPublicKey: deviceKeys.signingPublicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const folder = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault: folder, trash: new MemoryVaultStore(clock), clock });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve({ id, signingPrivateKey: deviceKeys.signingPrivateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const heard: RemoteChange[] = [];
  engine.onRemoteChange((change) => heard.push(change));
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
  });
  const notes = new Notes({
    vault: () => Promise.resolve(folder),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
  return {
    name,
    folder,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects,
    workItems,
    notes,
    engine,
    items,
    heard,
  };
}

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-08T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  const home = await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  return { vault, clock, laptop, home };
}

/** The titles of the tasks in each column of the project's board, first column first. */
async function boardOf(on: Device, key: string): Promise<Record<string, string[]>> {
  const board = await on.workItems.taskBoard(key);
  return Object.fromEntries((board?.columns ?? []).map((column) => [column.name, column.tasks.map((t) => t.title)]));
}

async function columnId(on: Device, key: string, name: string): Promise<string> {
  const column = (await on.projects.board(key))?.columns.find((each) => each.name === name);
  if (column === undefined) {
    throw new Error(`no column ${name}`);
  }
  return column.id;
}

async function only(on: Device, key?: string): Promise<Task> {
  const tasks = await on.workItems.tasks(key);
  const [task] = tasks;
  if (task === undefined || tasks.length !== 1) {
    throw new Error(`expected one task, got ${String(tasks.length)}`);
  }
  return task;
}

describe('WorkItems.createTask (UC-32 main flow)', () => {
  it('given every detail, when a task is created in a normal project, then it is saved at the end of its first column', async () => {
    // Arrange
    const { laptop, home } = await setUp();
    const note = await laptop.notes.create({ name: 'Paint colours', folder: 'House' });

    // Act
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: ' Paint the hall ',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: ['Home', 'paint', 'home'],
      estimate: 4,
      links: ['House/Paint colours'],
      subtasks: ['Buy paint', 'Tape the edges'],
    });

    // Assert
    expect(task).toMatchObject({
      projectId: home.id,
      columnId: await columnId(laptop, 'home', 'To do'),
      position: 0,
      title: 'Paint the hall',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: ['Home', 'paint'],
      estimate: 4,
      done: false,
      links: [{ noteId: note.itemId, path: 'House/Paint colours.md' }],
    });
    expect(task.subtasks.map(({ text, done }) => ({ text, done }))).toEqual([
      { text: 'Buy paint', done: false },
      { text: 'Tape the edges', done: false },
    ]);
    const item = await laptop.items.get(task.id);
    expect(item).toMatchObject({ kind: WORK_ITEM_KIND, name: WORK_ITEM_KIND, contentKeyId: home.contentKeyId });
    expect(new TextDecoder().decode(item?.body)).not.toContain(note.path);
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Paint the hall'], Doing: [], Done: [] });
  });

  it('given tasks in the first column, when another is created, then it goes after the last one there', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'First' });
    await laptop.workItems.createTask({ project: 'home', title: 'Second' });

    // Act
    const third = await laptop.workItems.createTask({ project: 'home', title: 'Third' });

    // Assert
    expect(third.position).toBe(2);
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['First', 'Second', 'Third'], Doing: [], Done: [] });
  });

  it('given the columns reordered, when a task is created, then it goes to the column first now', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.moveColumn('home', await columnId(laptop, 'home', 'Doing'), 0);

    // Act
    await laptop.workItems.createTask({ project: 'home', title: 'Call the plumber' });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ Doing: ['Call the plumber'], 'To do': [], Done: [] });
  });

  it('given no project picked, when a task is created, then it goes to the Inbox first column', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const task = await laptop.workItems.createTask({ title: 'Call the bank' });

    // Assert
    const inbox = (await laptop.projects.list()).find((project) => project.inbox);
    expect(task.projectId).toBe(inbox?.id);
    expect((await laptop.items.get(task.id))?.contentKeyId).toBe(inbox?.contentKeyId);
    expect(await boardOf(laptop, 'inbox')).toEqual({ 'To do': ['Call the bank'], Doing: [], Done: [] });
  });

  it('given an issue project picked, when a task is created, then it is refused: it holds issues', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    const creating = laptop.workItems.createTask({ project: 'app', title: 'Fix the login' });

    // Assert
    await expect(creating).rejects.toBeInstanceOf(TaskProjectNotNormalError);
    expect(await laptop.items.ofKind(WORK_ITEM_KIND)).toEqual([]);
  });

  it('given a project no project has the key of, when a task is created, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act & Assert
    await expect(laptop.workItems.createTask({ project: 'work', title: 'Call' })).rejects.toBeInstanceOf(
      ProjectNotFoundError,
    );
  });

  it.each([
    ['an empty title (AF-01)', { title: ' ' }, TaskTitleRequiredError],
    ['a time without a date (AF-02)', { title: 'Call', dueTime: '09:00' }, TaskDueDateRequiredError],
  ])('given %s, when a task is created, then nothing is saved', async (_case, input, refused) => {
    // Arrange
    const { laptop } = await setUp();

    // Act & Assert
    await expect(laptop.workItems.createTask({ project: 'home', ...input })).rejects.toBeInstanceOf(refused);
    expect(await laptop.items.ofKind(WORK_ITEM_KIND)).toEqual([]);
  });

  it('given a link to a note that does not exist, when a task is created, then it is refused naming it (AF-04)', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const creating = laptop.workItems.createTask({ project: 'home', title: 'Call', links: ['House/Plumbers'] });

    // Assert
    await expect(creating).rejects.toEqual(new LinkedNoteNotFoundError('House/Plumbers'));
    await expect(creating).rejects.toMatchObject({ path: 'House/Plumbers', field: 'links' });
    expect(await laptop.items.ofKind(WORK_ITEM_KIND)).toEqual([]);
  });

  it('given the missing note created (UC-18), when the task is created again, then it links to it (AF-04)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'Call', links: ['Plumbers'] }).catch(() => null);
    const note = await laptop.notes.create({ name: 'Plumbers', folder: '' });

    // Act
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call', links: ['Plumbers'] });

    // Assert
    expect(task.links).toEqual([{ noteId: note.itemId, path: 'Plumbers.md' }]);
  });

  it('given a linked note renamed and moved, when the task is read, then its link follows the note', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.notes.create({ name: 'Plumbers', folder: '' });
    await laptop.workItems.createTask({ project: 'home', title: 'Call', links: ['Plumbers.md'] });

    // Act
    await laptop.notes.rename('Plumbers.md', 'Trades');
    await laptop.notes.move('Trades.md', 'House');

    // Assert
    expect((await only(laptop, 'home')).links.map((link) => link.path)).toEqual(['House/Trades.md']);
  });

  it('given a linked note deleted to the Trash, when the task is read, then its link shows the note missing', async () => {
    // Arrange
    const { laptop } = await setUp();
    const note = await laptop.notes.create({ name: 'Plumbers', folder: '' });
    await laptop.workItems.createTask({ project: 'home', title: 'Call', links: ['Plumbers'] });

    // Act
    await laptop.notes.trash('Plumbers.md');

    // Assert
    expect((await only(laptop, 'home')).links).toEqual([{ noteId: note.itemId, path: null }]);
  });
});

describe('WorkItems.tasks and the Inbox (UC-32)', () => {
  it('given tasks in several projects, when every task is listed, then they come by project, the Inbox first, then by column', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
    const done = await columnId(laptop, 'home', 'Done');
    const paint = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    await laptop.workItems.board.move(paint.projectId, [paint.id], done, { lastColumnId: done });
    await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.createTask({ project: 'garden', title: 'Mow' });
    await laptop.workItems.createTask({ title: 'Bank' });

    // Act
    const titles = (await laptop.workItems.tasks()).map((task) => task.title);

    // Assert
    expect(titles).toEqual(['Bank', 'Mow', 'Call', 'Paint']);
  });

  it('given no project with the key, when its tasks are listed, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act & Assert
    await expect(laptop.workItems.tasks('work')).rejects.toBeInstanceOf(ProjectNotFoundError);
    expect(await laptop.workItems.taskBoard('work')).toBeNull();
  });

  it('given a full device whose vault has no Inbox yet, when a task is created without a project, then it says so', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-08T10:00:00.000Z'));
    const laptop = await device(vault, clock);

    // Act & Assert
    await expect(laptop.workItems.createTask({ title: 'Call' })).rejects.toBeInstanceOf(TaskInboxNotFoundError);
  });

  it('given a note another app wrote, when a task links to it, then the note becomes an item the link names', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.folder.write('Plumbers.md', new TextEncoder().encode('# Plumbers'));

    // Act
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call', links: ['/Plumbers'] });

    // Assert
    const noteId = await laptop.items.itemAt('Plumbers.md');
    expect(noteId).not.toBeNull();
    expect(task.links).toEqual([{ noteId, path: 'Plumbers.md' }]);
  });

  it('given an Inbox task deleted on its own, when the projects settle and sync, then it stays in the Trash (UC-50)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const kept = await laptop.workItems.createTask({ title: 'Call' });
    const deleted = await laptop.workItems.createTask({ title: 'Bank' });
    await laptop.workItems.deleteTask(deleted.id);

    // Act
    const settled = await laptop.projects.settle();
    await laptop.engine.sync();

    // Assert
    expect(settled).toBe(0);
    expect((await laptop.workItems.tasks('inbox')).map((task) => task.id)).toEqual([kept.id]);
    expect((await laptop.workItems.trashEntries()).map((entry) => entry.id)).toEqual([deleted.id]);
  });

  it('given the last column changed by a reorder, when told, then the tasks keep their state until UC-34', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'Call' });

    // Act
    await laptop.projects.moveColumn('home', await columnId(laptop, 'home', 'Done'), 0);

    // Assert
    expect((await only(laptop, 'home')).done).toBe(false);
  });
});

describe('a task on other devices (UC-32 postcondition, FR-SY-06)', () => {
  it('given a task created on one device, when both sync, then the other shows it with every detail', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await laptop.workItems.createTask({
      project: 'home',
      title: 'Paint the hall',
      dueDate: '2026-12-12',
      tags: ['paint'],
      estimate: 2,
      subtasks: ['Buy paint'],
    });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(await boardOf(phone, 'home')).toEqual({ 'To do': ['Paint the hall'], Doing: [], Done: [] });
    expect(await only(phone, 'home')).toMatchObject({ dueDate: '2026-12-12', tags: ['paint'], estimate: 2 });
    expect((await phone.projects.get('home'))?.openWorkItems).toBe(1);
  });

  it('given one checklist line ticked on one device and another added on the other, when both sync, then both changes stay', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', subtasks: ['Buy paint'] });
    await laptop.engine.sync();
    await phone.engine.sync();
    const line = task.subtasks[0]?.id ?? '';
    const edit = async (on: Device, changes: Record<string, unknown>) => {
      const item = await on.items.get(task.id);
      if (item === null) {
        throw new Error('no task');
      }
      await on.engine.save({ ...item, body: changeRecord(item.body, changes, clock.now().getTime()) });
    };
    await edit(laptop, { [subtaskFields(line).done]: true });
    clock.advance(1_000);
    await edit(phone, { 'subtask:s-2:text': 'Sand', 'subtask:s-2:done': false, 'subtask:s-2:position': 1 });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect((await only(on, 'home')).subtasks.map(({ text, done }) => `${text}:${String(done)}`)).toEqual([
        'Buy paint:true',
        'Sand:false',
      ]);
    }
  });
});

describe('tasks on a board whose columns change (UC-30 with UC-32)', () => {
  it('given a column holding tasks removed, when its tasks move, then they go after the target column keeping their order', async () => {
    // Arrange
    const { laptop } = await setUp();
    const doing = await columnId(laptop, 'home', 'Doing');
    await laptop.workItems.createTask({ project: 'home', title: 'Already there' });
    for (const title of ['A', 'B']) {
      const task = await laptop.workItems.createTask({ project: 'home', title });
      await laptop.workItems.board.move(task.projectId, [task.id], doing, {
        lastColumnId: await columnId(laptop, 'home', 'Done'),
      });
    }

    // Act
    await laptop.projects.removeColumn('home', doing, { moveTo: await columnId(laptop, 'home', 'To do') });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Already there', 'A', 'B'], Done: [] });
  });

  it('given tasks moved into the last column, when read, then they are done, and leaving it reopens them (FR-TK-11, FR-TK-12)', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    const done = await columnId(laptop, 'home', 'Done');
    const todo = await columnId(laptop, 'home', 'To do');

    // Act
    await laptop.workItems.board.move(task.projectId, [task.id], done, { lastColumnId: done });
    const finished = await only(laptop, 'home');
    await laptop.workItems.board.move(task.projectId, [task.id], todo, { lastColumnId: done });
    const reopened = await only(laptop, 'home');

    // Assert
    expect(finished).toMatchObject({ done: true, completedAt: clock.now().getTime() });
    expect(reopened).toMatchObject({ done: false, completedAt: null });
    expect((await laptop.projects.get('home'))?.openWorkItems).toBe(1);
  });

  it('given a task another device moved into a column removed meanwhile, when settled, then it moves where the column went', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.engine.sync();
    await phone.engine.sync();
    const doing = await columnId(laptop, 'home', 'Doing');
    const done = await columnId(laptop, 'home', 'Done');
    await phone.workItems.board.move(task.projectId, [task.id], doing, { lastColumnId: done });
    await laptop.projects.removeColumn('home', doing, { moveTo: done });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.settle();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'home')).toEqual({ 'To do': [], Done: ['Call'] });
      const item = await on.items.get(task.id);
      expect(readWorkItemRecord(item?.body ?? new Uint8Array())?.column).toBe(done);
    }
  });
});

describe('deleting a project holding tasks (UC-31 with UC-32)', () => {
  it('given a project holding tasks, when deleted without a choice, then it asks where its tasks go (step 2)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act
    const deleting = laptop.projects.delete('home');

    // Assert
    await expect(deleting).rejects.toBeInstanceOf(ProjectWorkItemsChoiceRequiredError);
    await expect(deleting).rejects.toThrow(
      'The project holds 2 tasks: move them to the Inbox, or delete them with it.',
    );
    expect((await laptop.projects.deletion('home')).held).toEqual({ workItems: 2, milestones: 0 });
  });

  it("given its tasks moved to the Inbox, when deleted, then the open ones are after the Inbox's in its first column and the done ones in its last, still done, under its key", async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await laptop.workItems.createTask({ title: 'Inbox task' });
    const first = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    const second = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    await laptop.workItems.board.move(first.projectId, [first.id], await columnId(laptop, 'home', 'Done'), {
      lastColumnId: await columnId(laptop, 'home', 'Done'),
    });
    const completedAt = (await laptop.workItems.task(first.id))?.completedAt;

    // Act
    await laptop.projects.delete('home', { workItems: 'move' });
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    const inbox = (await laptop.projects.list()).find((project) => project.inbox);
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'inbox')).toEqual({ 'To do': ['Inbox task', 'Paint'], Doing: [], Done: ['Call'] });
      for (const id of [first.id, second.id]) {
        expect((await on.items.get(id))?.contentKeyId).toBe(inbox?.contentKeyId);
      }
    }
    expect(completedAt).toEqual(expect.any(Number));
    expect((await laptop.workItems.task(first.id))?.completedAt).toBe(completedAt);
    expect((await laptop.workItems.task(second.id))?.done).toBe(false);
    expect((await laptop.projects.list()).find((project) => project.inbox)?.openWorkItems).toBe(2);
  });

  it('given its tasks deleted with it, when restored from the Trash, then they come back with it', async () => {
    // Arrange
    const { laptop, home } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });

    // Act
    const deleted = await laptop.projects.delete('home', { workItems: 'trash' });
    const inTrash = await laptop.items.get(task.id);
    const entry = (await laptop.projects.trashEntries()).find((each) => each.id === home.id);
    await laptop.projects.restoreFromTrash(home.id);

    // Assert
    expect(inTrash?.trashedAt).toEqual(deleted.trashedAt);
    expect(readDeletionMark(inTrash?.body ?? new Uint8Array())).toBe(deleted.trashedAt.getTime());
    expect(entry?.project?.workItems).toBe(1);
    expect(entry?.items).toContainEqual({ itemId: task.id, kind: WORK_ITEM_KIND, path: 'Home' });
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Call'], Doing: [], Done: [] });
  });

  it('given its tasks deleted with it, when it is deleted permanently, then they go from the remote after it', async () => {
    // Arrange
    const { vault, laptop, home } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.projects.delete('home', { workItems: 'trash' });
    await laptop.engine.sync();

    // Act
    await laptop.projects.deleteFromTrash(home.id);
    await laptop.engine.sync();

    // Assert
    const { changes } = await vault.remote.listChanges(null);
    expect(changes.find((change) => change.itemId === task.id)?.deleted).toBe(true);
    expect(await laptop.items.get(task.id)).toBeNull();
  });

  it('given a task changed on another device before the deletion reached it, when both sync, then the whole project comes back', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.projects.delete('home', { workItems: 'trash' });
    clock.advance(1_000);
    const item = await phone.items.get(task.id);
    if (item === null) {
      throw new Error('no task');
    }
    await phone.engine.save({ ...item, body: changeRecord(item.body, { title: 'Call the plumber' }, 1e15) });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();
    await laptop.projects.settle();
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'home')).toEqual({ 'To do': ['Call the plumber'], Doing: [], Done: [] });
    }
    expect(laptop.heard).toContainEqual(
      expect.objectContaining({ itemId: task.id, cameBack: true, withProject: true }),
    );
  });

  it('given a task created offline in a project another device deleted, when both sync, then it goes to the Trash with it', async () => {
    // Arrange
    const { vault, clock, laptop, home } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await laptop.engine.sync();
    await phone.engine.sync();
    const deleted = await laptop.projects.delete('home');
    const task = await phone.workItems.createTask({ project: 'home', title: 'Call' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.settle();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      const item = await on.items.get(task.id);
      expect(item?.trashedAt).toEqual(deleted.trashedAt);
      expect(readDeletionMark(item?.body ?? new Uint8Array())).toBe(deleted.trashedAt.getTime());
      expect((await on.projects.trashEntries()).find((entry) => entry.id === home.id)?.project?.workItems).toBe(1);
    }
  });
});

describe('tasks on an agent device (UC-32 actors, the System Requirements Document §7)', () => {
  /** A full device whose project Work is under PROJECT_A_KEY_ID, and an agent device given that project. */
  async function withAgent() {
    const { vault, clock, laptop } = await setUp();
    const project = await laptop.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Work', key: 'work', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, name] of ['To do', 'Done'].entries()) {
      await laptop.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
      });
    }
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(vault, clock, { name: 'Agent', agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();
    return { vault, clock, laptop, agent, workId: project.itemId };
  }

  it('given an agent device, when it creates a task in its project, then a full device shows it', async () => {
    // Arrange
    const { laptop, agent } = await withAgent();

    // Act
    await agent.workItems.createTask({ project: 'work', title: 'Triage the backlog', tags: ['ops'] });
    await agent.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await boardOf(laptop, 'work')).toEqual({ 'To do': ['Triage the backlog'], Done: [] });
  });

  it('given an agent device not given the Inbox, when it creates a task without a project, then it is refused', async () => {
    // Arrange
    const { agent } = await withAgent();

    // Act & Assert
    await expect(agent.workItems.createTask({ title: 'Triage' })).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(await agent.items.ofKind(WORK_ITEM_KIND)).toEqual([]);
  });

  it('given an agent device, when it links a note, then it is refused: it cannot read notes', async () => {
    // Arrange
    const { agent } = await withAgent();

    // Act
    const creating = agent.workItems.createTask({ project: 'work', title: 'Triage', links: ['Plan'] });

    // Assert
    await expect(creating).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(creating).rejects.toThrow('An agent device cannot link notes');
  });

  it("given an agent device's task naming a project outside its own, when a full device syncs, then it is rejected", async () => {
    // Arrange
    const { vault, laptop, agent, clock } = await withAgent();
    const inbox = (await laptop.projects.list()).find((project) => project.inbox);
    const task = await agent.workItems.createTask({ project: 'work', title: 'Sneak' });
    const item = await agent.items.get(task.id);
    const inboxItem = inbox === undefined ? null : await laptop.items.get(inbox.id);
    if (item === null || inbox === undefined || inboxItem === null) {
      throw new Error('no task');
    }
    // An agent device that would not hold itself to its projects: it keeps a copy of the Inbox's record, so its own
    // sync sends the task, as one made outside the app could.
    await agent.items.put({ ...inboxItem, pending: false });
    await agent.engine.save({
      ...item,
      body: changeRecord(item.body, { project: inbox.id }, clock.now().getTime()),
    });

    // Act
    await agent.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await vault.remote.getItem(task.id)).not.toBeNull();
    expect(await laptop.workItems.tasks()).toEqual([]);
    expect(laptop.engine.state.rejected).toBe(1);
  });

  it("given an agent device's task and its project renamed since, when a new full device pulls the task before the project, then it is checked once the project is there, and shown", async () => {
    // Arrange: the project's record changes after the task, so a new device's feed lists the task first.
    const { vault, clock, laptop, agent } = await withAgent();
    await agent.workItems.createTask({ project: 'work', title: 'Triage the backlog' });
    await agent.engine.sync();
    await laptop.engine.sync();
    clock.advance(1_000);
    await laptop.projects.rename('work', { name: 'Office', key: 'office' });
    await laptop.engine.sync();
    const phone = await device(vault, clock, { name: 'Phone' });

    // Act
    await phone.engine.sync();

    // Assert
    expect(await boardOf(phone, 'office')).toEqual({ 'To do': ['Triage the backlog'], Done: [] });
    expect(phone.engine.state.rejected).toBe(0);
  });

  it("given an agent device's task waiting for its project, when the pull stops before it is checked again, then the next pull reads it again and shows it", async () => {
    // Arrange
    const { vault, clock, laptop, agent } = await withAgent();
    const task = await agent.workItems.createTask({ project: 'work', title: 'Triage the backlog' });
    await agent.engine.sync();
    clock.advance(1_000);
    await laptop.projects.rename('work', { name: 'Office', key: 'office' });
    await laptop.engine.sync();
    const phone = await device(vault, clock, { name: 'Phone' });
    const getItem = vault.remote.getItem.bind(vault.remote);
    let reads = 0;
    const failing = vi
      .spyOn(vault.remote, 'getItem')
      .mockImplementation((itemId) =>
        itemId === task.id && ++reads === 2 ? Promise.reject(new RemoteUnavailableError()) : getItem(itemId),
      );
    await phone.engine.sync();
    failing.mockRestore();

    // Act
    await phone.engine.sync();

    // Assert
    expect(reads).toBe(2);
    expect(await boardOf(phone, 'office')).toEqual({ 'To do': ['Triage the backlog'], Done: [] });
    expect(phone.engine.state.rejected).toBe(0);
  });

  it("given an agent device's task naming a project no device has, when a full device pulls it, then it is rejected once the whole feed is read", async () => {
    // Arrange
    const { vault, laptop, agent, clock, workId } = await withAgent();
    const task = await agent.workItems.createTask({ project: 'work', title: 'Sneak' });
    const item = await agent.items.get(task.id);
    const work = await agent.items.get(workId);
    if (item === null || work === null) {
      throw new Error('no task');
    }
    // A project only this agent device has, kept on it alone, as one made outside the app could be.
    const nowhere = crypto.randomUUID();
    await agent.items.put({ ...work, itemId: nowhere, pending: false });
    await agent.engine.save({
      ...item,
      body: changeRecord(item.body, { project: nowhere }, clock.now().getTime()),
    });
    await agent.engine.sync();
    const phone = await device(vault, clock, { name: 'Phone' });

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await vault.remote.getItem(task.id)).not.toBeNull();
    expect(await phone.workItems.tasks()).toEqual([]);
    expect(phone.engine.state.rejected).toBe(1);
    expect(await laptop.workItems.tasks()).toEqual([]);
  });
});

describe('the projects list counts open work items (FR-PJ-09)', () => {
  it('given open and done tasks, when listed, then each project counts its open ones', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Inbox task' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    const done = await columnId(laptop, 'home', 'Done');
    await laptop.workItems.board.move(task.projectId, [task.id], done, { lastColumnId: done });

    // Act
    const counts = (await laptop.projects.list()).map((project) => [project.key, project.openWorkItems]);

    // Assert
    expect(counts).toEqual([
      ['inbox', 1],
      ['home', 1],
    ]);
  });

  it('given a task in the Trash with its project mark, when listed, then it is not counted', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    const item = await laptop.items.get(task.id);
    if (item === null) {
      throw new Error('no task');
    }
    await laptop.engine.save({
      ...item,
      body: changeRecord(item.body, { [DELETION_MARK]: 5 }, 5),
      trashedAt: new Date(5),
    });

    // Act & Assert
    expect((await laptop.projects.get('home'))?.openWorkItems).toBe(0);
    expect(await laptop.workItems.tasks('home')).toEqual([]);
  });
});

describe('a task as sync carries it with its project (UC-31 with UC-32, FR-VK-15)', () => {
  it('given a task changed offline while another device moved it to the Inbox, when both sync, then it is in the Inbox with the change, under its key', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.advance(1_000);
    await laptop.projects.delete('home', { workItems: 'move' });
    clock.advance(1_000);
    const item = await phone.items.get(task.id);
    if (item === null) {
      throw new Error('no task');
    }
    await phone.engine.save({ ...item, body: changeRecord(item.body, { estimate: 3 }, clock.now().getTime()) });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    const inbox = (await laptop.projects.list()).find((project) => project.inbox);
    for (const on of [laptop, phone]) {
      expect((await on.items.get(task.id))?.contentKeyId).toBe(inbox?.contentKeyId);
      expect(await only(on, 'inbox')).toMatchObject({ title: 'Call', estimate: 3 });
    }
    expect((await vault.remote.getItem(task.id))?.contentKeyId).toBe(inbox?.contentKeyId);
  });

  it('given a project deleted moving its tasks to the Inbox, when it syncs, then the tasks go up before the project leaves', async () => {
    // Arrange
    const { vault, laptop, home } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.engine.sync();
    await laptop.projects.delete('home', { workItems: 'move' });
    const order: string[] = [];
    const putItem = vault.remote.putItem.bind(vault.remote);
    vault.remote.putItem = (upload) => {
      order.push(upload.itemId);
      return putItem(upload);
    };

    // Act
    await laptop.engine.sync();

    // Assert
    expect(order.indexOf(task.id)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(task.id)).toBeLessThan(order.indexOf(home.id));
  });

  it('given a task in the Trash on its own, when deleted permanently, then it goes from the remote while its project stays', async () => {
    // Arrange
    const { vault, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.engine.setTrashed(task.id, new Date('2026-12-08T11:00:00.000Z'));
    await laptop.engine.sync();

    // Act
    await laptop.engine.deletePermanently(task.id);
    await laptop.engine.sync();

    // Assert
    const { changes } = await vault.remote.listChanges(null);
    expect(changes.find((change) => change.itemId === task.id)?.deleted).toBe(true);
    expect(await laptop.projects.get('home')).not.toBeNull();
  });
});
