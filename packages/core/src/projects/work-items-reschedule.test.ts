import { afterEach, describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { readFieldRecord, writeFieldRecord } from '../sync/field-merge';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { Projects } from './projects';
import type { Recurrence } from './recurrence';
import { TaskDateInvalidError, TaskNotDueError, TaskNotFoundError } from './task-fields';
import { WorkItems, type Task } from './work-items';

// UC-42, rescheduling a work item on the calendar (FR-CA-07, BR-24), over real records, keys and sync: its due date
// moved to another day, its time kept and its start date moved as far (main flow); a repeating task's occurrence moved
// alone, its rule unchanged, its next occurrence keeping to the schedule (AF-02); the form's change of the due date,
// which moves the series; older records; and two devices.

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

/** Tuesday 8 December 2026, mid-morning in UTC; 2026-12-07 is a Monday. */
const START = new Date('2026-12-08T10:00:00.000Z');

/** A laptop with the Inbox and the project Home, whose board is To do, Doing and Done. */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(START);
  const laptop = await device(vault, clock);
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

/** The day the rule gave the occurrence `id`, as its record keeps it; null when none. */
async function scheduledFor(on: Device, id: string): Promise<unknown> {
  return (await fieldsOf(on, id)).scheduledFor?.v ?? null;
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

/** Takes the field `name` out of the work item `id`'s record, as a version before it was written would have left it. */
async function withoutField(on: Device, id: string, name: string): Promise<void> {
  const item = await on.items.get(id);
  const record = item === null ? null : readFieldRecord(item.body);
  if (item === null || record === null) {
    throw new Error('no task');
  }
  const fields = Object.fromEntries(Object.entries(record.fields).filter(([field]) => field !== name));
  await on.engine.save({ ...item, body: writeFieldRecord({ ...record, fields }) });
}

const every = (interval: number, intervalUnit: 'days' | 'weeks' | 'months'): Recurrence => ({
  kind: 'Schedule',
  interval,
  intervalUnit,
});

const MONDAYS: Recurrence = { kind: 'Schedule', weekdays: ['mon'] };

describe('a work item moved to another day (UC-42 main flow, FR-CA-07)', () => {
  it('given a task due at a time, when moved to another day, then it is due that day at the same time, and only its due date is written', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Pay rent',
      dueDate: '2026-12-09',
      dueTime: '18:30',
    });
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    const moved = await laptop.workItems.rescheduleTask(task.id, '2026-12-10');

    // Assert
    expect(moved).toMatchObject({ id: task.id, dueDate: '2026-12-10', dueTime: '18:30', startDate: null });
    expect(await writtenSince(laptop, task.id, before)).toEqual(['dueDate']);
    expect((await laptop.workItems.dueBetween('2026-12-10', '2026-12-10')).map(({ task: each }) => each.title)).toEqual(
      ['Pay rent'],
    );
    expect(await laptop.workItems.dueBetween('2026-12-09', '2026-12-09')).toEqual([]);
  });

  it('given a start date, when moved, then the start moves by as many days, keeping the span, written with the due date', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Paint the hall',
      startDate: '2026-12-07',
      dueDate: '2026-12-09',
    });
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    const later = await laptop.workItems.rescheduleTask(task.id, '2026-12-16');
    const earlier = await laptop.workItems.rescheduleTask(task.id, '2026-12-01');

    // Assert
    expect(later).toMatchObject({ startDate: '2026-12-14', dueDate: '2026-12-16' });
    expect(earlier).toMatchObject({ startDate: '2026-11-29', dueDate: '2026-12-01' });
    expect(await writtenSince(laptop, task.id, before)).toEqual(['dueDate', 'startDate']);
  });

  it('given a task moved to the day it is due, when moved, then nothing is saved', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: '2026-12-09' });
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    const same = await laptop.workItems.rescheduleTask(task.id, '2026-12-09');

    // Assert
    expect(same.dueDate).toBe('2026-12-09');
    expect(await writtenSince(laptop, task.id, before)).toEqual([]);
  });

  it('given a done task, when moved, then it is due that day and stays done', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: '2026-12-07' });
    await laptop.workItems.completeTask(task.id);

    // Act
    const moved = await laptop.workItems.rescheduleTask(task.id, '2026-12-08');

    // Assert
    expect(moved).toMatchObject({ dueDate: '2026-12-08', done: true });
  });

  it('given a task without a due date, a day that is not one, or no such task, when moved, then it is refused and nothing changes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const undated = await laptop.workItems.createTask({ project: 'home', title: 'Someday' });
    const dated = await laptop.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: '2026-12-09' });

    // Act
    const refusals = await Promise.all([
      laptop.workItems.rescheduleTask(undated.id, '2026-12-10').catch((error: unknown) => error),
      laptop.workItems.rescheduleTask(dated.id, '2026-12-32').catch((error: unknown) => error),
      laptop.workItems.rescheduleTask(dated.id, 'tomorrow').catch((error: unknown) => error),
      laptop.workItems
        .rescheduleTask('00000000-0000-4000-8000-000000000000', '2026-12-10')
        .catch((error: unknown) => error),
    ]);

    // Assert
    expect(refusals[0]).toBeInstanceOf(TaskNotDueError);
    expect(refusals[1]).toBeInstanceOf(TaskDateInvalidError);
    expect(refusals[2]).toBeInstanceOf(TaskDateInvalidError);
    expect(refusals[3]).toBeInstanceOf(TaskNotFoundError);
    expect((await laptop.workItems.task(dated.id))?.dueDate).toBe('2026-12-09');
    expect((await laptop.workItems.task(undated.id))?.dueDate).toBeNull();
  });
});

