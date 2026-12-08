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
import {
  IssueCannotRepeatError,
  RecurrenceIntervalInvalidError,
  RecurrenceWeekdayRequiredError,
  type Recurrence,
} from './recurrence';
import { TaskFieldError, TaskNotFoundError } from './task-fields';
import { WorkItems, type Task } from './work-items';

// UC-35, making a task repeat (FR-TK-13, FR-TK-14, FR-TK-16), over real records, keys and sync: a rule set and its first
// due date (step 3), the refusals (AF-01), stopping it (AF-02), two devices' rules merged as one field, agent devices
// (§7), and the seam UC-36 completes.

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

async function taskOn(on: Device, id: string): Promise<Task> {
  const task = await on.workItems.task(id);
  if (task === null) {
    throw new Error('no task');
  }
  return task;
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

function refusal(error: unknown): TaskFieldError {
  if (error instanceof TaskFieldError) {
    return error;
  }
  throw new Error('not refused');
}

describe('a task made to repeat (UC-35 steps 1 to 3, FR-TK-13, FR-TK-14)', () => {
  it('given a task without a due date, when it repeats on Monday and Wednesday, then it is due the first of them from today', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    clock.advance(60_000);

    // Act
    const repeating = await laptop.workItems.setRecurrence(task.id, WEEKLY);

    // Assert
    expect(repeating.recurrence).toEqual(WEEKLY);
    expect(repeating.dueDate).toBe('2026-12-09');
    expect(await taskOn(laptop, task.id)).toEqual(repeating);
  });

  it('given today is a day of the rule, when the task repeats, then it is due today', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Take out the bins' });

    // Act
    const repeating = await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', weekdays: ['tue'] });

    // Assert
    expect(repeating.dueDate).toBe('2026-12-08');
  });

  it('given a day of the month past this month, when the task repeats, then it is due that day next month', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Pay the rent' });

    // Act
    const repeating = await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', dayOfMonth: 5 });

    // Assert
    expect(repeating.dueDate).toBe('2027-01-05');
  });

  it('given every N or after completion, when a task without a due date repeats, then it is due today', async () => {
    // Arrange
    const { laptop } = await setUp();
    const one = await laptop.workItems.createTask({ project: 'home', title: 'Back up the photos' });
    const other = await laptop.workItems.createTask({ project: 'home', title: 'Descale the kettle' });

    // Act
    const every = await laptop.workItems.setRecurrence(one.id, {
      kind: 'Schedule',
      interval: 2,
      intervalUnit: 'weeks',
    });
    const after = await laptop.workItems.setRecurrence(other.id, { kind: 'AfterCompletion', daysAfterCompletion: 30 });

    // Assert
    expect(every.dueDate).toBe('2026-12-08');
    expect(after.dueDate).toBe('2026-12-08');
  });

  it('given a task with a due date and time, when it repeats, then it keeps them, and only its rule is written', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Water the plants',
      dueDate: '2026-12-18',
      dueTime: '08:30',
    });
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    const repeating = await laptop.workItems.setRecurrence(task.id, WEEKLY);

    // Assert
    expect(repeating).toMatchObject({ dueDate: '2026-12-18', dueTime: '08:30', recurrence: WEEKLY });
    expect(await writtenSince(laptop, task.id, before)).toEqual(['recurrence']);
  });

  it('given a task without a due date, when it repeats, then only its rule and its due date are written', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    await laptop.workItems.setRecurrence(task.id, WEEKLY);

    // Assert
    expect(await writtenSince(laptop, task.id, before)).toEqual(['dueDate', 'recurrence']);
  });

  it('given a start date after today and no due date, when the task repeats, then its first due date is from the start (FR-TK-03)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Water the plants',
      startDate: '2026-12-17',
    });

    // Act
    const weekly = await laptop.workItems.setRecurrence(task.id, WEEKLY);

    // Assert
    expect(weekly).toMatchObject({ startDate: '2026-12-17', dueDate: '2026-12-21' });
  });

  it("given the device's calendar already on the next day, when a task repeats, then its first due date is by that calendar", async () => {
    // Arrange: 10:00 in UTC is 19:00 in Tokyo; at 20:00 in UTC, Tokyo is on Wednesday 9 December.
    const { clock, laptop } = await setUp({ timeZone: 'Asia/Tokyo' });
    clock.set(new Date('2026-12-08T20:00:00.000Z'));
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });

    // Act
    const repeating = await laptop.workItems.setRecurrence(task.id, {
      kind: 'Schedule',
      interval: 1,
      intervalUnit: 'days',
    });

    // Assert
    expect(repeating.dueDate).toBe('2026-12-09');
  });

  it('given a repeating task, when another rule is set, then it takes the new rule and keeps its due date', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    await laptop.workItems.setRecurrence(task.id, WEEKLY);
    clock.advance(86_400_000);

    // Act
    const changed = await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', dayOfMonth: 31 });

    // Assert
    expect(changed).toMatchObject({ dueDate: '2026-12-09', recurrence: { kind: 'Schedule', dayOfMonth: 31 } });
  });

  it('given the rule the task has, when set again in another order, then nothing is saved', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    await laptop.workItems.setRecurrence(task.id, WEEKLY);
    clock.advance(60_000);
    const before = await laptop.items.get(task.id);

    // Act
    await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', weekdays: ['wed', 'mon'] });

    // Assert
    expect((await laptop.items.get(task.id))?.body).toEqual(before?.body);
  });

  it('given a task, when it repeats, then the board and the list show its rule', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });

    // Act
    await laptop.workItems.setRecurrence(task.id, WEEKLY);

    // Assert
    const board = await laptop.workItems.taskBoard('home');
    expect(board?.columns[0]?.tasks[0]?.recurrence).toEqual(WEEKLY);
    expect((await laptop.workItems.tasks('home'))[0]?.recurrence).toEqual(WEEKLY);
  });

  it('given a new task, when created, then it does not repeat', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });

    // Assert
    expect(task.recurrence).toBeNull();
  });
});

