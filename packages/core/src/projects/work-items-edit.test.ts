import { afterEach, describe, expect, it } from 'vitest';
import { IdPrefixTooShortError } from '../id-prefix';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { Notes } from '../notes/notes';
import { readFieldRecord } from '../sync/field-merge';
import { SyncEngine, type RemoteChange } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, PROJECT_B_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { TrashEntryInProjectError, TrashEntryNotFoundError } from '../trash/trash';
import { VaultTrash } from '../trash/vault-trash';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  PROJECT_KIND,
  WORK_ITEM_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import {
  LinkedNoteNotFoundError,
  SubtaskNotFoundError,
  SubtaskTextRequiredError,
  TaskAmbiguousError,
  TaskDueDateRequiredError,
  TaskEstimateInvalidError,
  TaskLinkNotFoundError,
  TaskNotFoundError,
  TaskProjectNotNormalError,
  TaskStartAfterDueError,
  TaskTitleRequiredError,
  TaskTitleTooLongError,
} from './task-fields';
import { linkField } from './work-item-records';
import { WorkItems, type Task } from './work-items';

// UC-33, editing a task (FR-TK-02 to FR-TK-08), over real records, keys and sync: each field and its refusals (AF-01),
// subtasks and links, moving it to another project, two devices editing it at once (AF-02), deleting it to the Trash and
// restoring it (UC-50 to UC-52 for a task), and agent devices (§7).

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
  trash: VaultTrash;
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
    trash: new VaultTrash({ notes, projects, workItems }),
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
  const garden = await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
  return { vault, clock, laptop, home, garden };
}

/** Two full devices, both holding what the laptop made. */
async function twoDevices() {
  const set = await setUp();
  const phone = await device(set.vault, set.clock, { name: 'Phone' });
  return { ...set, phone };
}

/** Syncs the devices in turn, the first twice, so each holds what the others sent. */
async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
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

async function taskOn(on: Device, id: string): Promise<Task> {
  const task = await on.workItems.task(id);
  if (task === null) {
    throw new Error('no task');
  }
  return task;
}

/** When each field of the work item `id` was last changed, by field. */
async function fieldTimes(on: Device, id: string): Promise<Record<string, number>> {
  const item = await on.items.get(id);
  const record = item === null ? null : readFieldRecord(item.body);
  return Object.fromEntries(Object.entries(record?.fields ?? {}).map(([name, field]) => [name, field.t]));
}

async function moveTo(on: Device, task: Task, key: string, column: string): Promise<void> {
  const id = await columnId(on, key, column);
  const last = (await on.projects.board(key))?.columns.at(-1)?.id ?? id;
  await on.workItems.board.move(task.projectId, [task.id], id, { lastColumnId: last });
}

describe('WorkItems.editTask (UC-33 main flow, FR-TK-02 to FR-TK-07)', () => {
  it('given a task, when its fields are changed, then it holds the changes and only those fields are written', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', tags: ['diy'] });
    const before = await fieldTimes(laptop, task.id);
    clock.advance(60_000);

    // Act
    const edited = await laptop.workItems.editTask(task.id, {
      title: ' Paint the hall ',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      estimate: 3,
      addTags: ['Home'],
    });

    // Assert
    expect(edited).toMatchObject({
      id: task.id,
      title: 'Paint the hall',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      estimate: 3,
      tags: ['diy', 'Home'],
      columnId: task.columnId,
      position: task.position,
    });
    const after = await fieldTimes(laptop, task.id);
    const changed = Object.keys(after).filter((name) => after[name] !== before[name]);
    expect(changed.sort()).toEqual(
      ['description', 'dueDate', 'dueTime', 'estimate', 'startDate', 'tag:home', 'title'].sort(),
    );
    expect(await taskOn(laptop, task.id)).toEqual(edited);
  });

  it('given a task with details, when they are cleared, then it has none of them', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Paint',
      description: 'Two coats',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      estimate: 2,
    });

    // Act
    const edited = await laptop.workItems.editTask(task.id, {
      description: '  ',
      startDate: null,
      dueDate: null,
      dueTime: null,
      estimate: null,
    });

    // Assert
    expect(edited).toMatchObject({ description: null, startDate: null, dueDate: null, dueTime: null, estimate: null });
  });

  it.each([
    ['an empty title', { title: '  ' }, TaskTitleRequiredError],
    ['a title of 201 characters', { title: 'x'.repeat(201) }, TaskTitleTooLongError],
    ['the due date cleared under its time', { dueDate: null }, TaskDueDateRequiredError],
    ['a start after the due date', { startDate: '2026-12-13' }, TaskStartAfterDueError],
    ['an estimate of 0', { estimate: 0 }, TaskEstimateInvalidError],
  ])(
    'given %s, when the task is edited, then it is refused saying why and nothing changes (AF-01)',
    async (_, changes, refusal) => {
      // Arrange
      const { laptop } = await setUp();
      const task = await laptop.workItems.createTask({
        project: 'home',
        title: 'Paint',
        dueDate: '2026-12-12',
        dueTime: '18:30',
      });
      const before = await laptop.items.get(task.id);

      // Act
      const editing = laptop.workItems.editTask(task.id, changes);

      // Assert
      await expect(editing).rejects.toBeInstanceOf(refusal);
      expect((await laptop.items.get(task.id))?.body).toEqual(before?.body);
    },
  );

  it('given tags, when some are removed and others added ignoring case, then the task holds the rest as written', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', tags: ['diy', 'Home'] });

    // Act
    const edited = await laptop.workItems.editTask(task.id, {
      removeTags: ['HOME'],
      addTags: [' Paint ', 'DIY', ''],
    });

    // Assert
    expect(edited.tags).toEqual(['DIY', 'Paint']);
  });

  it('given a task, when nothing changes, then nothing is saved', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', tags: ['diy'] });
    await laptop.engine.sync();

    // Act
    const edited = await laptop.workItems.editTask(task.id, { title: 'Paint', addTags: ['diy'], removeTags: ['none'] });

    // Assert
    expect(edited).toEqual(task);
    expect((await laptop.items.get(task.id))?.pending).toBe(false);
  });

  it('given a task in the Trash, when it is edited, then it is refused: there is no such task', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    await laptop.workItems.deleteTask(task.id);

    // Act & Assert
    await expect(laptop.workItems.editTask(task.id, { title: 'Again' })).rejects.toBeInstanceOf(TaskNotFoundError);
  });
});

