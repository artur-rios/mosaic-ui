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
import { WorkItems, type DatedTask } from './work-items';

// UC-40 (FR-CA-06, BR-24): every work item with a due date shows on the calendar on that date, from every project, the
// Inbox included, done ones too, so the calendar shows what happened; those in the Trash, alone or with their project,
// and those without a due date do not. A due date is a day of the calendar in no time zone: it is that day wherever
// the device is.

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

/** A laptop with the Inbox and the project Home, whose board is To do, Doing and Done. */
async function setUp({ timeZone }: { timeZone?: string } = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(START);
  const laptop = await device(vault, clock, timeZone === undefined ? {} : { timeZone });
  await laptop.inbox.ensure();
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  return { vault, clock, laptop };
}

/** The title of each dated task, its project's key, its due date and time, and `done` when done. */
function shown(dated: readonly DatedTask[]): string[] {
  return dated.map(({ task, project }) =>
    [`${task.title} (${project.key})`, task.dueDate, task.dueTime, task.done ? 'done' : null]
      .filter((part) => part !== null)
      .join(' '),
  );
}

describe('WorkItems.dueBetween (UC-40, FR-CA-06)', () => {
  it('given tasks of the Inbox and a project due in the range, before it, after it and never, when the range is read, then those due in it come, each with its project', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Pay rent', dueDate: '2026-12-08', dueTime: '18:00' });
    await laptop.workItems.createTask({ project: 'home', title: 'Fix the tap', dueDate: '2026-12-10' });
    await laptop.workItems.createTask({ project: 'home', title: 'Last month', dueDate: '2026-11-30' });
    await laptop.workItems.createTask({ project: 'home', title: 'Next year', dueDate: '2027-01-04' });
    await laptop.workItems.createTask({ title: 'Read a book' });
    await laptop.workItems.createTask({ title: 'Started only', startDate: '2026-12-09' });

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(shown(dated)).toEqual(['Pay rent (inbox) 2026-12-08 18:00', 'Fix the tap (home) 2026-12-10']);
    expect(dated[0]?.project).toMatchObject({ key: 'inbox', inbox: true, name: 'Inbox' });
  });

  it('given tasks due on the range’s first and last days and on the days around them, when the range is read, then both of its ends are in it and the days around are not', async () => {
    // Arrange
    const { laptop } = await setUp();
    for (const [title, dueDate, dueTime] of [
      ['Day before', '2026-12-06', '23:59'],
      ['First day', '2026-12-07', '00:00'],
      ['Last day', '2026-12-13', '23:59'],
      ['Day after', '2026-12-14', '00:00'],
    ] as const) {
      await laptop.workItems.createTask({ title, dueDate, dueTime });
    }

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-07', '2026-12-13');

    // Assert
    expect(dated.map(({ task }) => task.title)).toEqual(['First day', 'Last day']);
  });

  it('given a one-day range, when it is read, then the tasks due that day come', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Today', dueDate: '2026-12-08' });
    await laptop.workItems.createTask({ title: 'Tomorrow', dueDate: '2026-12-09' });

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-08', '2026-12-08');

    // Assert
    expect(dated.map(({ task }) => task.title)).toEqual(['Today']);
  });

  it('given a done task due in the range, when the range is read, then it comes, marked done, so the calendar shows what happened', async () => {
    // Arrange
    const { laptop } = await setUp();
    const done = await laptop.workItems.createTask({ title: 'Paid the rent', dueDate: '2026-12-02' });
    await laptop.workItems.completeTask(done.id);
    await laptop.workItems.createTask({ title: 'Still open', dueDate: '2026-12-02' });

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(shown(dated)).toEqual(['Paid the rent (inbox) 2026-12-02 done', 'Still open (inbox) 2026-12-02']);
  });

  it('given due tasks in the Trash, or of a project in the Trash, when the range is read, then none of them comes', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
    const deleted = await laptop.workItems.createTask({ title: 'Deleted', dueDate: '2026-12-08' });
    await laptop.workItems.deleteTask(deleted.id);
    await laptop.workItems.createTask({ project: 'garden', title: 'Of a deleted project', dueDate: '2026-12-08' });
    await laptop.projects.delete('garden', { workItems: 'trash' });
    await laptop.workItems.createTask({ title: 'Kept', dueDate: '2026-12-08' });

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(shown(dated)).toEqual(['Kept (inbox) 2026-12-08']);
  });

  it('given tasks across days and times, when the range is read, then they come by due date, those of a day without a time first, then by time, then by title', async () => {
    // Arrange
    const { laptop } = await setUp();
    const tasks: [string, string, string | null][] = [
      ['evening', '2026-12-08', '19:00'],
      ['no time b', '2026-12-08', null],
      ['next day', '2026-12-09', '07:00'],
      ['morning', '2026-12-08', '08:30'],
      ['no time a', '2026-12-08', null],
      ['also morning', '2026-12-08', '08:30'],
      ['day before', '2026-12-07', '23:00'],
    ];
    for (const [title, dueDate, dueTime] of tasks) {
      await laptop.workItems.createTask({ project: 'home', title, dueDate, ...(dueTime === null ? {} : { dueTime }) });
    }

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(dated.map(({ task }) => task.title)).toEqual([
      'day before',
      'no time a',
      'no time b',
      'also morning',
      'morning',
      'evening',
      'next day',
    ]);
  });

  it('given a completed repeating task, when the range is read, then the done occurrence and the open one each show on their own due date', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water', dueDate: '2026-12-07' });
    await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', interval: 1, intervalUnit: 'days' });
    await laptop.workItems.completeTask(task.id);

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(shown(dated)).toEqual(['Water (home) 2026-12-07 done', 'Water (home) 2026-12-08']);
  });

  it('given devices in time zones far apart, when each reads one range, then each task is on its due date on both, a due date being in no time zone', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-08T23:30:00.000Z'));
    const auckland = await device(vault, clock, { timeZone: 'Pacific/Auckland' });
    await auckland.inbox.ensure();
    await auckland.workItems.createTask({ title: 'Call home', dueDate: '2026-12-09', dueTime: '08:00' });
    await auckland.engine.sync();
    const honolulu = await device(vault, clock, { timeZone: 'Pacific/Honolulu' });
    await honolulu.engine.sync();

    // Act
    const there = await auckland.workItems.dueBetween('2026-12-09', '2026-12-09');
    const here = await honolulu.workItems.dueBetween('2026-12-09', '2026-12-09');

    // Assert
    expect(shown(there)).toEqual(['Call home (inbox) 2026-12-09 08:00']);
    expect(shown(here)).toEqual(['Call home (inbox) 2026-12-09 08:00']);
  });

  it('given an agent device of one project, when the range is read, then only that project’s tasks come', async () => {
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
    await laptop.workItems.createTask({ project: 'work', title: 'Triage', dueDate: '2026-12-08' });
    await laptop.workItems.createTask({ title: 'Private', dueDate: '2026-12-08' });
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(vault, clock, { agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();

    // Act
    const dated = await agent.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(shown(dated)).toEqual(['Triage (work) 2026-12-08']);
  });

  it('given no task due in the range, when it is read, then none come', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Someday' });

    // Act
    const dated = await laptop.workItems.dueBetween('2026-12-01', '2026-12-31');

    // Assert
    expect(dated).toEqual([]);
  });
});
