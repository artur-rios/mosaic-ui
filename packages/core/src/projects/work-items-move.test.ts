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
import { ColumnNotFoundError } from './board-columns';
import { VaultInbox } from './inbox';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  PROJECT_KIND,
  writeBoardColumnRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import { TaskNotFoundError } from './task-fields';
import { WorkItems, type Task } from './work-items';

// UC-34, moving a work item across columns (FR-TK-10 to FR-TK-12), over real records, keys and sync: moves within and
// across columns at positions between neighbours, the column numbered again when there is no room; done in the last
// column and open out of it; ticking and unticking (AF-01, AF-02); which column is last changing (UC-30 AF-04); the done
// state settled back to the column when two devices' changes disagree; and agent devices (§7).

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
  { agentKeys }: { agentKeys?: Map<string, Uint8Array> } = {},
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

const START = new Date('2026-12-08T10:00:00.000Z');

/** A laptop with the Inbox and the project Home, whose board is To do, Doing and Done. */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(START);
  const laptop = await device(vault, clock);
  await laptop.inbox.ensure();
  const home = await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  return { vault, clock, laptop, home };
}

/** Syncs the devices in turn, the first twice, so each holds what the others sent. */
async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

/** The titles of the tasks in each column of the project's board, first column first; a done one marked ✓. */
async function boardOf(on: Device, key: string): Promise<Record<string, string[]>> {
  const board = await on.workItems.taskBoard(key);
  return Object.fromEntries(
    (board?.columns ?? []).map((column) => [
      column.name,
      column.tasks.map((task) => `${task.title}${task.done ? ' ✓' : ''}`),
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

/** Creates the tasks `titles` in Home's first column, in order, a minute apart. */
async function tasksIn(on: Device, clock: FakeClock, ...titles: string[]): Promise<Task[]> {
  const tasks: Task[] = [];
  for (const title of titles) {
    tasks.push(await on.workItems.createTask({ project: 'home', title }));
    clock.advance(60_000);
  }
  return tasks;
}

/** Saves `changes` to the work item `id` at the time `at`, as a merge of two devices' changes could leave it. */
async function forge(on: Device, id: string, changes: Record<string, unknown>, at: number): Promise<void> {
  const item = await on.items.get(id);
  if (item === null) {
    throw new Error('no task');
  }
  await on.engine.save({ ...item, body: changeRecord(item.body, changes, at) });
}

describe('WorkItems.moveTask (UC-34 main flow, FR-TK-10)', () => {
  it('given tasks in a column, when one is moved to another place in it, then only its position is written, between its new neighbours', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand, tape] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');
    const before = await fieldsOf(laptop, tape?.id ?? '');

    // Act
    const moved = await laptop.workItems.moveTask(tape?.id ?? '', { index: 1 });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Paint', 'Tape', 'Sand'], Doing: [], Done: [] });
    expect(moved.position).toBeGreaterThan(paint?.position ?? Infinity);
    expect(moved.position).toBeLessThan(sand?.position ?? -Infinity);
    expect(await writtenSince(laptop, moved.id, before)).toEqual(['position']);
    expect((await taskOn(laptop, paint?.id ?? '')).position).toBe(paint?.position);
  });

  it('given a task, when it is moved to a place in another column, then its column, position and open state are written there', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand, tape] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');
    const doing = await columnId(laptop, 'home', 'Doing');
    await laptop.workItems.moveTask(sand?.id ?? '', { column: doing });
    await laptop.workItems.moveTask(tape?.id ?? '', { column: doing });
    const before = await fieldsOf(laptop, paint?.id ?? '');
    clock.advance(60_000);

    // Act
    const moved = await laptop.workItems.moveTask(paint?.id ?? '', { column: doing, index: 1 });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: ['Sand', 'Paint', 'Tape'], Done: [] });
    expect(moved).toMatchObject({ columnId: doing, done: false, completedAt: null });
    expect(await writtenSince(laptop, moved.id, before)).toEqual(['column', 'completedAt', 'position']);
  });

  it('given no place, when a task is moved to another column, then it goes after the last one there', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    const doing = await columnId(laptop, 'home', 'Doing');
    await laptop.workItems.moveTask(paint?.id ?? '', { column: doing });

    // Act
    await laptop.workItems.moveTask(sand?.id ?? '', { column: doing });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: ['Paint', 'Sand'], Done: [] });
  });

  it('given a place past the end of the column, when a task is moved there, then it goes last', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');

    // Act
    await laptop.workItems.moveTask(paint?.id ?? '', { index: 99 });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Sand', 'Tape', 'Paint'], Doing: [], Done: [] });
  });

  it('given a task moved to its own place, when moved, then nothing is saved', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    const before = await laptop.items.get(sand?.id ?? '');

    // Act
    const moved = await laptop.workItems.moveTask(sand?.id ?? '', { index: 1 });

    // Assert
    expect((await laptop.items.get(sand?.id ?? ''))?.body).toEqual(before?.body);
    expect(moved.position).toBe(sand?.position);
  });

  it('given neighbours left no room between them, when a task is moved between them, then the column is numbered again', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand, tape] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');
    // Paint and Sand share one position, as two devices could leave them: no position is between them.
    await forge(laptop, sand?.id ?? '', { position: paint?.position }, clock.now().getTime());
    const others = await fieldsOf(laptop, paint?.id ?? '');
    clock.advance(60_000);

    // Act
    await laptop.workItems.moveTask(tape?.id ?? '', { index: 1 });

    // Assert
    const order = (paint?.id ?? '') < (sand?.id ?? '') ? ['Paint', 'Sand'] : ['Sand', 'Paint'];
    expect(await boardOf(laptop, 'home')).toEqual({
      'To do': [order[0], 'Tape', order[1]],
      Doing: [],
      Done: [],
    });
    const positions = (await laptop.workItems.taskBoard('home'))?.columns[0]?.tasks.map((task) => task.position);
    expect(positions).toEqual([0, 1, 2]);
    // Only positions are written when the column is numbered again.
    const written = await writtenSince(laptop, paint?.id ?? '', others);
    expect(written.every((name) => name === 'position')).toBe(true);
  });

  it('given a column not on its board, or no task, when moved, then it is refused', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint] = await tasksIn(laptop, clock, 'Paint');
    await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
    const elsewhere = await columnId(laptop, 'garden', 'Doing');

    // Act & Assert
    await expect(laptop.workItems.moveTask(paint?.id ?? '', { column: elsewhere })).rejects.toBeInstanceOf(
      ColumnNotFoundError,
    );
    await expect(laptop.workItems.moveTask('missing', { index: 0 })).rejects.toBeInstanceOf(TaskNotFoundError);
  });
});