describe('WorkItems.findTask (UC-33: a task by its id or the start of it)', () => {
  it('given a unique start of a task id in any case, when found, then it is that task', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act & Assert
    expect((await laptop.workItems.findTask(task.id.slice(0, 8).toUpperCase())).id).toBe(task.id);
    expect((await laptop.workItems.findTask(` ${task.id} `)).id).toBe(task.id);
  });

  it('given a start two task ids share, when found, then it is refused asking for more of it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-08T10:00:00.000Z'));
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const ids = ['abcd1234-1111-4000-8000-000000000000', 'abcd1234-2222-4000-8000-000000000000'];
    const made = new WorkItems({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve(), nextOccurrenceId: () => Promise.resolve(null) },
      projects: () => laptop.projects,
      clock,
      newId: () => ids.shift() ?? crypto.randomUUID(),
    });
    await made.createTask({ title: 'One' });
    await made.createTask({ title: 'Two' });

    // Act
    const finding = laptop.workItems.findTask('abcd1234');
    const tooShort = laptop.workItems.findTask('abcd');

    // Assert
    await expect(finding).rejects.toBeInstanceOf(TaskAmbiguousError);
    await expect(finding).rejects.toThrow('2 tasks have an id starting with “abcd1234”: give more of it.');
    await expect(finding).rejects.toMatchObject({
      matches: [
        { id: 'abcd1234-1111-4000-8000-000000000000', kind: 'task', title: 'One' },
        { id: 'abcd1234-2222-4000-8000-000000000000', kind: 'task', title: 'Two' },
      ],
    });
    await expect(tooShort).rejects.toBeInstanceOf(IdPrefixTooShortError);
  });

  it('given no task with the id, when found, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act & Assert
    await expect(laptop.workItems.findTask('nope')).rejects.toBeInstanceOf(TaskNotFoundError);
    await expect(laptop.workItems.findTask('')).rejects.toBeInstanceOf(TaskNotFoundError);
    expect(await laptop.workItems.task('nope')).toBeNull();
  });
});

describe("a task's links (UC-33 step 1, FR-TK-06)", () => {
  it('given notes, when links are added and removed by path and by note, then the task links to the rest', async () => {
    // Arrange
    const { laptop } = await setUp();
    const plan = await laptop.notes.create({ name: 'Plan', folder: 'House' });
    const colours = await laptop.notes.create({ name: 'Colours', folder: 'House' });
    const shop = await laptop.notes.create({ name: 'Shop', folder: '' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', links: ['House/Plan', 'Shop'] });

    // Act
    const edited = await laptop.workItems.editTask(task.id, {
      addLinks: ['House/Colours.md'],
      removeLinks: ['House/Plan', shop.itemId],
    });

    // Assert
    expect(edited.links).toEqual([{ noteId: colours.itemId, path: 'House/Colours.md' }]);
    const item = await laptop.items.get(task.id);
    expect(readFieldRecord(item?.body ?? new Uint8Array())?.fields[linkField(plan.itemId)]?.v).toBeNull();
  });

  it('given a link to a note not in the vault, when added, then it is refused naming it, and links once created (AF-01, UC-32 AF-04)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act
    const adding = laptop.workItems.editTask(task.id, { addLinks: ['House/Plan'] });
    await expect(adding).rejects.toBeInstanceOf(LinkedNoteNotFoundError);
    await expect(adding).rejects.toMatchObject({ path: 'House/Plan' });
    const note = await laptop.notes.create({ name: 'Plan', folder: 'House' });
    const edited = await laptop.workItems.editTask(task.id, { addLinks: ['House/Plan'] });

    // Assert
    expect(edited.links).toEqual([{ noteId: note.itemId, path: 'House/Plan.md' }]);
  });

  it('given a link the task does not have, when removed, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.notes.create({ name: 'Plan', folder: '' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act & Assert
    await expect(laptop.workItems.editTask(task.id, { removeLinks: ['Plan'] })).rejects.toBeInstanceOf(
      TaskLinkNotFoundError,
    );
  });

  it('given a linked note deleted for good, when its link is removed by the note id, then it goes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const note = await laptop.notes.create({ name: 'Plan', folder: '' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', links: ['Plan'] });
    await laptop.notes.trash('Plan.md');
    await laptop.notes.deletePermanently('Plan.md');

    // Act
    const shown = await taskOn(laptop, task.id);
    const edited = await laptop.workItems.editTask(task.id, { removeLinks: [note.itemId.toUpperCase()] });

    // Assert
    expect(shown.links).toEqual([{ noteId: note.itemId, path: null }]);
    expect(edited.links).toEqual([]);
  });
});

