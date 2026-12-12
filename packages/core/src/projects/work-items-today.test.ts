import { afterEach, describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { BOARD_COLUMN_KIND, PROJECT_KIND, writeBoardColumnRecord, writeProjectRecord } from './project-records';
import { Projects } from './projects';
import {
  TaskAlreadyDueError,
  TaskAlreadyPlannedError,
  TaskDoneError,
  TaskNotPlannedError,
  todayOffer,
} from './today-plans';
import { TaskNotFoundError } from './task-fields';
import { WorkItems, type PlannedTask, type SuggestedTask, type Task } from './work-items';

// UC-39 (FR-TD-03 to FR-TD-05, BR-22): a work item planned for today by hand, or taken off, the plan a field of its
// record that syncs and merges as its other fields do; the dashboard's planned part, and its suggestions.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  inbox: VaultInbox;
  projects: Projects;
  workItems: WorkItems;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  folder: MemoryVaultStore;
}

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  { agentKeys, timeZone = 'UTC' }: { agentKeys?: Map<string, Uint8Array>; timeZone?: string } = {},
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
    name: agentKeys === undefined ? 'Device' : 'Agent',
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
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
    timeZone,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
  });
  return {
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects,
    workItems,
    engine,
    items,
    folder,
  };
}

/** Tuesday 8 December 2026, mid-morning in UTC. */
const START = new Date('2026-12-08T10:00:00.000Z');
const TODAY = '2026-12-08';
const DAY = 86_400_000;

/** A laptop with the Inbox and the project Home, whose board is To do, Doing and Done. */
async function setUp({ timeZone }: { timeZone?: string } = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(START);
  const laptop = await device(vault, clock, timeZone === undefined ? {} : { timeZone });
  await laptop.inbox.ensure();
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  return { vault, clock, laptop };
}

/** Syncs the devices in turn, the first twice, so each holds what the others sent. */
async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

async function taskOn(on: Device, id: string): Promise<Task> {
  const task = await on.workItems.task(id);
  if (task === null) {
    throw new Error('no task');
  }
  return task;
}

/** The title of each planned task, its project's key, and the day it was planned for when before today. */
function plannedText(planned: readonly PlannedTask[]): string[] {
  return planned.map(
    ({ task, project, earlier }) => `${task.title} (${project.key})${earlier ? ` ${task.plannedFor ?? ''}` : ''}`,
  );
}

/** The title of each suggestion, and why it is suggested. */
function suggestedText(suggested: readonly SuggestedTask[]): string[] {
  return suggested.map(({ task, reason, date }) => `${task.title}: ${reason} ${date}`);
}