describe("a task's done state follows its column (UC-34 step 3, FR-TK-11, FR-TK-12)", () => {
  it('given an open task, when it is moved into the last column, then it is done from now; moved out, it is open again', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint] = await tasksIn(laptop, clock, 'Paint');
    const done = await columnId(laptop, 'home', 'Done');
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act
    const finished = await laptop.workItems.moveTask(paint?.id ?? '', { column: done });
    clock.advance(60_000);
    const reopened = await laptop.workItems.moveTask(paint?.id ?? '', { column: doing });

    // Assert
    expect(finished).toMatchObject({ columnId: done, done: true, completedAt: clock.now().getTime() - 60_000 });
    expect(reopened).toMatchObject({ columnId: doing, done: false, completedAt: null });
    expect((await laptop.projects.get('home'))?.openWorkItems).toBe(1);
  });

  it('given a done task, when it is moved within the last column, then it keeps when it was done', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    const done = await columnId(laptop, 'home', 'Done');
    const first = await laptop.workItems.moveTask(paint?.id ?? '', { column: done });
    await laptop.workItems.moveTask(sand?.id ?? '', { column: done });
    clock.advance(60_000);

    // Act
    const moved = await laptop.workItems.moveTask(paint?.id ?? '', { index: 1 });

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: [], Done: ['Sand ✓', 'Paint ✓'] });
    expect(moved.completedAt).toBe(first.completedAt);
  });

  it('given a task, when it is ticked, then it goes to the end of the last column, done; ticked again, nothing is saved (AF-01)', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    const done = await columnId(laptop, 'home', 'Done');
    await laptop.workItems.moveTask(sand?.id ?? '', { column: done });

    // Act
    const ticked = await laptop.workItems.completeTask(paint?.id ?? '');
    const body = (await laptop.items.get(paint?.id ?? ''))?.body;
    clock.advance(60_000);
    const again = await laptop.workItems.completeTask(paint?.id ?? '');

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: [], Done: ['Sand ✓', 'Paint ✓'] });
    expect(ticked).toMatchObject({ columnId: done, done: true });
    expect(again).toEqual(ticked);
    expect((await laptop.items.get(paint?.id ?? ''))?.body).toEqual(body);
  });

  it('given a done task, when it is unticked, then it goes to the end of the first column, open; an open one stays where it is (AF-02)', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand, tape] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');
    const doing = await columnId(laptop, 'home', 'Doing');
    await laptop.workItems.completeTask(paint?.id ?? '');
    await laptop.workItems.moveTask(tape?.id ?? '', { column: doing });
    const body = (await laptop.items.get(tape?.id ?? ''))?.body;

    // Act
    const unticked = await laptop.workItems.reopenTask(paint?.id ?? '');
    const open = await laptop.workItems.reopenTask(tape?.id ?? '');

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Sand', 'Paint'], Doing: ['Tape'], Done: [] });
    expect(unticked).toMatchObject({ done: false, completedAt: null });
    expect(open.columnId).toBe(doing);
    expect((await laptop.items.get(tape?.id ?? ''))?.body).toEqual(body);
    expect(sand?.done).toBe(false);
  });
});

