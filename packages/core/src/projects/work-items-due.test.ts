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
import { WorkItems, type DueTask } from './work-items';

// UC-38 step 2 (FR-TD-02, BR-22): the open tasks due today or overdue, from every project, the Inbox included, on the
// device's calendar, overdue first, the oldest first, then today's by due time, those without one last, then by title.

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

/** The title of each due task, its project's key, and `!` when overdue. */
function shown(due: readonly DueTask[]): string[] {
  return due.map(({ task, project, overdue }) => `${task.title} (${project.key})${overdue ? ' !' : ''}`);
}

describe('WorkItems.dueBy (UC-38)', () => {
  it('given tasks of the Inbox and a project due today, before, later or never, when the due ones are read, then those due today or before come, each with its project', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Pay rent', dueDate: '2026-12-08' });
    await laptop.workItems.createTask({ project: 'home', title: 'Fix the tap', dueDate: '2026-12-01' });
    await laptop.workItems.createTask({ project: 'home', title: 'Plan the trip', dueDate: '2026-12-09' });
    await laptop.workItems.createTask({ title: 'Read a book' });

    // Act
    const due = await laptop.workItems.dueBy('2026-12-08');

    // Assert
    expect(shown(due)).toEqual(['Fix the tap (home) !', 'Pay rent (inbox)']);
    expect(due[1]?.project).toMatchObject({ key: 'inbox', inbox: true, name: 'Inbox' });
    expect(due[1]?.task).toMatchObject({ title: 'Pay rent', dueDate: '2026-12-08', done: false });
  });

  it('given due tasks done, in the Trash, or of a project in the Trash, when the due ones are read, then none of them comes', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
    const done = await laptop.workItems.createTask({ title: 'Done already', dueDate: '2026-12-08' });
    await laptop.workItems.completeTask(done.id);
    const deleted = await laptop.workItems.createTask({ title: 'Deleted', dueDate: '2026-12-08' });
    await laptop.workItems.deleteTask(deleted.id);
    await laptop.workItems.createTask({ project: 'garden', title: 'Of a deleted project', dueDate: '2026-12-08' });
    await laptop.projects.delete('garden', { workItems: 'trash' });
    await laptop.workItems.createTask({ title: 'Still open', dueDate: '2026-12-08' });

    // Act
    const due = await laptop.workItems.dueBy('2026-12-08');

    // Assert
    expect(shown(due)).toEqual(['Still open (inbox)']);
  });

  it('given overdue and today’s tasks, when the due ones are read, then overdue come first, oldest first, then today’s by due time, those without one last, then by title', async () => {
    // Arrange
    const { laptop } = await setUp();
    const tasks: [string, string, string | null][] = [
      ['no time b', '2026-12-08', null],
      ['evening', '2026-12-08', '19:00'],
      ['no time a', '2026-12-08', null],
      ['morning', '2026-12-08', '08:30'],
      ['last week', '2026-12-01', '23:00'],
      ['yesterday', '2026-12-07', null],
      ['last week early', '2026-12-01', '07:00'],
      ['also morning', '2026-12-08', '08:30'],
    ];
    for (const [title, dueDate, dueTime] of tasks) {
      await laptop.workItems.createTask({ project: 'home', title, dueDate, ...(dueTime === null ? {} : { dueTime }) });
    }

    // Act
    const due = await laptop.workItems.dueBy('2026-12-08');

    // Assert
    expect(due.map(({ task }) => task.title)).toEqual([
      'last week early',
      'last week',
      'yesterday',
      'also morning',
      'morning',
      'evening',
      'no time a',
      'no time b',
    ]);
    expect(due.map(({ overdue }) => overdue)).toEqual([true, true, true, false, false, false, false, false]);
  });

  it('given a task due today at a time already past, when the due ones are read, then it is due today, not overdue', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Call the bank', dueDate: '2026-12-08', dueTime: '06:00' });

    // Act
    const due = await laptop.workItems.dueBy('2026-12-08');

    // Assert
    expect(due).toHaveLength(1);
    expect(due[0]?.overdue).toBe(false);
  });

  it('given a repeating task, when the due ones are read, then only its open occurrence comes, never the ones after it', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Water', dueDate: '2026-12-07' });
    await laptop.workItems.setRecurrence(task.id, { kind: 'Schedule', interval: 1, intervalUnit: 'days' });

    // Act
    const before = await laptop.workItems.dueBy('2026-12-20');
    await laptop.workItems.completeTask(task.id);
    const after = await laptop.workItems.dueBy('2026-12-20');

    // Assert
    expect(before.map(({ task: each }) => each.dueDate)).toEqual(['2026-12-07']);
    expect(after.map(({ task: each }) => each.dueDate)).toEqual(['2026-12-08']);
  });

  it('given no task due, when the due ones are read, then none come', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.workItems.createTask({ title: 'Someday' });

    // Act
    const due = await laptop.workItems.dueBy('2026-12-08');

    // Assert
    expect(due).toEqual([]);
  });

  it('given an agent device of one project, when the due ones are read, then only that project’s come', async () => {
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
    const due = await agent.workItems.dueBy('2026-12-08');

    // Assert
    expect(shown(due)).toEqual(['Triage (work)']);
  });
});
