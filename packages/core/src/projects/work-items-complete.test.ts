import { afterEach, describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { readFieldRecord } from '../sync/field-merge';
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
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  PROJECT_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import type { Recurrence } from './recurrence';
import { WorkItems, type Task } from './work-items';

// UC-36, completing a task (FR-TK-11, FR-TK-15), over real records, keys and sync: a repeating task's next occurrence,
// its due date by each kind of rule, the day every N months keeps, the details it carries, its place in the first
// column; one open occurrence at a time (AF-01) on one device and across two that completed it offline; reopening
// (AF-02); each way a task becomes done, settling excepted; the Trash; and agent devices (§7).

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

const WEEKLY: Recurrence = { kind: 'Schedule', weekdays: ['mon', 'wed'] };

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

/** Each field of the work item `id` with when it was last changed, by field. */
async function fieldsOf(on: Device, id: string): Promise<Record<string, { v: unknown; t: number }>> {
  const item = await on.items.get(id);
  return (item === null ? null : readFieldRecord(item.body))?.fields ?? {};
}

/** The fields of the work item `id` written since `before`, by name. */
async function writtenSince(on: Device, id: string, before: Record<string, { t: number }>): Promise<string[]> {
  const after = await fieldsOf(on, id);
  return Object.keys(after)
    .filter((name) => after[name]?.t !== before[name]?.t)
    .sort();
}

/** The titles of the tasks in each column of the project's board, first column first; a done one marked ✓. */
async function boardOf(on: Device, key = 'home'): Promise<Record<string, string[]>> {
  const board = await on.workItems.taskBoard(key);
  return Object.fromEntries(
    (board?.columns ?? []).map((column) => [
      column.name,
      column.tasks.map((task) => `${task.title}${task.done ? ' ✓' : ''}`),
    ]),
  );
}

async function columnId(on: Device, name: string, key = 'home'): Promise<string> {
  const column = (await on.projects.board(key))?.columns.find((each) => each.name === name);
  if (column === undefined) {
    throw new Error(`no column ${name}`);
  }
  return column.id;
}

/** A task of Home repeating by `rule`, created with `fields`. */
async function repeating(
  on: Device,
  rule: Recurrence,
  fields: Partial<Parameters<WorkItems['createTask']>[0]> = {},
): Promise<Task> {
  const task = await on.workItems.createTask({ project: 'home', title: 'Water the plants', ...fields });
  return on.workItems.setRecurrence(task.id, rule);
}

/** The next occurrence of the task `id`: it must be there. */
async function nextOf(on: Device, id: string): Promise<Task> {
  const next = await on.workItems.nextOccurrenceOf(id);
  if (next === null) {
    throw new Error('no next occurrence');
  }
  return next;
}

/** The open tasks of Home, wherever they are. */
async function openTasks(on: Device, key = 'home'): Promise<Task[]> {
  return (await on.workItems.tasks(key)).filter((task) => !task.done);
}

/** Saves `changes` to the work item `id` at the time `at`, as a merge of two devices' changes, or an older version, could leave it. */
async function forge(on: Device, id: string, changes: Record<string, unknown>, at: number): Promise<void> {
  const item = await on.items.get(id);
  if (item === null) {
    throw new Error('no task');
  }
  await on.engine.save({ ...item, body: changeRecord(item.body, changes, at) });
}

const every = (interval: number, intervalUnit: 'days' | 'weeks' | 'months'): Recurrence => ({
  kind: 'Schedule',
  interval,
  intervalUnit,
});

describe('the next occurrence of a repeating task (UC-36 steps 1 to 3, FR-TK-11, FR-TK-15)', () => {
  it('given a task repeating on Monday and Wednesday, when ticked, then it is done last and its next occurrence is open at the end of the first column, due the next of those days', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });

    // Act
    const done = await laptop.workItems.completeTask(task.id);

    // Assert
    expect(done).toMatchObject({ done: true, dueDate: '2026-12-09' });
    expect(await boardOf(laptop)).toEqual({
      'To do': ['Paint', 'Water the plants'],
      Doing: [],
      Done: ['Water the plants ✓'],
    });
    const next = await nextOf(laptop, task.id);
    expect(next).toMatchObject({
      columnId: await columnId(laptop, 'To do'),
      dueDate: '2026-12-14',
      done: false,
      completedAt: null,
      recurrence: WEEKLY,
    });
    expect(next.id).not.toBe(task.id);
  });

  it("given a task's details, when its next occurrence is made, then it carries them, its subtasks unticked and its start date moved with its due date", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    await laptop.folder.write('Plants.md', new TextEncoder().encode('# Plants'));
    const task = await repeating(laptop, WEEKLY, {
      description: 'The **ferns** first.',
      startDate: '2026-12-07',
      dueDate: '2026-12-09',
      dueTime: '08:30',
      tags: ['garden', 'Weekly'],
      estimate: 2,
      links: ['Plants'],
      subtasks: ['Fill the can', 'Water'],
    });
    await laptop.workItems.setSubtaskDone(task.id, task.subtasks[0]?.id ?? '', true);
    clock.advance(60_000);

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    const next = await nextOf(laptop, task.id);
    expect(next).toMatchObject({
      projectId: task.projectId,
      title: 'Water the plants',
      description: 'The **ferns** first.',
      startDate: '2026-12-12',
      dueDate: '2026-12-14',
      dueTime: '08:30',
      tags: ['garden', 'Weekly'],
      estimate: 2,
      links: [{ noteId: task.links[0]?.noteId, path: 'Plants.md' }],
      recurrence: WEEKLY,
      done: false,
      completedAt: null,
      createdAt: clock.now().getTime(),
    });
    expect(next.subtasks.map(({ text, done }) => ({ text, done }))).toEqual([
      { text: 'Fill the can', done: false },
      { text: 'Water', done: false },
    ]);
  });

  it('given each kind of schedule, when an occurrence due today is ticked, then the next is due the next day the rule allows', async () => {
    // Arrange
    const { laptop } = await setUp();
    const cases: [Recurrence, string][] = [
      [{ kind: 'Schedule', weekdays: ['tue'] }, '2026-12-15'],
      [{ kind: 'Schedule', dayOfMonth: 8 }, '2027-01-08'],
      [every(3, 'days'), '2026-12-11'],
      [every(2, 'weeks'), '2026-12-22'],
      [every(1, 'months'), '2027-01-08'],
    ];
    const tasks = [];
    for (const [rule] of cases) {
      tasks.push(await repeating(laptop, rule, { dueDate: '2026-12-08' }));
    }

    // Act
    for (const task of tasks) {
      await laptop.workItems.completeTask(task.id);
    }

    // Assert
    for (const [index, [, due]] of cases.entries()) {
      expect((await nextOf(laptop, tasks[index]?.id ?? '')).dueDate).toBe(due);
    }
  });

  it('given the 31st of the month, when occurrences are ticked one after another, then each falls on the 31st or a shorter month’s last day (UC-35 AF-03)', async () => {
    // Arrange
    const { laptop } = await setUp();
    let task = await repeating(laptop, { kind: 'Schedule', dayOfMonth: 31 }, { dueDate: '2027-01-31' });
    const dues: string[] = [];

    // Act
    for (let each = 0; each < 3; each++) {
      await laptop.workItems.completeTask(task.id);
      task = await nextOf(laptop, task.id);
      dues.push(task.dueDate ?? '');
    }

    // Assert
    expect(dues).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('given every month from the 31st, when occurrences are ticked one after another, then they keep the 31st, on the last day of a shorter month, never drifting', async () => {
    // Arrange
    const { laptop } = await setUp();
    let task = await repeating(laptop, every(1, 'months'), { dueDate: '2027-01-31' });
    const dues: string[] = [];

    // Act
    for (let each = 0; each < 3; each++) {
      await laptop.workItems.completeTask(task.id);
      task = await nextOf(laptop, task.id);
      dues.push(task.dueDate ?? '');
    }

    // Assert
    expect(dues).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
    expect(task.recurrence).toEqual({ ...every(1, 'months'), anchorDay: 31 });
  });

  it('given after completion, when ticked, then the next is due the completion date on the device’s calendar plus the days', async () => {
    // Arrange
    // 10:00 in UTC on the 8th is the 9th already at UTC+14.
    const { laptop } = await setUp({ timeZone: 'Pacific/Kiritimati' });
    const task = await repeating(
      laptop,
      { kind: 'AfterCompletion', daysAfterCompletion: 3 },
      { dueDate: '2026-12-01' },
    );

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-12');
  });

  it('given an overdue occurrence, when ticked, then its next is not born overdue: today or later, its start date moved as far', async () => {
    // Arrange
    const { laptop } = await setUp();
    const weekly = await repeating(laptop, WEEKLY, { startDate: '2026-11-01', dueDate: '2026-11-02' });
    const daily = await repeating(laptop, every(1, 'days'), { dueDate: '2026-11-02' });

    // Act
    await laptop.workItems.completeTask(weekly.id);
    await laptop.workItems.completeTask(daily.id);

    // Assert
    expect(await nextOf(laptop, weekly.id)).toMatchObject({ startDate: '2026-12-08', dueDate: '2026-12-09' });
    expect((await nextOf(laptop, daily.id)).dueDate).toBe('2026-12-08');
  });

  it('given a repeating task whose due date was cleared, when ticked, then the next counts from the completion date', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY);
    await laptop.workItems.editTask(task.id, { dueDate: null });

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-09');
  });

  it('given a task that does not repeat, when ticked, then nothing more is made', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', dueDate: '2026-12-09' });

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await boardOf(laptop)).toEqual({ 'To do': [], Doing: [], Done: ['Paint ✓'] });
    expect(await laptop.workItems.nextOccurrenceOf(task.id)).toBeNull();
  });
});

