import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { ItemHistory } from '../history/item-history';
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
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import { IssueNotFoundError } from './task-fields';
import { WorkItems, type Task } from './work-items';

// UC-63, closing and reopening an issue (FR-IS-04, FR-IS-05, FR-HI-01), over real records, keys and sync: closing as
// completed or not planned, to the end of the last column with its time and reason (steps 1 and 2); reopening on request
// to the first column, its reason cleared and its number kept (step 3); every other way into the last column closing it
// as completed, its reason then changed without a move (AF-01); a move out of the last column reopening it there (AF-02);
// each change's history entry; the reason following the column through two devices' changes, settled as UC-34 settles
// a done state, recording no history; and agent devices (§7). A milestone's progress is UC-65's (AF-03).

const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  id: string;
  inbox: VaultInbox;
  projects: Projects;
  workItems: WorkItems;
  history: ItemHistory;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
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
  const signing = { id, signingPrivateKey: deviceKeys.signingPrivateKey };
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve(signing),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const history = new ItemHistory({
    items: () => Promise.resolve(items),
    sync: engine,
    device: () => Promise.resolve(signing),
    clock,
  });
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
    history,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
    history,
  });
  return {
    id,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects,
    workItems,
    history,
    engine,
    items,
  };
}

/**
 * A vault with a laptop holding the Inbox, a normal project Home, the issue projects Mosaic app (`app`), its board To
 * do, Doing and Closed, and Mosaic web (`web`), and the issues app#1 Fix the login and app#2 Add dark mode, synced.
 */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  const web = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
  const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
  // Numbered in the order they were made.
  clock.advance(1_000);
  const other = await laptop.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
  await laptop.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, app, web, issue, other };
}

/** The setting up, and a phone holding what the laptop synced. */
async function twoDevices() {
  const set = await setUp();
  const phone = await device(set.vault, set.clock, { name: 'Phone' });
  await phone.engine.sync();
  return { ...set, phone };
}

async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

async function issueOn(on: Device, id: string): Promise<Task> {
  const issue = await on.workItems.task(id);
  if (issue === null) {
    throw new Error('no issue');
  }
  return issue;
}

/** The issues in each column of the project's board, first column first, each `#n title`, a closed one with its reason. */
async function boardOf(on: Device, key: string): Promise<Record<string, string[]>> {
  const board = await on.workItems.taskBoard(key);
  return Object.fromEntries(
    (board?.columns ?? []).map((column) => [
      column.name,
      column.tasks.map(
        (issue) =>
          `#${String(issue.number)} ${issue.title}${issue.done ? ` (${issue.closeReason ?? 'closed, no reason'})` : ''}${issue.closeReason !== null && !issue.done ? ' (open with a reason)' : ''}`,
      ),
    ]),
  );
}

async function columnId(on: Device, key: string, name: string): Promise<string> {
  const column = (await on.projects.board(key))?.columns.find((each) => each.name === name);
  if (column === undefined) {
    throw new Error(`no column ${name}`);
  }
  return column.id;
}

/** Writes `changes` to the work item `id` at `at`, as a merge of two devices' changes can leave it. */
async function forge(on: Device, id: string, changes: Record<string, unknown>, at: number): Promise<void> {
  const item = await on.items.get(id);
  if (item === null) {
    throw new Error('no issue');
  }
  await on.engine.save({ ...item, body: changeRecord(item.body, changes, at) });
}