describe('which column is last changing (UC-30 AF-04)', () => {
  it('given done and open tasks, when a column is moved to the end, then its tasks are done and those of the old last column open again', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand, tape] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');
    const doing = await columnId(laptop, 'home', 'Doing');
    await laptop.workItems.moveTask(sand?.id ?? '', { column: doing });
    await laptop.workItems.completeTask(tape?.id ?? '');
    const untouched = await laptop.items.get(paint?.id ?? '');
    clock.advance(60_000);

    // Act
    await laptop.projects.moveColumn('home', doing, 2);

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': ['Paint'], Done: ['Tape'], Doing: ['Sand ✓'] });
    expect((await taskOn(laptop, sand?.id ?? '')).completedAt).toBe(clock.now().getTime());
    expect((await laptop.items.get(paint?.id ?? ''))?.body).toEqual(untouched?.body);
  });

  it('given the last column removed, when its tasks move to the column to its left, then they stay done with their time, and that column’s tasks become done', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    const doing = await columnId(laptop, 'home', 'Doing');
    const done = await columnId(laptop, 'home', 'Done');
    const finished = await laptop.workItems.completeTask(paint?.id ?? '');
    await laptop.workItems.moveTask(sand?.id ?? '', { column: doing });
    clock.advance(60_000);

    // Act
    await laptop.projects.removeColumn('home', done);

    // Assert
    expect(await boardOf(laptop, 'home')).toEqual({ 'To do': [], Doing: ['Sand ✓', 'Paint ✓'] });
    expect((await taskOn(laptop, paint?.id ?? '')).completedAt).toBe(finished.completedAt);
    expect((await taskOn(laptop, sand?.id ?? '')).completedAt).toBe(clock.now().getTime());
  });

  it('given a reorder that keeps the last column, when made, then no task changes', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    await laptop.workItems.completeTask(sand?.id ?? '');
    const bodies = [await laptop.items.get(paint?.id ?? ''), await laptop.items.get(sand?.id ?? '')];

    // Act
    await laptop.projects.moveColumn('home', await columnId(laptop, 'home', 'Doing'), 0);

    // Assert
    expect(
      [await laptop.items.get(paint?.id ?? ''), await laptop.items.get(sand?.id ?? '')].map((i) => i?.body),
    ).toEqual(bodies.map((item) => item?.body));
  });
});