describe('the day every N months keeps (UC-35 for UC-36)', () => {
  it('given every N months, when the rule is saved, then it keeps the day of the due date, the first one set included', async () => {
    // Arrange
    const { laptop } = await setUp();
    const due = await laptop.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: '2027-01-31' });
    const undated = await laptop.workItems.createTask({ project: 'home', title: 'Back up' });

    // Act
    const kept = await laptop.workItems.setRecurrence(due.id, every(2, 'months'));
    const first = await laptop.workItems.setRecurrence(undated.id, every(1, 'months'));

    // Assert
    expect(kept.recurrence).toEqual({ ...every(2, 'months'), anchorDay: 31 });
    expect(first).toMatchObject({ dueDate: '2026-12-08', recurrence: { ...every(1, 'months'), anchorDay: 8 } });
  });

  it('given every N months, when the User changes the due date, then the rule keeps the new day; another rule is not written', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const monthly = await repeating(laptop, every(1, 'months'), { dueDate: '2026-12-10' });
    const weekly = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    clock.advance(60_000);
    const before = { monthly: await fieldsOf(laptop, monthly.id), weekly: await fieldsOf(laptop, weekly.id) };

    // Act
    const moved = await laptop.workItems.editTask(monthly.id, { dueDate: '2027-01-31' });
    await laptop.workItems.editTask(weekly.id, { dueDate: '2026-12-14' });

    // Assert
    expect(moved.recurrence).toEqual({ ...every(1, 'months'), anchorDay: 31 });
    // The day the rule gives the occurrence is its new due date (UC-42 AF-02): the series moved.
    expect(await writtenSince(laptop, monthly.id, before.monthly)).toEqual(['dueDate', 'recurrence', 'scheduledFor']);
    expect(await writtenSince(laptop, weekly.id, before.weekly)).toEqual(['dueDate', 'scheduledFor']);
  });

  it('given every N months saved without the day it keeps (UC-35), when ticked, then the next keeps the due date’s day from then on', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    let task = await repeating(laptop, every(1, 'months'), { dueDate: '2027-01-31' });
    await forge(laptop, task.id, { recurrence: every(1, 'months') }, clock.now().getTime() + 1);
    const dues: string[] = [];

    // Act
    for (let each = 0; each < 2; each++) {
      await laptop.workItems.completeTask(task.id);
      task = await nextOf(laptop, task.id);
      dues.push(task.dueDate ?? '');
    }

    // Assert
    expect(dues).toEqual(['2027-02-28', '2027-03-31']);
  });
});