describe('an occurrence of a repeating task moved (UC-42 AF-02)', () => {
  it('given every 3 days, when an occurrence is moved a day later, then only it moves, its rule unchanged, and its next stays on the 3-day grid', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-08', dueTime: '07:00' });
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    const moved = await laptop.workItems.rescheduleTask(task.id, '2026-12-09');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(moved).toMatchObject({ dueDate: '2026-12-09', dueTime: '07:00', recurrence: every(3, 'days') });
    expect(await writtenSince(laptop, task.id, before)).toEqual(expect.arrayContaining(['dueDate', 'scheduledFor']));
    expect(await writtenSince(laptop, task.id, before)).not.toContain('recurrence');
    expect(await scheduledFor(laptop, task.id)).toBe('2026-12-08');
    const next = await nextOf(laptop, task.id);
    expect(next).toMatchObject({ dueDate: '2026-12-11', dueTime: '07:00' });
    expect(await scheduledFor(laptop, next.id)).toBe('2026-12-11');
  });

  it('given a Monday task moved to Wednesday, when completed, then its next occurrence comes back on the next Monday', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, MONDAYS, { dueDate: '2026-12-07' });

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-14');
  });

  it('given an occurrence moved twice, when completed, then its next counts from the day the rule gave it, not the first move', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-08' });

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');
    await laptop.workItems.rescheduleTask(task.id, '2026-12-10');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await scheduledFor(laptop, task.id)).toBe('2026-12-08');
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-11');
  });

  it('given every month keeping the 31st, when an occurrence is moved, then the day kept does not change, and its next falls on the 31st or the last day', async () => {
    // Arrange
    const { laptop } = await setUp();
    let task = await repeating(laptop, every(1, 'months'), { dueDate: '2026-12-31' });
    await laptop.workItems.completeTask(task.id);
    task = await nextOf(laptop, task.id);

    // Act
    const moved = await laptop.workItems.rescheduleTask(task.id, '2027-02-02');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(task.dueDate).toBe('2027-01-31');
    expect(moved.recurrence).toEqual({ ...every(1, 'months'), anchorDay: 31 });
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2027-02-28');
  });

  it('given after completion, when a moved occurrence is completed, then its next is the completion date plus the days', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(
      laptop,
      { kind: 'AfterCompletion', daysAfterCompletion: 3 },
      { dueDate: '2026-12-06' },
    );

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-10');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-11');
  });

  it('given a start date, when an occurrence is moved and completed, then its next keeps the span from the start to the due date', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, every(7, 'days'), { startDate: '2026-12-06', dueDate: '2026-12-08' });

    // Act
    const moved = await laptop.workItems.rescheduleTask(task.id, '2026-12-10');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(moved).toMatchObject({ startDate: '2026-12-08', dueDate: '2026-12-10' });
    expect(await nextOf(laptop, task.id)).toMatchObject({ startDate: '2026-12-13', dueDate: '2026-12-15' });
  });

  it('given an occurrence written before occurrences remembered their day, when moved, then it remembers the day it was due, and completed keeps to it', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    let task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-05' });
    await laptop.workItems.completeTask(task.id);
    task = await nextOf(laptop, task.id);
    await withoutField(laptop, task.id, 'scheduledFor');
    clock.advance(60_000);

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(task.dueDate).toBe('2026-12-08');
    expect(await scheduledFor(laptop, task.id)).toBe('2026-12-08');
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-11');
  });

  it('given an occurrence never moved, when completed, then its next counts from its due date, as before', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-09' });

    // Act
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await scheduledFor(laptop, task.id)).toBeNull();
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-12');
  });
});