describe("a task's subtasks (UC-33 step 1, FR-TK-07)", () => {
  async function withChecklist() {
    const set = await setUp();
    const task = await set.laptop.workItems.createTask({
      project: 'home',
      title: 'Paint',
      subtasks: ['Buy paint', 'Tape the edges', 'Paint'],
    });
    const ids = task.subtasks.map((line) => line.id);
    return { ...set, task, ids };
  }

  const texts = (task: Task) => task.subtasks.map(({ text, done }) => `${text}${done ? ' ✓' : ''}`);

  it('given a checklist, when a line is added at the end and at a place, then it holds them there', async () => {
    // Arrange
    const { laptop, task } = await withChecklist();

    // Act
    await laptop.workItems.addSubtask(task.id, ' Clean up ');
    const edited = await laptop.workItems.addSubtask(task.id, 'Move the sofa', 0);

    // Assert
    expect(texts(edited)).toEqual(['Move the sofa', 'Buy paint', 'Tape the edges', 'Paint', 'Clean up']);
  });

  it('given a checklist, when a line is ticked and another unticked, then each holds its state', async () => {
    // Arrange
    const { laptop, task, ids } = await withChecklist();
    await laptop.workItems.setSubtaskDone(task.id, ids[1] ?? '', true);

    // Act
    await laptop.workItems.setSubtaskDone(task.id, ids[0] ?? '', true);
    const edited = await laptop.workItems.setSubtaskDone(task.id, ids[1] ?? '', false);

    // Assert
    expect(texts(edited)).toEqual(['Buy paint ✓', 'Tape the edges', 'Paint']);
  });

  it('given a checklist, when a line is renamed, removed and moved, then it holds the result', async () => {
    // Arrange
    const { laptop, task, ids } = await withChecklist();

    // Act
    await laptop.workItems.renameSubtask(task.id, ids[2] ?? '', ' Paint twice ');
    await laptop.workItems.removeSubtask(task.id, ids[1] ?? '');
    const moved = await laptop.workItems.moveSubtask(task.id, ids[2] ?? '', 0);
    await laptop.workItems.addSubtask(task.id, 'Sand');
    const middle = await laptop.workItems.moveSubtask(task.id, ids[2] ?? '', 1);
    const last = await laptop.workItems.moveSubtask(task.id, ids[2] ?? '', 9);

    // Assert
    expect(texts(moved)).toEqual(['Paint twice', 'Buy paint']);
    expect(texts(middle)).toEqual(['Buy paint', 'Paint twice', 'Sand']);
    expect(texts(last)).toEqual(['Buy paint', 'Sand', 'Paint twice']);
  });

  it('given a checklist, when a line is given no text, then it is refused', async () => {
    // Arrange
    const { laptop, task, ids } = await withChecklist();

    // Act & Assert
    await expect(laptop.workItems.addSubtask(task.id, ' ')).rejects.toBeInstanceOf(SubtaskTextRequiredError);
    await expect(laptop.workItems.renameSubtask(task.id, ids[0] ?? '', '')).rejects.toBeInstanceOf(
      SubtaskTextRequiredError,
    );
  });

  it('given a line the task does not have, when changed, then it is refused', async () => {
    // Arrange
    const { laptop, task, ids } = await withChecklist();
    await laptop.workItems.removeSubtask(task.id, ids[0] ?? '');

    // Act & Assert
    for (const changing of [
      laptop.workItems.setSubtaskDone(task.id, 'nope', true),
      laptop.workItems.renameSubtask(task.id, ids[0] ?? '', 'Again'),
      laptop.workItems.removeSubtask(task.id, 'nope'),
      laptop.workItems.moveSubtask(task.id, 'nope', 0),
    ]) {
      await expect(changing).rejects.toBeInstanceOf(SubtaskNotFoundError);
    }
  });

  it('given a line ticked, when read on another device, then it is ticked there too', async () => {
    // Arrange
    const { vault, clock, laptop, task, ids } = await withChecklist();
    const phone = await device(vault, clock, { name: 'Phone' });

    // Act
    await laptop.workItems.setSubtaskDone(task.id, ids[0] ?? '', true);
    await syncAll(laptop, phone);

    // Assert
    expect(texts(await taskOn(phone, task.id))).toEqual(['Buy paint ✓', 'Tape the edges', 'Paint']);
  });
});