describe('WorkItems.planForToday and removeFromToday (UC-39 steps 1 to 3, FR-TD-04, FR-TD-05)', () => {
  it('given an open task, when it is added to today, then it is planned for today on the device’s calendar, and synced', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp({ timeZone: 'Asia/Tokyo' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Sort the post' });
    clock.set(new Date('2026-12-08T20:00:00.000Z'));

    // Act
    const planned = await laptop.workItems.planForToday(task.id);
    await laptop.engine.sync();
    const phone = await device(vault, clock);
    await phone.engine.sync();

    // Assert: 20:00 in UTC is the next morning in Tokyo.
    expect(planned.plannedFor).toBe('2026-12-09');
    expect((await taskOn(phone, task.id)).plannedFor).toBe('2026-12-09');
  });

  it('given a planned task, when it is removed from today, then it is planned for no day', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Sort the post' });
    await laptop.workItems.planForToday(task.id);

    // Act
    const removed = await laptop.workItems.removeFromToday(task.id);

    // Assert
    expect(removed.plannedFor).toBeNull();
    expect((await taskOn(laptop, task.id)).plannedFor).toBeNull();
  });

  it('given a task planned on an earlier day, when it is removed from today, then its plan is deleted', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Sort the post' });
    await laptop.workItems.planForToday(task.id);
    clock.advance(2 * DAY);

    // Act
    const removed = await laptop.workItems.removeFromToday(task.id);

    // Assert
    expect(removed.plannedFor).toBeNull();
  });

  it('given a task due today or overdue, when it is added to today, then it is refused, as it is on today already (AF-01)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const today = await laptop.workItems.createTask({ title: 'Pay rent', dueDate: TODAY });
    const overdue = await laptop.workItems.createTask({ title: 'Fix the tap', dueDate: '2026-12-01' });

    // Act & Assert
    await expect(laptop.workItems.planForToday(today.id)).rejects.toBeInstanceOf(TaskAlreadyDueError);
    await expect(laptop.workItems.planForToday(overdue.id)).rejects.toBeInstanceOf(TaskAlreadyDueError);
    expect((await taskOn(laptop, today.id)).plannedFor).toBeNull();
  });

  it('given a done task, when it is added to today, then it is refused (AF-02)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Done already' });
    await laptop.workItems.completeTask(task.id);

    // Act
    const adding = laptop.workItems.planForToday(task.id);

    // Assert
    await expect(adding).rejects.toBeInstanceOf(TaskDoneError);
  });

  it('given a closed issue, when it is added to today, then it is refused, said of a closed issue, not a done task (AF-02, UC-63)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Act
    const adding = laptop.workItems.planForToday(issue.id);

    // Assert
    await expect(adding).rejects.toBeInstanceOf(TaskDoneError);
    await expect(adding).rejects.toMatchObject({
      code: 'task-done',
      message: 'The issue is closed: only an open issue can be added to today.',
    });
  });

  it('given a done task, when it is added to today, then it is said of a done task', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Done already' });
    await laptop.workItems.completeTask(task.id);

    // Act
    const adding = laptop.workItems.planForToday(task.id);

    // Assert
    await expect(adding).rejects.toMatchObject({
      code: 'task-done',
      message: 'The task is done: only an open task can be added to today.',
    });
  });

  it('given a task planned already, today or on an earlier day, when it is added to today, then it is refused', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Sort the post' });
    await laptop.workItems.planForToday(task.id);

    // Act & Assert
    await expect(laptop.workItems.planForToday(task.id)).rejects.toBeInstanceOf(TaskAlreadyPlannedError);
    clock.advance(DAY);
    await expect(laptop.workItems.planForToday(task.id)).rejects.toBeInstanceOf(TaskAlreadyPlannedError);
    expect((await taskOn(laptop, task.id)).plannedFor).toBe(TODAY);
  });

  it('given a task not planned, when it is removed from today, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Sort the post' });

    // Act
    const removing = laptop.workItems.removeFromToday(task.id);

    // Assert
    await expect(removing).rejects.toBeInstanceOf(TaskNotPlannedError);
  });

  it('given a task in the Trash, when it is added to or removed from today, then there is no such task', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Deleted' });
    await laptop.workItems.deleteTask(task.id);

    // Act & Assert
    await expect(laptop.workItems.planForToday(task.id)).rejects.toBeInstanceOf(TaskNotFoundError);
    await expect(laptop.workItems.removeFromToday(task.id)).rejects.toBeInstanceOf(TaskNotFoundError);
  });

  it('given a planned repeating task, when it is completed, then its next occurrence is not planned and the plan stays with the completed one (UC-36)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water', dueDate: '2026-12-10' });
    await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', interval: 1, intervalUnit: 'weeks' });
    await laptop.workItems.planForToday(task.id);

    // Act
    await laptop.workItems.completeTask(task.id);
    const next = await laptop.workItems.nextOccurrenceOf(task.id);

    // Assert
    expect(next?.plannedFor).toBeNull();
    expect((await taskOn(laptop, task.id)).plannedFor).toBe(TODAY);
  });

  it('given an agent device of the task’s project, when it adds the task to today and removes it, then it may, as it edits its projects’ tasks (§7)', async () => {
    // Arrange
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
    for (const [position, column] of ['To do', 'Done'].entries()) {
      await laptop.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
      });
    }
    const task = await laptop.workItems.createTask({ project: 'work', title: 'Triage' });
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(vault, clock, { agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();

    // Act
    const planned = await agent.workItems.planForToday(task.id);
    const planning = await agent.workItems.plannedBy(TODAY);
    const removed = await agent.workItems.removeFromToday(task.id);

    // Assert
    expect(planned.plannedFor).toBe(TODAY);
    expect(plannedText(planning)).toEqual(['Triage (work)']);
    expect(removed.plannedFor).toBeNull();
  });
});