describe('closing an issue (UC-63 steps 1 and 2, FR-IS-04)', () => {
  it.each(['Completed', 'NotPlanned'] as const)(
    'given an open issue, when it is closed as %s, then it is at the end of the last column, closed now with that reason, its number kept',
    async (reason) => {
      // Arrange
      const { laptop, clock, issue, other } = await setUp();
      await laptop.workItems.closeIssue(other.id, 'Completed');
      clock.advance(1_000);

      // Act
      const closed = await laptop.workItems.closeIssue(issue.id, reason);

      // Assert
      expect(closed).toMatchObject({ done: true, completedAt: clock.now().getTime(), closeReason: reason, number: 1 });
      expect(await boardOf(laptop, 'app')).toEqual({
        'To do': [],
        Doing: [],
        Closed: ['#2 Add dark mode (Completed)', `#1 Fix the login (${reason})`],
      });
    },
  );

  it('given a closed issue, when its reason is changed, then it stays in its place, closed since then, with the new reason (AF-01)', async () => {
    // Arrange
    const { laptop, clock, issue, other } = await setUp();
    const closed = await laptop.workItems.closeIssue(issue.id, 'Completed');
    await laptop.workItems.closeIssue(other.id, 'Completed');
    clock.advance(1_000);

    // Act
    const changed = await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Assert
    expect(changed).toMatchObject({
      closeReason: 'NotPlanned',
      completedAt: closed.completedAt,
      columnId: closed.columnId,
      position: closed.position,
    });
    expect(await boardOf(laptop, 'app')).toEqual({
      'To do': [],
      Doing: [],
      Closed: ['#1 Fix the login (NotPlanned)', '#2 Add dark mode (Completed)'],
    });
  });

  it('given a closed issue, when it is closed again with its reason, then nothing is saved and no entry is recorded', async () => {
    // Arrange
    const { laptop, clock, issue } = await setUp();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    const body = (await laptop.items.get(issue.id))?.body;
    const entries = (await laptop.history.entriesOf(issue.id)).length;
    clock.advance(1_000);

    // Act
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Assert
    expect((await laptop.items.get(issue.id))?.body).toEqual(body);
    expect(await laptop.history.entriesOf(issue.id)).toHaveLength(entries);
  });

  it('given a task, when it is closed as an issue, then it is refused: only an issue closes', async () => {
    // Arrange
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint the hall' });

    // Act & Assert
    await expect(laptop.workItems.closeIssue(task.id, 'Completed')).rejects.toBeInstanceOf(IssueNotFoundError);
    await expect(laptop.workItems.reopenIssue(task.id)).rejects.toBeInstanceOf(IssueNotFoundError);
    await expect(laptop.workItems.closeIssue('nothing', 'Completed')).rejects.toBeInstanceOf(IssueNotFoundError);
    expect((await issueOn(laptop, task.id)).done).toBe(false);
  });

  it('given a closed issue, when it syncs, then another device shows it closed with its reason and time', async () => {
    // Arrange
    const { laptop, phone, issue } = await twoDevices();
    const closed = await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Act
    await syncAll(laptop, phone);

    // Assert
    expect(await issueOn(phone, issue.id)).toMatchObject({
      done: true,
      closeReason: 'NotPlanned',
      completedAt: closed.completedAt,
      number: 1,
    });
  });
});

describe('reopening an issue (UC-63 step 3, FR-IS-05)', () => {
  it('given a closed issue, when it is reopened, then it is at the end of the first column, open, without a reason, its number kept', async () => {
    // Arrange
    const { laptop, clock, issue } = await setUp();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    clock.advance(1_000);

    // Act
    const reopened = await laptop.workItems.reopenIssue(issue.id);

    // Assert
    expect(reopened).toMatchObject({ done: false, completedAt: null, closeReason: null, number: 1 });
    expect(await boardOf(laptop, 'app')).toEqual({
      'To do': ['#2 Add dark mode', '#1 Fix the login'],
      Doing: [],
      Closed: [],
    });
  });

  it('given an open issue, when it is reopened, then nothing is saved', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    const body = (await laptop.items.get(issue.id))?.body;

    // Act
    const same = await laptop.workItems.reopenIssue(issue.id);

    // Assert
    expect(same.done).toBe(false);
    expect((await laptop.items.get(issue.id))?.body).toEqual(body);
  });

  it('given a closed issue, when it is unticked as a task is, then it reopens the same', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.closeIssue(issue.id, 'Completed');

    // Act
    const reopened = await laptop.workItems.reopenTask(issue.id);

    // Assert
    expect(reopened).toMatchObject({
      done: false,
      closeReason: null,
      columnId: await columnId(laptop, 'app', 'To do'),
    });
  });
});