describe('one open occurrence at a time (UC-36 AF-01)', () => {
  it('given a completed occurrence reopened, when ticked again, then no second next occurrence is made, and the next stays as it is', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    await laptop.workItems.completeTask(task.id);
    const next = await nextOf(laptop, task.id);
    const made = await laptop.items.get(next.id);
    clock.advance(60_000);
    await laptop.workItems.reopenTask(task.id);

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await boardOf(laptop)).toEqual({ 'To do': ['Water the plants'], Doing: [], Done: ['Water the plants ✓'] });
    expect((await laptop.items.get(next.id))?.body).toEqual(made?.body);
  });

  it('given its next occurrence deleted to the Trash, when the occurrence is reopened and ticked again, then it is not made again', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    await laptop.workItems.completeTask(task.id);
    await laptop.workItems.deleteTask((await nextOf(laptop, task.id)).id);
    await laptop.workItems.reopenTask(task.id);

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await boardOf(laptop)).toEqual({ 'To do': [], Doing: [], Done: ['Water the plants ✓'] });
    expect(await laptop.workItems.nextOccurrenceOf(task.id)).toBeNull();
  });

  it('given its next occurrence deleted to the Trash on one device, when another device that never saw it ticks the occurrence offline and they sync, then it stays in the Trash', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    await syncAll(laptop, phone);
    await laptop.workItems.completeTask(task.id);
    clock.advance(60_000);
    const next = await nextOf(laptop, task.id);
    const { trashedAt } = await laptop.workItems.deleteTask(next.id);
    await laptop.engine.sync();
    clock.advance(60_000);

    // Act
    await phone.workItems.completeTask(task.id);
    await syncAll(phone, laptop);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on)).toEqual({ 'To do': [], Doing: [], Done: ['Water the plants ✓'] });
      expect((await on.items.get(next.id))?.trashedAt).toEqual(trashedAt);
      expect(on.engine.state.rejected).toBe(0);
    }
  });

  it('given two devices ticking one occurrence before they sync, when both sync, then each holds one next occurrence, the same, nothing rejected', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09', subtasks: ['Fill the can'] });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.completeTask(task.id);
    clock.advance(60_000);
    await phone.workItems.completeTask(task.id);
    clock.advance(60_000);
    await syncAll(laptop, phone);

    // Assert
    const next = await nextOf(laptop, task.id);
    expect(await nextOf(phone, task.id)).toEqual(next);
    for (const on of [laptop, phone]) {
      expect(await boardOf(on)).toEqual({ 'To do': ['Water the plants'], Doing: [], Done: ['Water the plants ✓'] });
      expect(on.engine.state.rejected).toBe(0);
    }
    expect(next).toMatchObject({ dueDate: '2026-12-14', subtasks: [{ text: 'Fill the can', done: false }] });
  });

  it('given the next occurrence changed on one device, when another makes it later offline and they sync, then the change is kept', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    await syncAll(laptop, phone);
    await laptop.workItems.completeTask(task.id);
    clock.advance(60_000);
    await laptop.workItems.editTask((await nextOf(laptop, task.id)).id, { title: 'Water the ferns' });
    clock.advance(60_000);

    // Act
    await phone.workItems.completeTask(task.id);
    await syncAll(phone, laptop);

    // Assert
    for (const on of [laptop, phone]) {
      expect((await nextOf(on, task.id)).title).toBe('Water the ferns');
      expect(await openTasks(on)).toHaveLength(1);
    }
  });

  it('given a next occurrence another device made and synced, when this device ticks the occurrence, then it makes none', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    await laptop.workItems.completeTask(task.id);
    await syncAll(laptop, phone);
    await phone.workItems.reopenTask(task.id);
    const made = await phone.items.get((await nextOf(phone, task.id)).id);

    // Act
    await phone.workItems.completeTask(task.id);

    // Assert
    expect(await boardOf(phone)).toEqual({ 'To do': ['Water the plants'], Doing: [], Done: ['Water the plants ✓'] });
    expect((await phone.items.get(made?.itemId ?? ''))?.body).toEqual(made?.body);
  });
});