describe('moving a task to another project (UC-33 step 3, FR-TK-08, FR-VK-15)', () => {
  it("given a task, when moved to another project, then it is at the end of that board's first column, under its key", async () => {
    // Arrange
    const { vault, clock, laptop, garden } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await laptop.workItems.createTask({ project: 'garden', title: 'Mow' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Plant bulbs' });

    // Act
    const moved = await laptop.workItems.editTask(task.id, { project: 'garden', title: 'Plant the bulbs' });
    await syncAll(laptop, phone);

    // Assert
    expect(moved).toMatchObject({ projectId: garden.id, columnId: await columnId(laptop, 'garden', 'To do') });
    expect(moved.position).toBe(1);
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'garden')).toEqual({ 'To do': ['Mow', 'Plant the bulbs'], Doing: [], Done: [] });
      expect(await boardOf(on, 'home')).toEqual({ 'To do': [], Doing: [], Done: [] });
      expect((await on.items.get(task.id))?.contentKeyId).toBe(garden.contentKeyId);
    }
    expect((await vault.remote.getItem(task.id))?.contentKeyId).toBe(garden.contentKeyId);
    expect((await laptop.projects.get('garden'))?.openWorkItems).toBe(2);
  });

  it('given a done task, when moved to another project, then it is open there, out of the last column (FR-TK-12)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Plant bulbs' });
    await moveTo(laptop, task, 'home', 'Done');

    // Act
    const moved = await laptop.workItems.editTask(task.id, { project: 'garden' });

    // Assert
    expect(moved).toMatchObject({ done: false, completedAt: null });
    expect(await boardOf(laptop, 'garden')).toEqual({ 'To do': ['Plant bulbs'], Doing: [], Done: [] });
  });

  it('given a task, when moved to an issue project or one that is not there, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Issue', name: 'App', key: 'app' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Plant bulbs' });

    // Act & Assert
    await expect(laptop.workItems.editTask(task.id, { project: 'app' })).rejects.toBeInstanceOf(
      TaskProjectNotNormalError,
    );
    await expect(laptop.workItems.editTask(task.id, { project: 'nope' })).rejects.toBeInstanceOf(ProjectNotFoundError);
    await laptop.projects.delete('garden');
    await expect(laptop.workItems.editTask(task.id, { project: 'garden' })).rejects.toBeInstanceOf(
      ProjectNotFoundError,
    );
  });

  it('given a task, when "moved" to its own project, then it stays where it is', async () => {
    // Arrange
    const { laptop, home } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Plant bulbs' });
    await moveTo(laptop, task, 'home', 'Doing');

    // Act
    const edited = await laptop.workItems.editTask(task.id, { project: home.id });

    // Assert
    expect(edited.columnId).toBe(await columnId(laptop, 'home', 'Doing'));
  });

  it('given a task moved into a project another device deleted meanwhile, when both sync, then it goes to the Trash with it', async () => {
    // Arrange
    const { phone, laptop, garden, clock } = await twoDevices();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Plant bulbs' });
    await syncAll(laptop, phone);
    const deleted = await laptop.projects.delete('garden');
    clock.advance(1_000);
    await phone.workItems.editTask(task.id, { project: 'garden' });

    // Act
    await syncAll(laptop, phone);
    await laptop.projects.settle();
    await syncAll(laptop, phone);

    // Assert
    for (const on of [laptop, phone]) {
      expect((await on.items.get(task.id))?.trashedAt).toEqual(deleted.trashedAt);
      expect((await on.projects.trashEntries()).find((entry) => entry.id === garden.id)?.project?.workItems).toBe(1);
    }
  });
});