describe('every way into the last column closing an issue as completed (UC-63 AF-01, UC-34)', () => {
  it('given an open issue, when it is moved into the last column, by a drag, the keys or the CLI, then it is closed as completed, and its reason can then be changed without a move', async () => {
    // Arrange
    const { laptop, clock, issue } = await setUp();
    const closedColumn = await columnId(laptop, 'app', 'Closed');

    // Act
    const moved = await laptop.workItems.moveTask(issue.id, { column: closedColumn });
    clock.advance(1_000);
    const changed = await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Assert
    expect(moved).toMatchObject({ done: true, closeReason: 'Completed', completedAt: clock.now().getTime() - 1_000 });
    expect(changed).toMatchObject({
      closeReason: 'NotPlanned',
      completedAt: moved.completedAt,
      position: moved.position,
    });
  });

  it('given an issue moved from another column, when it enters the last column at a place, then it is closed as completed there', async () => {
    // Arrange
    const { laptop, issue, other } = await setUp();
    await laptop.workItems.moveTask(issue.id, { column: await columnId(laptop, 'app', 'Doing') });
    await laptop.workItems.closeIssue(other.id, 'NotPlanned');

    // Act
    await laptop.workItems.moveTask(issue.id, { column: await columnId(laptop, 'app', 'Closed'), index: 0 });

    // Assert
    expect(await boardOf(laptop, 'app')).toEqual({
      'To do': [],
      Doing: [],
      Closed: ['#1 Fix the login (Completed)', '#2 Add dark mode (NotPlanned)'],
    });
  });

  it('given closed issues, when one is moved within the last column, then each keeps its reason and time', async () => {
    // Arrange
    const { laptop, issue, other } = await setUp();
    const first = await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    await laptop.workItems.closeIssue(other.id, 'Completed');

    // Act
    const moved = await laptop.workItems.moveTask(other.id, { index: 0 });

    // Assert
    expect(await boardOf(laptop, 'app')).toEqual({
      'To do': [],
      Doing: [],
      Closed: ['#2 Add dark mode (Completed)', '#1 Fix the login (NotPlanned)'],
    });
    expect((await issueOn(laptop, issue.id)).completedAt).toBe(first.completedAt);
    expect(moved.closeReason).toBe('Completed');
  });

  it('given an open issue, when it is ticked done as a task is (`mosaic task done`), then it is closed as completed; a closed one keeps its reason', async () => {
    // Arrange
    const { laptop, issue, other } = await setUp();
    await laptop.workItems.closeIssue(other.id, 'NotPlanned');

    // Act
    const done = await laptop.workItems.completeTask(issue.id);
    const again = await laptop.workItems.completeTask(other.id);

    // Assert
    expect(done).toMatchObject({ done: true, closeReason: 'Completed' });
    expect(again).toMatchObject({ done: true, closeReason: 'NotPlanned' });
  });

  it('given open and closed issues, when another column is moved to the end, then its issues close as completed and those of the old last column reopen there (UC-30 AF-04)', async () => {
    // Arrange
    const { laptop, clock, issue, other } = await setUp();
    const doing = await columnId(laptop, 'app', 'Doing');
    await laptop.workItems.moveTask(issue.id, { column: doing });
    await laptop.workItems.closeIssue(other.id, 'NotPlanned');
    clock.advance(60_000);

    // Act
    await laptop.projects.moveColumn('app', doing, 2);

    // Assert
    expect(await boardOf(laptop, 'app')).toEqual({
      'To do': [],
      Closed: ['#2 Add dark mode'],
      Doing: ['#1 Fix the login (Completed)'],
    });
    expect((await issueOn(laptop, issue.id)).completedAt).toBe(clock.now().getTime());
    expect(await issueOn(laptop, other.id)).toMatchObject({ completedAt: null, closeReason: null });
  });

  it('given closed and open issues, when the last column is removed into the one to its left, then the closed keep their reason and time, and the open there close as completed', async () => {
    // Arrange
    const { laptop, clock, issue, other } = await setUp();
    await laptop.workItems.moveTask(issue.id, { column: await columnId(laptop, 'app', 'Doing') });
    const closed = await laptop.workItems.closeIssue(other.id, 'NotPlanned');
    clock.advance(60_000);

    // Act
    await laptop.projects.removeColumn('app', await columnId(laptop, 'app', 'Closed'));

    // Assert
    expect(await boardOf(laptop, 'app')).toEqual({
      'To do': [],
      Doing: ['#1 Fix the login (Completed)', '#2 Add dark mode (NotPlanned)'],
    });
    expect((await issueOn(laptop, other.id)).completedAt).toBe(closed.completedAt);
  });
});