describe('a plan made on two devices at once (UC-39, FR-SY-06)', () => {
  /** Two full devices holding one task, each changing it offline, then both syncing. */
  async function changedOnBoth(
    setUpTask: (task: Task, on: Device) => Promise<unknown>,
    first: (task: Task, on: Device) => Promise<unknown>,
    second: (task: Task, on: Device) => Promise<unknown>,
  ) {
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    await setUpTask(task, laptop);
    await syncAll(laptop, phone);
    clock.advance(1_000);
    await first(task, laptop);
    clock.advance(1_000);
    await second(task, phone);
    await syncAll(laptop, phone);
    return { laptop, phone, task };
  }

  it('given a task planned on both, when one removes it and the other, offline, edits its title, then both keep both changes', async () => {
    // Arrange & Act
    const { laptop, phone, task } = await changedOnBoth(
      (t, on) => on.workItems.planForToday(t.id),
      (t, on) => on.workItems.removeFromToday(t.id),
      (t, on) => on.workItems.editTask(t.id, { title: 'Paint the hall' }),
    );

    // Assert
    for (const on of [laptop, phone]) {
      expect(await taskOn(on, task.id)).toMatchObject({ title: 'Paint the hall', plannedFor: null });
    }
  });

  it('given a task planned on neither, when both add it to today offline, then both read it planned for today', async () => {
    // Arrange & Act
    const { laptop, phone, task } = await changedOnBoth(
      () => Promise.resolve(),
      (t, on) => on.workItems.planForToday(t.id),
      (t, on) => on.workItems.planForToday(t.id),
    );

    // Assert
    for (const on of [laptop, phone]) {
      expect((await taskOn(on, task.id)).plannedFor).toBe(TODAY);
    }
  });

  it('given a planned task, when one removes it and the other later removes and plans it again offline, then both read the later change', async () => {
    // Arrange & Act
    const { laptop, phone, task } = await changedOnBoth(
      (t, on) => on.workItems.planForToday(t.id),
      (t, on) => on.workItems.removeFromToday(t.id),
      async (t, on) => {
        await on.workItems.removeFromToday(t.id);
        await on.workItems.planForToday(t.id);
      },
    );

    // Assert
    for (const on of [laptop, phone]) {
      expect((await taskOn(on, task.id)).plannedFor).toBe(TODAY);
    }
  });
});

describe('WorkItems.plannedBy (UC-39 step 2, FR-TD-03, BR-22)', () => {
  it('given tasks planned today and on earlier days, when the planned ones are read, then they come by the day planned for, the oldest first, then by title, each with its project', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const plans: [string, string | undefined][] = [
      ['b old', 'home'],
      ['A old', undefined],
    ];
    for (const [title, project] of plans) {
      const task = await laptop.workItems.createTask({ title, ...(project === undefined ? {} : { project }) });
      await laptop.workItems.planForToday(task.id);
    }
    clock.advance(DAY);
    for (const title of ['today b', 'Today a']) {
      const task = await laptop.workItems.createTask({ title });
      await laptop.workItems.planForToday(task.id);
    }

    // Act
    const planned = await laptop.workItems.plannedBy('2026-12-09');

    // Assert
    expect(plannedText(planned)).toEqual([
      'A old (inbox) 2026-12-08',
      'b old (home) 2026-12-08',
      'Today a (inbox)',
      'today b (inbox)',
    ]);
  });

  it('given planned tasks done, in the Trash, or planned for a later day, when the planned ones are read, then none of them comes', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const done = await laptop.workItems.createTask({ title: 'Done' });
    await laptop.workItems.planForToday(done.id);
    await laptop.workItems.completeTask(done.id);
    const deleted = await laptop.workItems.createTask({ title: 'Deleted' });
    await laptop.workItems.planForToday(deleted.id);
    await laptop.workItems.deleteTask(deleted.id);
    clock.advance(DAY);
    const later = await laptop.workItems.createTask({ title: 'Planned tomorrow' });
    await laptop.workItems.planForToday(later.id);

    // Act
    const planned = await laptop.workItems.plannedBy(TODAY);

    // Assert
    expect(planned).toEqual([]);
  });

  it('given a planned task that became due today or overdue, when the planned ones are read, then it is not among them, as the due part lists it', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Pay rent', dueDate: '2026-12-09' });
    await laptop.workItems.planForToday(task.id);
    await laptop.workItems.editTask(task.id, { dueDate: TODAY });

    // Act
    const planned = await laptop.workItems.plannedBy(TODAY);
    const due = await laptop.workItems.dueBy(TODAY);

    // Assert
    expect(planned).toEqual([]);
    expect(due.map(({ task: each }) => each.title)).toEqual(['Pay rent']);
  });

  it('given a planned task done and reopened, when the planned ones are read, then it comes again with its plan', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ title: 'Sort the post' });
    await laptop.workItems.planForToday(task.id);
    await laptop.workItems.completeTask(task.id);
    await laptop.workItems.reopenTask(task.id);

    // Act
    const planned = await laptop.workItems.plannedBy(TODAY);

    // Assert
    expect(plannedText(planned)).toEqual(['Sort the post (inbox)']);
  });
});