describe('a task edited on two devices at once (UC-33 AF-02, FR-SY-06)', () => {
  async function editedOnBoth(first: (task: Task, on: Device) => Promise<unknown>, second: typeof first) {
    const set = await twoDevices();
    const { laptop, phone, clock } = set;
    const note = await laptop.notes.create({ name: 'Plan', folder: '' });
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Paint',
      tags: ['diy'],
      links: ['Plan'],
      subtasks: ['Buy paint', 'Tape'],
    });
    await syncAll(laptop, phone);
    clock.advance(1_000);
    await first(task, laptop);
    clock.advance(1_000);
    await second(task, phone);
    await syncAll(laptop, phone);
    return { ...set, task, note };
  }

  it('given different fields changed on each device, when both sync, then both changes stay', async () => {
    // Arrange & Act
    const { laptop, phone, task } = await editedOnBoth(
      (t, on) => on.workItems.editTask(t.id, { title: 'Paint the hall', addTags: ['home'] }),
      (t, on) => on.workItems.editTask(t.id, { dueDate: '2026-12-12', estimate: 3, addTags: ['weekend'] }),
    );

    // Assert
    for (const on of [laptop, phone]) {
      expect(await taskOn(on, task.id)).toMatchObject({
        title: 'Paint the hall',
        dueDate: '2026-12-12',
        estimate: 3,
        tags: ['diy', 'home', 'weekend'],
      });
    }
  });

  it('given one field changed on both devices, when both sync, then the later change wins', async () => {
    // Arrange & Act
    const { laptop, phone, task } = await editedOnBoth(
      (t, on) => on.workItems.editTask(t.id, { title: 'Earlier', description: 'Kept' }),
      (t, on) => on.workItems.editTask(t.id, { title: 'Later' }),
    );

    // Assert
    for (const on of [laptop, phone]) {
      expect(await taskOn(on, task.id)).toMatchObject({ title: 'Later', description: 'Kept' });
    }
  });

  it("given the checklist, tags and links changed on both devices, when both sync, then every entry's change stays", async () => {
    // Arrange & Act
    const { laptop, phone, task } = await editedOnBoth(
      async (t, on) => {
        await on.workItems.setSubtaskDone(t.id, t.subtasks[0]?.id ?? '', true);
        await on.workItems.addSubtask(t.id, 'Sand');
        await on.notes.create({ name: 'Colours', folder: '' });
        await on.workItems.editTask(t.id, { removeTags: ['diy'], addLinks: ['Colours'] });
      },
      async (t, on) => {
        await on.workItems.renameSubtask(t.id, t.subtasks[1]?.id ?? '', 'Tape the edges');
        await on.workItems.addSubtask(t.id, 'Clean up');
        await on.workItems.editTask(t.id, { addTags: ['paint'], removeLinks: ['Plan'] });
      },
    );

    // Assert
    for (const on of [laptop, phone]) {
      const shown = await taskOn(on, task.id);
      expect(shown.subtasks.map(({ text, done }) => `${text}:${String(done)}`)).toEqual([
        'Buy paint:true',
        'Tape the edges:false',
        expect.stringMatching(/^(Sand|Clean up):false$/u),
        expect.stringMatching(/^(Sand|Clean up):false$/u),
      ]);
      expect(shown.tags).toEqual(['paint']);
      expect(shown.links.map((link) => link.path)).toEqual(['Colours.md']);
    }
  });

  it('given the task moved to two projects on two devices, when both sync, then the later move wins, under its key', async () => {
    // Arrange
    const { phone, laptop, garden, clock, vault } = await twoDevices();
    const office = await laptop.projects.create({ kind: 'Normal', name: 'Office', key: 'office' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await syncAll(laptop, phone);

    // Act
    await phone.workItems.editTask(task.id, { project: 'office' });
    clock.advance(1_000);
    await laptop.workItems.editTask(task.id, { project: 'garden' });
    await phone.engine.sync();
    await syncAll(laptop, phone);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'garden')).toEqual({ 'To do': ['Call'], Doing: [], Done: [] });
      expect(await boardOf(on, 'office')).toEqual({ 'To do': [], Doing: [], Done: [] });
      expect((await on.items.get(task.id))?.contentKeyId).toBe(garden.contentKeyId);
    }
    expect((await vault.remote.getItem(task.id))?.contentKeyId).toBe(garden.contentKeyId);
    expect(office.contentKeyId).not.toBe(garden.contentKeyId);
  });

  it('given the task moved on one device and edited on the other, when both sync, then it is in the new project with the edit, under its key', async () => {
    // Arrange & Act
    const { laptop, phone, task, garden } = await editedOnBoth(
      (t, on) => on.workItems.editTask(t.id, { project: 'garden' }),
      (t, on) => on.workItems.editTask(t.id, { title: 'Paint the shed' }),
    );

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'garden')).toEqual({ 'To do': ['Paint the shed'], Doing: [], Done: [] });
      expect((await on.items.get(task.id))?.contentKeyId).toBe(garden.contentKeyId);
    }
  });
});