describe('a move out of the last column reopening an issue (UC-63 AF-02)', () => {
  it('given a closed issue, when it is moved out of the last column, then it is open in that column, without a reason, its number kept', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    const doing = await columnId(laptop, 'app', 'Doing');

    // Act
    const moved = await laptop.workItems.moveTask(issue.id, { column: doing });

    // Assert
    expect(moved).toMatchObject({ columnId: doing, done: false, completedAt: null, closeReason: null, number: 1 });
  });

  it('given a closed issue, when it is moved to another issue project, then it is open in the first column there', async () => {
    // Arrange
    const { laptop, issue, web } = await setUp();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Act
    const moved = await laptop.workItems.editTask(issue.id, { project: 'web' });

    // Assert
    expect(moved).toMatchObject({ projectId: web.id, done: false, closeReason: null });
  });

  it('given a closed issue deleted to the Trash, when it is restored, then it is back in the last column, closed with its reason', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    const closed = await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    await laptop.workItems.deleteTask(issue.id);

    // Act
    const { task } = await laptop.workItems.restoreFromTrash(issue.id);

    // Assert
    expect(task).toMatchObject({
      columnId: closed.columnId,
      completedAt: closed.completedAt,
      closeReason: 'NotPlanned',
    });
  });

  it('given an issue project deleted, when its issues move to another issue project, then the closed ones are closed there with their reason, and the open ones open', async () => {
    // Arrange
    const { laptop, issue, other, web } = await setUp();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');

    // Act
    await laptop.projects.delete('app', { workItems: 'move', moveTo: web.id });
    await laptop.engine.sync();

    // Assert
    expect(await issueOn(laptop, issue.id)).toMatchObject({ projectId: web.id, done: true, closeReason: 'NotPlanned' });
    expect(await issueOn(laptop, other.id)).toMatchObject({ projectId: web.id, done: false, closeReason: null });
  });
});

describe("an issue's history when it is closed and reopened (UC-63 step 2, FR-HI-01)", () => {
  it('given an issue, when it is closed, its reason changed, and reopened, then a signed entry of each names the fields it changed, old and new', async () => {
    // Arrange
    const { laptop, clock, issue } = await setUp();
    const before = (await laptop.history.entriesOf(issue.id)).length;

    // Act
    clock.advance(1_000);
    const closed = await laptop.workItems.closeIssue(issue.id, 'Completed');
    clock.advance(1_000);
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    clock.advance(1_000);
    await laptop.workItems.reopenIssue(issue.id);

    // Assert
    const entries = (await laptop.history.entriesOf(issue.id)).slice(before);
    expect(entries.map((entry) => entry.device)).toEqual([laptop.id, laptop.id, laptop.id]);
    // Its position too when it changes: first in the empty Closed, as in To do, then after Add dark mode in To do.
    expect(entries.map((entry) => Object.keys(entry.changes))).toEqual([
      ['closeReason', 'column', 'completedAt'],
      ['closeReason'],
      ['closeReason', 'column', 'completedAt', 'position'],
    ]);
    expect(entries[0]?.changes.closeReason).toEqual({ old: null, new: 'Completed' });
    expect(entries[0]?.changes.completedAt).toEqual({ old: null, new: closed.completedAt });
    expect(entries[1]?.changes.closeReason).toEqual({ old: 'Completed', new: 'NotPlanned' });
    expect(entries[2]?.changes.closeReason).toEqual({ old: 'NotPlanned', new: null });
  });

  it('given an issue, when it is dragged into the last column and out, then each move records its entry with the reason', async () => {
    // Arrange
    const { laptop, clock, issue } = await setUp();
    const before = (await laptop.history.entriesOf(issue.id)).length;

    // Act
    clock.advance(1_000);
    await laptop.workItems.moveTask(issue.id, { column: await columnId(laptop, 'app', 'Closed') });
    clock.advance(1_000);
    await laptop.workItems.moveTask(issue.id, { column: await columnId(laptop, 'app', 'Doing') });

    // Assert
    const entries = (await laptop.history.entriesOf(issue.id)).slice(before);
    expect(entries.map((entry) => entry.changes.closeReason)).toEqual([
      { old: null, new: 'Completed' },
      { old: 'Completed', new: null },
    ]);
  });
});