describe('a rule refused (UC-35 AF-01)', () => {
  it.each<[string, Recurrence, new () => TaskFieldError]>([
    ['no day of the week', { kind: 'Schedule', weekdays: [] }, RecurrenceWeekdayRequiredError],
    ['an interval below 1', { kind: 'Schedule', interval: 0, intervalUnit: 'days' }, RecurrenceIntervalInvalidError],
  ])(
    'given %s, when set, then it is refused under the repeat, saying why, and nothing is saved',
    async (_, rule, refused) => {
      // Arrange
      const { laptop } = await setUp();
      const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
      const before = await laptop.items.get(task.id);

      // Act
      const error = refusal(await laptop.workItems.setRecurrence(task.id, rule).catch((caught: unknown) => caught));

      // Assert
      expect(error).toBeInstanceOf(refused);
      expect(error.field).toBe('recurrence');
      expect((await laptop.items.get(task.id))?.body).toEqual(before?.body);
    },
  );

  it('given no such task, when a rule is set, then it is refused as not found', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act & Assert
    await expect(laptop.workItems.setRecurrence(crypto.randomUUID(), WEEKLY)).rejects.toBeInstanceOf(TaskNotFoundError);
  });

  it('given an issue, when a rule is set, then it is refused: an issue never repeats (FR-IS-02)', async () => {
    // Arrange: issues come with UC-61; one written as a device of then would write it.
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Crash on start' });
    const item = await laptop.items.get(task.id);
    if (item === null) {
      throw new Error('no item');
    }
    await laptop.engine.save({ ...item, body: changeRecord(item.body, { kind: 'Issue' }, START.getTime() + 1) });
    const before = await laptop.items.get(task.id);

    // Act & Assert
    await expect(laptop.workItems.setRecurrence(task.id, WEEKLY)).rejects.toBeInstanceOf(IssueCannotRepeatError);
    expect((await laptop.items.get(task.id))?.body).toEqual(before?.body);
  });
});

describe('a repeat stopped (UC-35 AF-02, FR-TK-16)', () => {
  it('given a repeating task, when stopped, then it does not repeat, and it, its due date and the rest stay', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants', tags: ['home'] });
    const repeating = await laptop.workItems.setRecurrence(task.id, WEEKLY);
    clock.advance(60_000);
    const before = await fieldsOf(laptop, task.id);

    // Act
    const stopped = await laptop.workItems.setRecurrence(task.id, null);

    // Assert
    expect(stopped).toEqual({ ...repeating, recurrence: null });
    expect(await writtenSince(laptop, task.id, before)).toEqual(['recurrence']);
  });

  it('given a task that does not repeat, when stopped, then nothing is saved', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    const before = await laptop.items.get(task.id);

    // Act
    const stopped = await laptop.workItems.setRecurrence(task.id, null);

    // Assert
    expect(stopped.recurrence).toBeNull();
    expect((await laptop.items.get(task.id))?.body).toEqual(before?.body);
  });
});

describe('a repeat on two devices (FR-SY-06)', () => {
  it('given a rule set on one device, when the other syncs, then it shows the rule and its due date; stopped there, the first shows it stopped', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.setRecurrence(task.id, WEEKLY);
    await syncAll(laptop, phone);
    const seen = await taskOn(phone, task.id);
    clock.advance(60_000);
    await phone.workItems.setRecurrence(task.id, null);
    await syncAll(phone, laptop);

    // Assert
    expect(seen).toMatchObject({ recurrence: WEEKLY, dueDate: '2026-12-09' });
    expect(await taskOn(laptop, task.id)).toMatchObject({ recurrence: null, dueDate: '2026-12-09' });
  });

  it('given two rules set on two devices before they sync, when both sync, then the later rule wins whole on both', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    await syncAll(laptop, phone);

    // Act
    await laptop.workItems.setRecurrence(task.id, WEEKLY);
    clock.advance(60_000);
    await phone.workItems.setRecurrence(task.id, { kind: 'Schedule', interval: 3, intervalUnit: 'days' });
    await syncAll(laptop, phone);

    // Assert
    const expected = { kind: 'Schedule', interval: 3, intervalUnit: 'days' };
    expect((await taskOn(laptop, task.id)).recurrence).toEqual(expected);
    expect((await taskOn(phone, task.id)).recurrence).toEqual(expected);
  });
});

describe('a repeat set on an agent device (UC-33 AF-03, the System Requirements Document §7)', () => {
  it('given an agent device, when it makes a task of its project repeat, then a full device shows the rule, nothing rejected', async () => {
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
    await agent.workItems.setRecurrence(task.id, { kind: 'Schedule', weekdays: ['fri'] });
    await syncAll(agent, laptop);

    // Assert
    expect(await taskOn(laptop, task.id)).toMatchObject({
      recurrence: { kind: 'Schedule', weekdays: ['fri'] },
      dueDate: '2026-12-11',
    });
    expect(laptop.engine.state.rejected).toBe(0);
  });
});

describe('a repeating task completed (UC-34 AF-03: its next occurrence comes with UC-36)', () => {
  it('given a repeating task, when ticked, then it is done and keeps its rule; no occurrence is made yet', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water the plants' });
    await laptop.workItems.setRecurrence(task.id, WEEKLY);

    // Act
    const done = await laptop.workItems.completeTask(task.id);

    // Assert
    expect(done).toMatchObject({ done: true, recurrence: WEEKLY });
    expect(await laptop.workItems.tasks('home')).toHaveLength(1);
  });
});