describe('a completed occurrence reopened (UC-36 AF-02)', () => {
  it('given a completed occurrence, when reopened, then it is open in the first column and the next occurrence stays', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    await laptop.workItems.completeTask(task.id);
    const next = await nextOf(laptop, task.id);

    // Act
    const reopened = await laptop.workItems.reopenTask(task.id);

    // Assert
    expect(reopened).toMatchObject({ done: false, dueDate: '2026-12-09', recurrence: WEEKLY });
    expect(await laptop.workItems.task(next.id)).toEqual(next);
    expect(await boardOf(laptop)).toEqual({ 'To do': ['Water the plants', 'Water the plants'], Doing: [], Done: [] });
  });
});

describe('each way a repeating task becomes done (UC-34 AF-03)', () => {
  it('given a repeating task, when moved into the last column, then its next occurrence is made', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });

    // Act
    await laptop.workItems.moveTask(task.id, { column: await columnId(laptop, 'Done') });

    // Assert
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-14');
  });

  it('given a repeating task in a column, when that column is moved to the end, then its next occurrence is made', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    const doing = await columnId(laptop, 'Doing');
    await laptop.workItems.moveTask(task.id, { column: doing });

    // Act
    await laptop.projects.moveColumn('home', doing, 2);

    // Assert
    expect(await boardOf(laptop)).toEqual({ 'To do': ['Water the plants'], Done: [], Doing: ['Water the plants ✓'] });
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-14');
  });

  it('given a repeating task in a column removed, when its tasks go to the last column, then its next occurrence is made', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    const doing = await columnId(laptop, 'Doing');
    await laptop.workItems.moveTask(task.id, { column: doing });

    // Act
    await laptop.projects.removeColumn('home', doing, { moveTo: await columnId(laptop, 'Done') });

    // Assert
    expect(await boardOf(laptop)).toEqual({ 'To do': ['Water the plants'], Done: ['Water the plants ✓'] });
  });

  it('given a repeating task whose done state is settled back to its column, when settled, then no occurrence is made: settling is no completion', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await repeating(laptop, WEEKLY, { dueDate: '2026-12-09' });
    const done = await columnId(laptop, 'Done');
    await forge(laptop, task.id, { column: done, completedAt: null }, clock.now().getTime() + 1);
    clock.advance(60_000);

    // Act
    const settled = await laptop.projects.settle();

    // Assert
    expect(settled).toBe(1);
    expect(await boardOf(laptop)).toEqual({ 'To do': [], Doing: [], Done: ['Water the plants ✓'] });
    expect(await laptop.workItems.nextOccurrenceOf(task.id)).toBeNull();
  });
});