describe('the close reason following the column across devices (UC-63, UC-34 postcondition, §4.11 CloseReason)', () => {
  it('given one device reopening an issue while another changes its reason later, when both sync and settle, then it is open without a reason on both, and settling records no entry', async () => {
    // Arrange
    const { laptop, phone, clock, issue } = await twoDevices();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    await syncAll(laptop, phone);
    clock.advance(1_000);
    await laptop.workItems.reopenIssue(issue.id);
    clock.advance(1_000);
    await phone.workItems.closeIssue(issue.id, 'Completed');
    clock.advance(1_000);
    await syncAll(laptop, phone);
    const entries = (await laptop.history.entriesOf(issue.id)).length;
    const merged = await issueOn(laptop, issue.id);

    // Act
    const changed = [await laptop.projects.settle(), await phone.projects.settle()];
    await syncAll(laptop, phone);

    // Assert
    expect(merged).toMatchObject({ done: false, closeReason: 'Completed' });
    expect(changed.reduce((sum, each) => sum + each, 0)).toBeGreaterThan(0);
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({
        done: false,
        completedAt: null,
        closeReason: null,
        number: 1,
      });
      expect(await boardOf(on, 'app')).toEqual({
        'To do': ['#2 Add dark mode', '#1 Fix the login'],
        Doing: [],
        Closed: [],
      });
    }
    expect(await laptop.history.entriesOf(issue.id)).toHaveLength(entries);
    expect(await laptop.projects.settle()).toBe(0);
    expect(await phone.projects.settle()).toBe(0);
    expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
  });

  it('given one device changing the reason while another reopens it later, when both sync, then it is open without a reason, nothing to settle', async () => {
    // Arrange
    const { laptop, phone, clock, issue } = await twoDevices();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    await syncAll(laptop, phone);
    clock.advance(1_000);
    await phone.workItems.closeIssue(issue.id, 'Completed');
    clock.advance(1_000);
    await laptop.workItems.reopenIssue(issue.id);

    // Act
    await syncAll(laptop, phone);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({ done: false, closeReason: null });
      expect(await on.projects.settle()).toBe(0);
    }
  });

  it('given one device closing an issue as not planned while another moves it to Doing later, when both sync, then it is open in Doing without a reason', async () => {
    // Arrange
    const { laptop, phone, clock, issue } = await twoDevices();
    await laptop.workItems.closeIssue(issue.id, 'NotPlanned');
    clock.advance(1_000);
    await phone.workItems.moveTask(issue.id, { column: await columnId(phone, 'app', 'Doing') });

    // Act
    await syncAll(laptop, phone);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'app')).toEqual({
        'To do': ['#2 Add dark mode'],
        Doing: ['#1 Fix the login'],
        Closed: [],
      });
      expect(await on.projects.settle()).toBe(0);
    }
  });

  it('given a column made last on one device while another moved an issue into it offline, when both sync and settle, then it is closed as completed on both', async () => {
    // Arrange
    const { laptop, phone, clock, issue } = await twoDevices();
    const doing = await columnId(laptop, 'app', 'Doing');
    clock.advance(60_000);
    await phone.projects.moveColumn('app', doing, 2);
    clock.advance(60_000);
    const moved = clock.now().getTime();
    await laptop.workItems.moveTask(issue.id, { column: doing });
    clock.advance(60_000);

    // Act
    await syncAll(laptop, phone);
    await phone.projects.settle();
    await syncAll(phone, laptop);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({
        columnId: doing,
        done: true,
        completedAt: moved,
        closeReason: 'Completed',
      });
    }
  });

  it('given an issue in the last column closed without a reason, as one closed before issues had reasons, when settled, then it is closed as completed, its time kept', async () => {
    // Arrange
    const { laptop, clock, issue } = await setUp();
    const at = clock.now().getTime();
    await forge(
      laptop,
      issue.id,
      { column: await columnId(laptop, 'app', 'Closed'), completedAt: at - 5, closeReason: null },
      at,
    );
    clock.advance(60_000);

    // Act
    const changed = await laptop.projects.settle();

    // Assert
    expect(changed).toBe(1);
    expect(await issueOn(laptop, issue.id)).toMatchObject({
      done: true,
      completedAt: at - 5,
      closeReason: 'Completed',
    });
    expect(await laptop.projects.settle()).toBe(0);
  });

  it('given an open issue with a reason out of the last column, when settled on an agent device, then nothing is saved: full devices settle it', async () => {
    // Arrange
    const { laptop, agent, issue } = await withAgent();
    await forge(laptop, issue.id, { closeReason: 'NotPlanned' }, 5_000_000_000_000);
    await syncAll(laptop, agent);

    // Act
    const changed = await agent.projects.settle();

    // Assert
    expect(changed).toBe(0);
    expect((await issueOn(agent, issue.id)).closeReason).toBe('NotPlanned');
  });
});