describe('WorkItems.suggestedFor (UC-39 step 1: the dashboard’s suggestions)', () => {
  it('given open tasks started and due within 7 days, when the suggestions are read, then the started come first, nearest first, then those due soon, nearest first, each saying why', async () => {
    // Arrange
    const { laptop } = await setUp();
    const tasks: [string, { startDate?: string; dueDate?: string }][] = [
      ['due in a week', { dueDate: '2026-12-15' }],
      ['due in 8 days', { dueDate: '2026-12-16' }],
      ['started last month', { startDate: '2026-11-20' }],
      ['due tomorrow', { dueDate: '2026-12-09' }],
      ['starts today', { startDate: TODAY, dueDate: '2026-12-30' }],
      ['starts tomorrow', { startDate: '2026-12-09', dueDate: '2026-12-11' }],
      ['started yesterday', { startDate: '2026-12-07' }],
      ['no dates', {}],
    ];
    for (const [title, dates] of tasks) {
      await laptop.workItems.createTask({ title, ...dates });
    }

    // Act
    const suggested = await laptop.workItems.suggestedFor(TODAY);

    // Assert
    expect(suggestedText(suggested)).toEqual([
      `starts today: started ${TODAY}`,
      'started yesterday: started 2026-12-07',
      'started last month: started 2026-11-20',
      'due tomorrow: due 2026-12-09',
      'starts tomorrow: due 2026-12-11',
      'due in a week: due 2026-12-15',
    ]);
    expect(suggested[0]?.project).toMatchObject({ key: 'inbox' });
  });

  it('given tasks planned, due today or overdue, done or in the Trash, when the suggestions are read, then none of them comes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const planned = await laptop.workItems.createTask({ title: 'Planned', startDate: '2026-12-01' });
    await laptop.workItems.planForToday(planned.id);
    await laptop.workItems.createTask({ title: 'Due today', startDate: '2026-12-01', dueDate: TODAY });
    await laptop.workItems.createTask({ title: 'Overdue', dueDate: '2026-12-01' });
    const done = await laptop.workItems.createTask({ title: 'Done', dueDate: '2026-12-09' });
    await laptop.workItems.completeTask(done.id);
    const deleted = await laptop.workItems.createTask({ title: 'Deleted', dueDate: '2026-12-09' });
    await laptop.workItems.deleteTask(deleted.id);
    await laptop.workItems.createTask({ title: 'Suggested', dueDate: '2026-12-09' });

    // Act
    const suggested = await laptop.workItems.suggestedFor(TODAY);

    // Assert
    expect(suggestedText(suggested)).toEqual(['Suggested: due 2026-12-09']);
  });

  it('given more than 8 tasks to suggest, when the suggestions are read, then the 8 first come', async () => {
    // Arrange
    const { laptop } = await setUp();
    for (let day = 1; day <= 5; day++) {
      await laptop.workItems.createTask({ title: `started ${String(day)}`, startDate: `2026-12-0${String(day)}` });
      await laptop.workItems.createTask({
        project: 'home',
        title: `due ${String(day)}`,
        dueDate: `2026-12-1${String(day)}`,
      });
    }

    // Act
    const suggested = await laptop.workItems.suggestedFor(TODAY);

    // Assert
    expect(suggested.map(({ task }) => task.title)).toEqual([
      'started 5',
      'started 4',
      'started 3',
      'started 2',
      'started 1',
      'due 1',
      'due 2',
      'due 3',
    ]);
  });

  it('given tasks started on one day and due on one day, when the suggestions are read, then they go by title', async () => {
    // Arrange
    const { laptop } = await setUp();
    for (const title of ['b started', 'A started']) {
      await laptop.workItems.createTask({ title, startDate: '2026-12-01' });
    }
    for (const title of ['b due', 'A due']) {
      await laptop.workItems.createTask({ title, dueDate: '2026-12-10' });
    }

    // Act
    const suggested = await laptop.workItems.suggestedFor(TODAY);

    // Assert
    expect(suggested.map(({ task }) => task.title)).toEqual(['A started', 'b started', 'A due', 'b due']);
  });

  it('given nothing started or due soon, when the suggestions are read, then there are none', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Someday' });

    // Act
    const suggested = await laptop.workItems.suggestedFor(TODAY);

    // Assert
    expect(suggested).toEqual([]);
  });
});

describe('todayOffer (UC-39 step 1, AF-01, AF-02)', () => {
  const open = { done: false, dueDate: null, plannedFor: null } as Pick<Task, 'done' | 'dueDate' | 'plannedFor'>;

  it.each([
    ['an open task due later or never', { ...open, dueDate: '2026-12-09' }, 'add'],
    ['an open task without a due date', open, 'add'],
    ['a task due today', { ...open, dueDate: TODAY }, null],
    ['an overdue task', { ...open, dueDate: '2026-12-01' }, null],
    ['a done task', { ...open, done: true }, null],
    ['a planned task', { ...open, plannedFor: TODAY }, 'remove'],
    ['a task planned on an earlier day', { ...open, plannedFor: '2026-12-01' }, 'remove'],
    ['a planned task due today', { ...open, plannedFor: TODAY, dueDate: TODAY }, 'remove'],
    ['a planned task done', { ...open, plannedFor: TODAY, done: true }, null],
  ] as const)('given %s, when what today offers is asked, then it is %s', (_, task, expected) => {
    // Act
    const offer = todayOffer(task, TODAY);

    // Assert
    expect(offer).toBe(expected);
  });
});