describe('a repeating task completed on an agent device (UC-36 actors, the System Requirements Document §7)', () => {
  /** The laptop with the project Work under the project key A, a repeating task linked to a note in it, and an agent device of Work. */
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
    for (const [position, column] of ['To do', 'Done'].entries()) {
      await laptop.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
      });
    }
    await laptop.folder.write('Plan.md', new TextEncoder().encode('# Plan'));
    const created = await laptop.workItems.createTask({
      project: 'work',
      title: 'Triage',
      dueDate: '2026-12-11',
      links: ['Plan'],
    });
    const task = await laptop.workItems.setRecurrence(created.id, { kind: 'Schedule', weekdays: ['fri'] });
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(vault, clock, { agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();
    return { clock, laptop, agent, task };
  }

  it('given an agent device, when it ticks a repeating task of its project, then the next occurrence is made there, and a full device accepts it', async () => {
    // Arrange
    const { laptop, agent, task } = await withAgent();

    // Act
    await agent.workItems.completeTask(task.id);
    await syncAll(agent, laptop);

    // Assert
    const next = await nextOf(laptop, task.id);
    expect(next).toMatchObject({ projectId: task.projectId, dueDate: '2026-12-18', done: false, links: [] });
    expect(await nextOf(agent, task.id)).toEqual({ ...next, links: [] });
    expect(laptop.engine.state.rejected).toBe(0);
  });

  it('given an agent device and a full device ticking one occurrence offline, when both sync, then one next occurrence keeps the full device’s links', async () => {
    // Arrange
    const { clock, laptop, agent, task } = await withAgent();

    // Act
    await laptop.workItems.completeTask(task.id);
    clock.advance(60_000);
    await agent.workItems.completeTask(task.id);
    await syncAll(agent, laptop);

    // Assert
    expect(await openTasks(laptop, 'work')).toHaveLength(1);
    expect(await openTasks(agent, 'work')).toHaveLength(1);
    expect((await nextOf(laptop, task.id)).links).toEqual(task.links);
    expect(laptop.engine.state.rejected).toBe(0);
  });
});