describe('deleting a task to the Trash (UC-50 for a task, FR-TR-01)', () => {
  it('given a task, when deleted, then it leaves its board and is an entry of the Trash on its own, with its project named', async () => {
    // Arrange
    const { laptop, home } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act
    const deleted = await laptop.workItems.deleteTask(task.id);

    // Assert
    expect(deleted.task.id).toBe(task.id);
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Paint'], Doing: [], Done: [] });
    expect((await laptop.projects.get('home'))?.openWorkItems).toBe(1);
    expect(await laptop.trash.trashEntries()).toEqual([
      {
        id: task.id,
        kind: WORK_ITEM_KIND,
        path: 'Call',
        trashedAt: deleted.trashedAt,
        files: [],
        folders: [],
        items: [{ itemId: task.id, kind: WORK_ITEM_KIND, path: 'Call' }],
        task: {
          project: { id: home.id, name: 'Home', key: 'home' },
          inbox: false,
          issue: false,
          withProject: false,
          needsProject: false,
        },
      },
    ]);
  });

  it('given a task deleted, when another device syncs, then it is in the Trash there, and the remote knows when', async () => {
    // Arrange
    const { laptop, phone, vault } = await twoDevices();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await syncAll(laptop, phone);

    // Act
    const deleted = await laptop.workItems.deleteTask(task.id);
    await syncAll(laptop, phone);

    // Assert
    expect((await vault.remote.getItem(task.id))?.trashedAt).toEqual(deleted.trashedAt);
    expect(await boardOf(phone, 'home')).toEqual({ 'To do': [], Doing: [], Done: [] });
    expect((await phone.trash.trashEntries()).map((entry) => entry.path)).toEqual(['Call']);
  });

  it("given a task deleted with its project, when the Trash is listed, then it is the project's, not one of its own", async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });

    // Act
    await laptop.projects.delete('home', { workItems: 'trash' });

    // Assert
    const entries = await laptop.trash.trashEntries();
    expect(entries.map((entry) => entry.kind)).toEqual([PROJECT_KIND]);
    await expect(laptop.trash.restore(task.id)).rejects.toBeInstanceOf(TrashEntryInProjectError);
    await expect(laptop.workItems.restoreFromTrash(task.id)).rejects.toThrow('with the project “Home”');
  });

  it.each([
    ['later', 1_000],
    ['at the same time', 0],
  ])(
    'given a task deleted on its own and then, %s, its project deleted and restored, when listed, then the task stays in the Trash',
    async (_case, later) => {
      // Arrange
      const { laptop, clock, home } = await setUp();
      const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
      await laptop.workItems.deleteTask(task.id);
      clock.advance(later);

      // Act
      await laptop.projects.delete('home');
      const entries = await laptop.trash.trashEntries();
      await laptop.projects.restoreFromTrash(home.id);

      // Assert
      expect(entries.map((entry) => entry.kind).sort()).toEqual([PROJECT_KIND, WORK_ITEM_KIND]);
      expect(entries.find((entry) => entry.kind === PROJECT_KIND)?.project?.workItems).toBe(0);
      expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: [], Done: [] });
      expect((await laptop.trash.trashEntries()).map((entry) => entry.id)).toEqual([task.id]);
    },
  );

  it('given a task deleted on one device and edited on another meanwhile, when both sync, then the change wins and it comes back, said (FR-SY-27)', async () => {
    // Arrange
    const { laptop, phone, clock } = await twoDevices();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await syncAll(laptop, phone);
    await laptop.workItems.deleteTask(task.id);
    await laptop.engine.sync();
    clock.advance(1_000);
    await phone.workItems.editTask(task.id, { title: 'Call the bank' });

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();
    await laptop.projects.settle();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'home')).toEqual({ 'To do': ['Call the bank'], Doing: [], Done: [] });
      expect(await on.trash.trashEntries()).toEqual([]);
    }
    expect(laptop.heard).toContainEqual(
      expect.objectContaining({
        itemId: task.id,
        kind: WORK_ITEM_KIND,
        by: 'Phone',
        cameBack: true,
        withProject: false,
      }),
    );
  });

  it('given a task changed here and deleted permanently on another device, when it syncs, then it is kept as a new task, said (FR-SY-28)', async () => {
    // Arrange
    const { laptop, phone, clock } = await twoDevices();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await syncAll(laptop, phone);
    await laptop.workItems.deleteTask(task.id);
    await laptop.engine.sync();
    await laptop.trash.deletePermanently(task.id);
    await laptop.engine.sync();
    clock.advance(1_000);
    await phone.workItems.editTask(task.id, { title: 'Call the bank' });

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    const [kept] = await phone.workItems.tasks('home');
    expect(kept).toMatchObject({ title: 'Call the bank' });
    expect(kept?.id).not.toBe(task.id);
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Call the bank'], Doing: [], Done: [] });
    expect(phone.heard).toContainEqual(
      expect.objectContaining({ itemId: kept?.id, kind: WORK_ITEM_KIND, name: WORK_ITEM_KIND, keptFrom: task.id }),
    );
  });
});