describe('the done state settled back to the column across devices (UC-34 postcondition)', () => {
  it('given a column moved to the end on one device while another moved tasks offline, when both sync and settle, then every done state matches its column, the same on both', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const [paint, sand, tape] = await tasksIn(laptop, clock, 'Paint', 'Sand', 'Tape');
    await syncAll(laptop, phone);
    const doing = await columnId(laptop, 'home', 'Doing');
    const done = await columnId(laptop, 'home', 'Done');
    // Offline: the laptop finishes Paint and starts Sand, under the board it knows, Done last.
    clock.advance(60_000);
    await laptop.workItems.moveTask(paint?.id ?? '', { column: done });
    const started = clock.now().getTime();
    await laptop.workItems.moveTask(sand?.id ?? '', { column: doing });
    // Offline, later: the phone moves Doing to the end, and starts Tape, under the board it knows.
    clock.advance(60_000);
    const reordered = clock.now().getTime();
    await phone.projects.moveColumn('home', doing, 2);
    clock.advance(60_000);
    const tapeStarted = clock.now().getTime();
    await phone.workItems.moveTask(tape?.id ?? '', { column: doing, index: 0 });
    clock.advance(60_000);

    // Act
    await syncAll(laptop, phone);
    const shownBefore = await boardOf(laptop, 'home');
    const changed = [await laptop.projects.settle(), await phone.projects.settle()];
    await syncAll(laptop, phone);

    // Assert
    // Tape and Sand each went first into an empty Doing: their order is by id.
    const sorted = (board: Record<string, string[]>) =>
      Object.fromEntries(Object.entries(board).map(([column, titles]) => [column, [...titles].sort()]));
    expect(Object.keys(shownBefore)).toEqual(['To do', 'Done', 'Doing']);
    expect(sorted(shownBefore)).toEqual({ 'To do': [], Done: ['Paint ✓'], Doing: ['Sand', 'Tape ✓'] });
    expect(changed[0]).toBe(2);
    for (const on of [laptop, phone]) {
      expect(sorted(await boardOf(on, 'home'))).toEqual({ 'To do': [], Done: ['Paint'], Doing: ['Sand ✓', 'Tape ✓'] });
      // Sand entered Doing before Doing became last: done from when it became last, the same on both devices.
      expect((await taskOn(on, sand?.id ?? '')).completedAt).toBe(reordered);
      expect((await taskOn(on, tape?.id ?? '')).completedAt).toBe(tapeStarted);
    }
    expect(started).toBeLessThan(reordered);
    expect(await laptop.projects.settle()).toBe(0);
    expect(await phone.projects.settle()).toBe(0);
    expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
  });

  it('given a task moved into the new last column after the reorder it did not know of, when settled, then it is done from its move', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock);
    const [paint] = await tasksIn(laptop, clock, 'Paint');
    await syncAll(laptop, phone);
    const doing = await columnId(laptop, 'home', 'Doing');
    clock.advance(60_000);
    await phone.projects.moveColumn('home', doing, 2);
    clock.advance(60_000);
    const moved = clock.now().getTime();
    await laptop.workItems.moveTask(paint?.id ?? '', { column: doing });
    clock.advance(60_000);

    // Act
    await syncAll(laptop, phone);
    await phone.projects.settle();
    await syncAll(phone, laptop);

    // Assert
    for (const on of [laptop, phone]) {
      expect(await taskOn(on, paint?.id ?? '')).toMatchObject({ columnId: doing, done: true, completedAt: moved });
    }
  });

  it('given a column and a done state merged from two sides, when settled, then the done state follows the column', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const [paint, sand] = await tasksIn(laptop, clock, 'Paint', 'Sand');
    const done = await columnId(laptop, 'home', 'Done');
    const at = clock.now().getTime();
    // Paint in Done without its completion; Sand in To do with one: what two changes at one time can merge into.
    await forge(laptop, paint?.id ?? '', { column: done, completedAt: null }, at);
    await forge(laptop, sand?.id ?? '', { completedAt: at - 1 }, at);
    clock.advance(60_000);

    // Act
    const changed = await laptop.projects.settle();

    // Assert
    expect(changed).toBe(2);
    expect(await taskOn(laptop, paint?.id ?? '')).toMatchObject({ done: true, completedAt: at });
    expect(await taskOn(laptop, sand?.id ?? '')).toMatchObject({ done: false, completedAt: null });
    expect(await laptop.projects.settle()).toBe(0);
  });
});

describe('work items moved on an agent device (UC-34 actors, the System Requirements Document §7)', () => {
  /** A full device with Work, under PROJECT_A_KEY_ID, its board To do and Done, and an agent device given it. */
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
    const task = await laptop.workItems.createTask({ project: 'work', title: 'Triage' });
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(vault, clock, { agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();
    return { clock, laptop, agent, task };
  }

  it('given an agent device, when it moves a task of its project into the last column and back, then a full device shows each state', async () => {
    // Arrange
    const { laptop, agent, task } = await withAgent();
    const done = await columnId(agent, 'work', 'Done');

    // Act
    await agent.workItems.moveTask(task.id, { column: done });
    await syncAll(agent, laptop);
    const finished = await boardOf(laptop, 'work');
    await agent.workItems.reopenTask(task.id);
    await syncAll(agent, laptop);

    // Assert
    expect(finished).toEqual({ 'To do': [], Done: ['Triage ✓'] });
    expect(await boardOf(laptop, 'work')).toEqual({ 'To do': ['Triage'], Done: [] });
    expect(laptop.engine.state.rejected).toBe(0);
  });

  it('given a done state that does not match its column on an agent device, when settled, then nothing is saved: full devices settle it', async () => {
    // Arrange
    const { clock, agent, task } = await withAgent();
    await forge(agent, task.id, { completedAt: clock.now().getTime() }, clock.now().getTime());
    const before = await agent.items.get(task.id);

    // Act
    const changed = await agent.projects.settle();

    // Assert
    expect(changed).toBe(0);
    expect((await agent.items.get(task.id))?.body).toEqual(before?.body);
  });
});