/** An issue project under `keyId` with its board To do and Closed, and its counter, saved on `on`: its id. */
async function issueProject(on: Device, key: string, name: string, keyId: string): Promise<string> {
  const project = await on.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: keyId,
    body: writeProjectRecord({ kind: 'Issue', name, key, contentKeyId: keyId, inbox: false, createdAt: 1 }, 1),
  });
  for (const [position, column] of ['To do', 'Closed'].entries()) {
    await on.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: keyId,
      body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
    });
  }
  await on.engine.save({
    kind: ISSUE_COUNTER_KIND,
    name: ISSUE_COUNTER_KIND,
    contentKeyId: keyId,
    body: writeIssueCounterRecord({ project: project.itemId, nextNumber: 1 }, 1),
  });
  return project.itemId;
}

/** A laptop with the issue project Ops, given to an agent device, holding the issue ops#1, synced on both. */
async function withAgent() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
  const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
  await laptop.engine.sync();
  const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
  if (key === undefined) {
    throw new Error('no key');
  }
  const agent = await device(vault, clock, { name: 'Agent', agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  await agent.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, agent, issue };
}

describe('issues closed and reopened on an agent device (UC-63 actors, §7)', () => {
  it('given an agent device, when it closes an issue of its project as not planned, changes the reason and reopens it, then a full device shows each, with the agent’s history, and rejects nothing', async () => {
    // Arrange
    const { laptop, agent, clock, issue } = await withAgent();

    // Act
    await agent.workItems.closeIssue(issue.id, 'NotPlanned');
    await syncAll(agent, laptop);
    const closed = await issueOn(laptop, issue.id);
    clock.advance(1_000);
    await agent.workItems.closeIssue(issue.id, 'Completed');
    clock.advance(1_000);
    await agent.workItems.reopenIssue(issue.id);
    await syncAll(agent, laptop);

    // Assert
    expect(closed).toMatchObject({ done: true, closeReason: 'NotPlanned', number: 1 });
    expect(await issueOn(laptop, issue.id)).toMatchObject({ done: false, closeReason: null, number: 1 });
    expect((await laptop.history.entriesOf(issue.id)).slice(1).map((entry) => entry.device)).toEqual([
      agent.id,
      agent.id,
      agent.id,
    ]);
    expect(laptop.engine.state.rejected + agent.engine.state.rejected).toBe(0);
  });

  it('given an agent device, when it closes a work item it does not hold, then it is refused as no such issue', async () => {
    // Arrange
    const { agent } = await withAgent();

    // Act & Assert
    await expect(
      agent.workItems.closeIssue('d0000000-0000-4000-8000-000000000000', 'Completed'),
    ).rejects.toBeInstanceOf(IssueNotFoundError);
    await expect(agent.workItems.closeIssue('x', 'Completed')).rejects.not.toBeInstanceOf(AgentDeviceRefusedError);
  });
});