describe('restoring a task from the Trash (UC-51 for a task, FR-TR-03)', () => {
  it('given a task deleted, when restored, then it is back in its column and place', async () => {
    // Arrange
    const { laptop, phone, home } = await twoDevices();
    await laptop.workItems.createTask({ project: 'home', title: 'First' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.createTask({ project: 'home', title: 'Last' });
    await laptop.workItems.deleteTask(task.id);

    // Act
    const restored = await laptop.trash.restore(task.id);
    await syncAll(laptop, phone);

    // Assert
    expect(restored).toMatchObject({
      id: task.id,
      kind: WORK_ITEM_KIND,
      from: 'Call',
      path: 'Call',
      task: { project: { id: home.id, name: 'Home', key: 'home' }, column: 'To do', inbox: false },
    });
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'home')).toEqual({ 'To do': ['First', 'Call', 'Last'], Doing: [], Done: [] });
    }
  });

  it('given a done task deleted, when restored, then it is done in the last column still', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await moveTo(laptop, task, 'home', 'Done');
    await laptop.workItems.deleteTask(task.id);

    // Act
    await laptop.trash.restore(task.id);

    // Assert
    expect(await taskOn(laptop, task.id)).toMatchObject({
      done: true,
      columnId: await columnId(laptop, 'home', 'Done'),
    });
  });

  it("given its column removed since, when restored, then it is at the end of its project's first column (AF-03)", async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'First' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await moveTo(laptop, task, 'home', 'Doing');
    await laptop.workItems.deleteTask(task.id);
    await laptop.projects.removeColumn('home', await columnId(laptop, 'home', 'Doing'), {
      moveTo: await columnId(laptop, 'home', 'Done'),
    });

    // Act
    const restored = await laptop.trash.restore(task.id);

    // Assert
    expect(restored.task).toMatchObject({ column: 'To do', inbox: false });
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['First', 'Call'], Done: [] });
  });

  it("given a done task whose project is in the Trash, when restored, then it is at the end of the Inbox's last column, still done, under its key, the project left there (AF-02)", async () => {
    // Arrange
    const { laptop, phone, clock } = await twoDevices();
    await laptop.workItems.createTask({ title: 'Inbox task' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await moveTo(laptop, task, 'home', 'Done');
    const completedAt = (await taskOn(laptop, task.id)).completedAt;
    await laptop.workItems.deleteTask(task.id);
    clock.advance(1_000);
    await laptop.projects.delete('home');
    const [listed] = (await laptop.trash.trashEntries()).filter((entry) => entry.kind === WORK_ITEM_KIND);

    // Act
    const restored = await laptop.trash.restore(task.id);
    await syncAll(laptop, phone);
    await laptop.projects.settle();
    await syncAll(laptop, phone);

    // Assert
    const inbox = (await laptop.projects.list()).find((project) => project.inbox);
    expect(listed?.task).toMatchObject({ project: { name: 'Home', key: 'home' }, inbox: true });
    expect(restored.task).toMatchObject({ project: { name: 'Inbox', key: 'inbox' }, column: 'Done', inbox: true });
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'inbox')).toEqual({ 'To do': ['Inbox task'], Doing: [], Done: ['Call'] });
      expect((await on.items.get(task.id))?.contentKeyId).toBe(inbox?.contentKeyId);
      expect(await on.projects.get('home')).toBeNull();
    }
    expect(completedAt).toEqual(expect.any(Number));
    expect((await taskOn(laptop, task.id)).completedAt).toBe(completedAt);
  });

  it('given its project deleted for good, when restored, then it is in the Inbox (AF-02)', async () => {
    // Arrange
    const { laptop, home, clock } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.deleteTask(task.id);
    clock.advance(1_000);
    await laptop.projects.delete('home');
    await laptop.engine.sync();
    await laptop.trash.deletePermanently(home.id);
    await laptop.engine.sync();
    const [listed] = await laptop.trash.trashEntries();

    // Act
    await laptop.trash.restore('Call');
    await laptop.engine.sync();

    // Assert
    expect(listed?.task).toEqual({ project: null, inbox: true, issue: false, withProject: false, needsProject: false });
    expect(await boardOf(laptop, 'inbox')).toEqual({ 'To do': ['Call'], Doing: [], Done: [] });
  });

  it('given a task in the Trash, when deleted permanently, then it is gone from the Trash and the remote', async () => {
    // Arrange
    const { laptop, phone, vault } = await twoDevices();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.deleteTask(task.id);
    await syncAll(laptop, phone);

    // Act
    const deleted = await laptop.trash.deletePermanently('Call');
    await syncAll(laptop, phone);

    // Assert
    expect(deleted).toMatchObject({ entry: { id: task.id, kind: WORK_ITEM_KIND }, waiting: 1 });
    const { changes } = await vault.remote.listChanges(null);
    expect(changes.find((change) => change.itemId === task.id)?.deleted).toBe(true);
    for (const on of [laptop, phone]) {
      expect(await on.trash.trashEntries()).toEqual([]);
      expect(await on.items.get(task.id)).toBeNull();
    }
  });

  it('given a task not in the Trash, when restored or deleted permanently, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });

    // Act & Assert
    await expect(laptop.workItems.restoreFromTrash(task.id)).rejects.toBeInstanceOf(TrashEntryNotFoundError);
    await expect(laptop.workItems.deleteFromTrash(task.id)).rejects.toBeInstanceOf(TrashEntryNotFoundError);
    await expect(laptop.workItems.restoreFromTrash('nope')).rejects.toBeInstanceOf(TrashEntryNotFoundError);
  });

  it('given the Trash emptied, when it holds a task, then it is deleted permanently with the rest', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Call' });
    await laptop.workItems.deleteTask(task.id);
    await laptop.notes.create({ name: 'Plan', folder: '' });
    await laptop.notes.trash('Plan.md');

    // Act
    const emptied = await laptop.trash.emptyTrash();

    // Assert
    expect(emptied.map(({ entry }) => entry.kind).sort()).toEqual(['note', WORK_ITEM_KIND]);
    expect(await laptop.trash.trashEntries()).toEqual([]);
  });
});