describe('the due date changed in the form, or the rule changed, after a move (UC-42 AF-02 with UC-33 and UC-35)', () => {
  it('given a moved occurrence, when its due date is changed in the form, then the series moves: the day kept follows and its next counts from there', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-08' });
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');

    // Act
    await laptop.workItems.editTask(task.id, { dueDate: '2026-12-10' });
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await scheduledFor(laptop, task.id)).toBe('2026-12-10');
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-13');
  });

  it('given every N months, when the due date is changed in the form, then the day kept follows it, unlike a move', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, every(1, 'months'), { dueDate: '2026-12-10' });

    // Act
    const moved = await laptop.workItems.rescheduleTask(task.id, '2026-12-12');
    const edited = await laptop.workItems.editTask(task.id, { dueDate: '2026-12-15' });

    // Assert
    expect(moved.recurrence).toEqual({ ...every(1, 'months'), anchorDay: 10 });
    expect(edited.recurrence).toEqual({ ...every(1, 'months'), anchorDay: 15 });
  });

  it('given a moved occurrence, when another rule is set, then the rule counts from its due date', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-08' });
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');

    // Act
    await laptop.workItems.setRecurrence(task.id, every(2, 'days'));
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await scheduledFor(laptop, task.id)).toBeNull();
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-11');
  });
});

describe('a work item moved on two devices (UC-42 with FR-SY-06)', () => {
  it('given a task moved on one device, when the other syncs, then it shows it on the new day at the same time', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Pay rent',
      dueDate: '2026-12-09',
      dueTime: '18:30',
    });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-11');
    await syncAll(laptop, phone);

    // Assert
    const shown = await phone.workItems.dueBetween('2026-12-07', '2026-12-13');
    expect(shown.map(({ task: each }) => [each.title, each.dueDate, each.dueTime])).toEqual([
      ['Pay rent', '2026-12-11', '18:30'],
    ]);
  });

  it('given a task moved on one device and renamed on the other before they sync, when both sync, then both keep both changes', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Pay rent', dueDate: '2026-12-09' });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-11');
    clock.advance(60_000);
    await phone.workItems.editTask(task.id, { title: 'Pay the rent' });
    await syncAll(laptop, phone);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await on.workItems.task(task.id)).toMatchObject({ title: 'Pay the rent', dueDate: '2026-12-11' });
      expect(on.engine.state.rejected).toBe(0);
    }
  });

  it('given an occurrence moved to two days on two devices before they sync, when both sync, then the later move wins whole', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, every(3, 'days'), { startDate: '2026-12-07', dueDate: '2026-12-08' });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-10');
    clock.advance(60_000);
    await phone.workItems.rescheduleTask(task.id, '2026-12-09');
    await syncAll(laptop, phone);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await on.workItems.task(task.id)).toMatchObject({ startDate: '2026-12-08', dueDate: '2026-12-09' });
      expect(await scheduledFor(on, task.id)).toBe('2026-12-08');
    }
  });

  it('given an occurrence moved on one device and its series moved in the form later on the other, when both sync, then the series move wins', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, every(3, 'days'), { dueDate: '2026-12-08' });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');
    clock.advance(60_000);
    await phone.workItems.editTask(task.id, { dueDate: '2026-12-10' });
    await syncAll(laptop, phone);
    await laptop.workItems.completeTask(task.id);

    // Assert
    expect(await scheduledFor(laptop, task.id)).toBe('2026-12-10');
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-13');
  });

  it('given an occurrence moved on one device, when the other completes it after syncing, then its next occurrence keeps to the schedule there', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await repeating(laptop, MONDAYS, { dueDate: '2026-12-07' });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.rescheduleTask(task.id, '2026-12-09');
    await syncAll(laptop, phone);
    await phone.workItems.completeTask(task.id);
    await syncAll(phone, laptop);

    // Assert
    expect((await nextOf(laptop, task.id)).dueDate).toBe('2026-12-14');
  });
});