describe('tasks edited on an agent device (UC-33 actors, the System Requirements Document §7)', () => {
  /** A full device with projects Work and Office under PROJECT_A_KEY_ID and PROJECT_B_KEY_ID, and an agent given both. */
  async function withAgent() {
    const { vault, clock, laptop } = await setUp();
    const ids: Record<string, string> = {};
    for (const [key, keyId] of [
      ['work', PROJECT_A_KEY_ID],
      ['office', PROJECT_B_KEY_ID],
    ] as const) {
      const name = key === 'work' ? 'Work' : 'Office';
      const project = await laptop.engine.save({
        kind: PROJECT_KIND,
        name: PROJECT_KIND,
        contentKeyId: keyId,
        body: writeProjectRecord({ kind: 'Normal', name, key, contentKeyId: keyId, inbox: false, createdAt: 1 }, 1),
      });
      ids[key] = project.itemId;
      for (const [position, column] of ['To do', 'Done'].entries()) {
        await laptop.engine.save({
          kind: BOARD_COLUMN_KIND,
          name: BOARD_COLUMN_KIND,
          contentKeyId: keyId,
          body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
        });
      }
    }
    await laptop.notes.create({ name: 'Plan', folder: '' });
    const task = await laptop.workItems.createTask({ project: 'work', title: 'Triage', links: ['Plan'] });
    await laptop.engine.sync();
    const agentKeys = new Map<string, Uint8Array>();
    for (const keyId of [PROJECT_A_KEY_ID, PROJECT_B_KEY_ID]) {
      const key = vault.keys.contentKeys.get(keyId);
      if (key === undefined) {
        throw new Error('no key');
      }
      agentKeys.set(keyId, key);
    }
    const agent = await device(vault, clock, { name: 'Agent', agentKeys });
    await agent.engine.sync();
    return { vault, clock, laptop, agent, task, ids };
  }

  /** Saves `changes` to the task on `on` as a device outside the app could, past the app's own refusals. */
  async function forge(on: Device, id: string, changes: Record<string, unknown>, trashedAt?: Date) {
    const item = await on.items.get(id);
    if (item === null) {
      throw new Error('no task');
    }
    await on.engine.save({
      ...item,
      body: changeRecord(item.body, changes, 1e15),
      ...(trashedAt === undefined ? {} : { trashedAt }),
    });
  }

  it('given an agent device, when it edits a task of its project linking a note, then a full device shows the edit', async () => {
    // Arrange
    const { laptop, agent, task } = await withAgent();

    // Act
    await agent.workItems.editTask(task.id, { title: 'Triage the backlog', addTags: ['ops'] });
    await agent.workItems.addSubtask(task.id, 'Label');
    await syncAll(agent, laptop);

    // Assert
    expect(await taskOn(laptop, task.id)).toMatchObject({ title: 'Triage the backlog', tags: ['ops'] });
    expect((await taskOn(laptop, task.id)).links.map((link) => link.path)).toEqual(['Plan.md']);
    expect(laptop.engine.state.rejected).toBe(0);
  });

  it('given an agent device, when it moves a task to its other project, then a full device shows it there, under its key', async () => {
    // Arrange
    const { laptop, agent, task } = await withAgent();

    // Act
    await agent.workItems.editTask(task.id, { project: 'office' });
    await syncAll(agent, laptop);

    // Assert
    expect(await boardOf(laptop, 'office')).toEqual({ 'To do': ['Triage'], Done: [] });
    expect((await laptop.items.get(task.id))?.contentKeyId).toBe(PROJECT_B_KEY_ID);
    expect(laptop.engine.state.rejected).toBe(0);
  });

  it('given an agent device, when it moves a task outside its projects, links, deletes or uses the Trash, then it is refused naming the rule', async () => {
    // Arrange
    const { agent, task } = await withAgent();

    // Act & Assert
    const moving = agent.workItems.editTask(task.id, { project: 'home' });
    await expect(moving).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(moving).rejects.toThrow('An agent device moves tasks between its own projects only');
    for (const changes of [{ addLinks: ['Plan'] }, { removeLinks: ['Plan'] }]) {
      const linking = agent.workItems.editTask(task.id, changes);
      await expect(linking).rejects.toBeInstanceOf(AgentDeviceRefusedError);
      await expect(linking).rejects.toThrow('An agent device cannot link notes');
    }
    const deleting = agent.workItems.deleteTask(task.id);
    await expect(deleting).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(deleting).rejects.toThrow('An agent device cannot delete work items');
    for (const using of [
      agent.workItems.trashEntries(),
      agent.workItems.restoreFromTrash(task.id),
      agent.workItems.deleteFromTrash(task.id),
    ]) {
      await expect(using).rejects.toThrow('An agent device cannot use the Trash');
    }
  });

  it("given an agent device's revision putting a task in the Trash, when a full device syncs, then it is rejected", async () => {
    // Arrange
    // The server refuses it; a folder or drive remote has no server, and the memory remote lets it through as one does.
    const { laptop, agent, task } = await withAgent();
    await forge(agent, task.id, { title: 'Gone' }, new Date('2026-12-08T11:00:00.000Z'));

    // Act
    await syncAll(agent, laptop);

    // Assert
    expect(await boardOf(laptop, 'work')).toEqual({ 'To do': ['Triage'], Done: [] });
    expect((await laptop.items.get(task.id))?.rejection).toBe('agent-deletion');
  });

  it("given an agent device's revision adding a link to a note, when a full device holding its base syncs, then it is rejected", async () => {
    // Arrange
    const { laptop, agent, task } = await withAgent();
    await forge(agent, task.id, { title: 'Linked', [linkField('d0000000-0000-4000-8000-000000000000')]: true });

    // Act
    await syncAll(agent, laptop);

    // Assert
    expect((await taskOn(laptop, task.id)).title).toBe('Triage');
    expect((await laptop.items.get(task.id))?.rejection).toBe('agent-link');
  });

  it("given an agent device's revision moving a task to a project outside its own, when a full device syncs, then it is rejected", async () => {
    // Arrange
    const { vault, laptop, agent, task } = await withAgent();
    const home = await laptop.projects.get('home');
    const homeItem = home === null ? null : await laptop.items.get(home.id);
    if (home === null || homeItem === null) {
      throw new Error('no project');
    }
    // An agent device that would not hold itself to its projects keeps a copy of Home's record, so its sync sends it.
    await agent.items.put({ ...homeItem, pending: false });
    await forge(agent, task.id, { project: home.id });

    // Act
    await syncAll(agent, laptop);

    // Assert
    expect(await vault.remote.getItem(task.id)).not.toBeNull();
    expect(await boardOf(laptop, 'work')).toEqual({ 'To do': ['Triage'], Done: [] });
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: [], Done: [] });
    expect((await laptop.items.get(task.id))?.rejection).toBe('agent-outside-projects');
  });
});
