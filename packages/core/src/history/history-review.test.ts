import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import type { Notes } from '../notes/notes';
import { ColumnNotFoundError } from '../projects/board-columns';
import { Comments } from '../projects/comments';
import { VaultInbox } from '../projects/inbox';
import { MilestoneNotFoundError, MilestoneTitleTakenError, Milestones } from '../projects/milestones';
import { joinProjectWorkItems } from '../projects/project-deletion';
import {
  BOARD_COLUMN_KIND,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from '../projects/project-records';
import { ProjectViews } from '../projects/project-views';
import { Projects } from '../projects/projects';
import { IssueProjectNeededError } from '../projects/task-fields';
import { ViewLimitReachedError } from '../projects/views';
import { readWorkItemRecord } from '../projects/work-item-records';
import { WorkItems } from '../projects/work-items';
import { RemoteUnavailableError } from '../remotes/errors';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { storedKeyRing } from '../sync/sync-sources';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { VaultTrash } from '../trash/vault-trash';
import { AgentKeyStore } from '../vault/agent-keys';
import { AGENT_CANNOT_UNDO, ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import {
  HistoryEntryAmbiguousError,
  HistoryChangedSinceError,
  HistoryItemGoneError,
  HistoryItemInTrashError,
  HistoryNothingToUndoError,
  HistoryProjectGoneError,
} from './history-errors';
import { HISTORY_ENTRY_KIND } from './history-records';
import { HistoryReview, type HistoryLine } from './history-review';
import { ItemHistory } from './item-history';

// UC-69, reviewing and undoing an item's history (FR-HI-02 to FR-HI-05), over real records, keys and sync: the history of
// a task, an issue with its comments, a milestone, a project and a view, newest first, 50 at a time (step 1); a device's
// changes across the vault, an agent device's as far as it holds them; undoing each kind of change through the item's own
// write path, recorded as an entry naming the one it undoes (steps 2 and 3, decision 3), AF-01's question, AF-02's
// comments, and an agent device refused (AF-04); and the entries removed after a year and with their item (AF-03).

const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

const DAY = 86_400_000;

const NO_NOTES = {
  trashEntries: () => Promise.resolve([]),
  restore: () => Promise.reject(new Error('no notes')),
  deletePermanently: () => Promise.reject(new Error('no notes')),
} as unknown as Pick<Notes, 'trashEntries' | 'restore' | 'deletePermanently'>;

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  { name = 'Device', agentKeys }: { name?: string; agentKeys?: Map<string, Uint8Array> } = {},
) {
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
    client: agentKeys === undefined ? 'App' : 'Cli',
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
  const milestones: Milestones = new Milestones({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    workItems: () => workItems,
    history,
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
    milestones: () => milestones,
  });
  const views: ProjectViews = new ProjectViews({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    workItems: () => workItems,
    history,
    clock,
  });
  const projects: Projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: joinProjectWorkItems(workItems.project, milestones.project),
    views,
    history,
  });
  const comments = new Comments({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    device: () => Promise.resolve(signing),
    devices: (deviceId) => engine.deviceOf(deviceId),
    history,
    clock,
  });
  const trash = new VaultTrash({ notes: NO_NOTES, projects, workItems, milestones });
  const review = new HistoryReview({
    history: () => history,
    items: () => Promise.resolve(items),
    devices: (deviceId) => engine.deviceOf(deviceId),
    device: () => Promise.resolve(signing),
    keys,
    targets: () => ({ workItems, milestones, projects, views, comments, trash }),
    clock,
  });
  return {
    id,
    engine,
    items,
    history,
    review,
    workItems,
    milestones,
    projects,
    views,
    comments,
    trash,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
  };
}

type Device = Awaited<ReturnType<typeof device>>;

/** A laptop holding the Inbox, the normal project Home (`home`) and the issue project Mosaic app (`app`), synced. */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  const home = await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  await laptop.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, home, app };
}

/** A step of the clock between two changes, so their entries are told apart by time. */
function later(clock: FakeClock) {
  clock.advance(60_000);
}

async function titleOf(on: Device, id: string): Promise<string | undefined> {
  return (await on.workItems.task(id))?.title;
}

/** The entries of `id`'s history, newest first, each as its action and its changes' words. */
async function said(on: Device, id: string): Promise<string[]> {
  return (await on.review.itemHistory(id)).entries.map(
    (line) =>
      `${line.action}: ${line.changes.map((change) => `${change.label} ${change.old} → ${change.new}`).join('; ')}`,
  );
}

function only<T>(list: readonly T[]): T {
  const [first] = list;
  if (first === undefined || list.length !== 1) {
    throw new Error(`expected one, got ${String(list.length)}`);
  }
  return first;
}

async function newest(on: Device, id: string): Promise<HistoryLine> {
  const [line] = (await on.review.itemHistory(id)).entries;
  if (line === undefined) {
    throw new Error('no entry');
  }
  return line;
}

describe("an item's history (UC-69 step 1, FR-HI-02)", () => {
  it('given a task made and changed, when its history is read, then its entries are newest first, each with its device, time and fields in words', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({
      project: 'home',
      title: 'Paint',
      description: '# Hall\n\nTwo coats.',
    });
    later(clock);
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall', addTags: ['DIY'], estimate: 3 });
    later(clock);
    await laptop.workItems.completeTask(task.id);

    // Act
    const page = await laptop.review.itemHistory(task.id);

    // Assert
    expect(page.more).toBe(false);
    expect(page.entries.map((line) => line.action)).toEqual(['changed', 'changed', 'created']);
    expect(page.entries.map((line) => line.at.getTime())).toEqual([
      clock.now().getTime(),
      clock.now().getTime() - 60_000,
      clock.now().getTime() - 120_000,
    ]);
    const [done, edited, created] = page.entries;
    expect(done?.changes.map((change) => change.label)).toEqual(['Column', 'Done']);
    expect(done?.changes.find((change) => change.field === 'column')).toMatchObject({ old: 'To do', new: 'Done' });
    expect(edited?.changes).toEqual([
      { field: 'estimate', label: 'Estimate', old: 'none', new: '3 sessions' },
      { field: 'tag:diy', label: 'Tag', old: 'none', new: 'DIY' },
      { field: 'title', label: 'Title', old: 'Paint', new: 'Paint the hall' },
    ]);
    expect(created?.changes.find((change) => change.field === 'description')?.new).toBe('# Hall Two coats.');
    expect(created?.device).toEqual({ id: laptop.id, name: 'Laptop', agent: false, removed: false, current: true });
    expect(created?.item).toMatchObject({
      id: task.id,
      kind: 'task',
      name: 'Paint the hall',
      exists: true,
      projectKey: 'home',
    });
    expect(created?.undoneBy).toBeNull();
  });

  it("given an issue with comments, when its history is read, then its comments' entries are among its own, each saying which comment", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    later(clock);
    const comment = await laptop.comments.add(issue.id, 'It fails on **Safari** only.');
    later(clock);
    await laptop.comments.edit(comment.id, 'It fails on Safari and Firefox.');

    // Act
    const page = await laptop.review.itemHistory(issue.id);

    // Assert
    expect(page.entries.map((line) => [line.action, line.comment?.id ?? null])).toEqual([
      ['changed', comment.id],
      ['created', comment.id],
      ['created', null],
    ]);
    expect(page.entries[0]?.comment?.excerpt).toBe('It fails on Safari and Firefox.');
    expect(page.entries[0]?.changes).toEqual([
      { field: 'body', label: 'Text', old: 'It fails on **Safari** only.', new: 'It fails on Safari and Firefox.' },
    ]);
    expect(page.entries[0]?.item).toMatchObject({ kind: 'comment', issueId: issue.id });
  });

  it("given a milestone, a project and a view changed, when each one's history is read, then it lists that item's entries only", async () => {
    // Arrange
    const { clock, laptop, app } = await setUp();
    const beta = await laptop.milestones.create('app', { title: 'Beta', dueDate: '2027-01-15' });
    later(clock);
    await laptop.milestones.edit(beta.id, { title: 'Beta 1' });
    later(clock);
    await laptop.milestones.close(beta.id);
    await laptop.projects.rename('app', { name: 'Mosaic' });
    const [board] = await laptop.views.list('app');
    if (board === undefined) {
      throw new Error('no view');
    }
    await laptop.views.edit(board.id, {
      sorting: { field: 'due', direction: 'desc' },
      grouping: { field: 'milestone' },
    });

    // Act
    const milestone = await said(laptop, beta.id);
    const project = await said(laptop, app.id);
    const view = await said(laptop, board.id);

    // Assert
    expect(milestone).toEqual([
      'changed: State Open → Closed',
      'changed: Title Beta → Beta 1',
      'created: Due date none → 2027-01-15; Project none → Mosaic; Title none → Beta',
    ]);
    expect(project).toEqual(['changed: Name Mosaic app → Mosaic', 'created: Key none → app; Name none → Mosaic app']);
    expect(await laptop.review.item(board.id)).toMatchObject({ kind: 'view', name: 'Board', exists: true });
    expect(view[0]).toBe('changed: Grouping none → by milestone; Sorting none → by due date, descending');
    expect(view[1]).toMatch(/^created: Name none → Board; Project none → Mosaic; .*Type none → Board/u);
  });

  it('given a long history, when it is read, then 50 entries show at a time, and showing more shows the rest', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Count 0' });
    for (let n = 1; n <= 60; n++) {
      clock.advance(1_000);
      await laptop.workItems.editTask(task.id, { title: `Count ${String(n)}` });
    }

    // Act
    const first = await laptop.review.itemHistory(task.id);
    const all = await laptop.review.itemHistory(task.id, { limit: 100 });

    // Assert
    expect(first.entries).toHaveLength(50);
    expect(first.more).toBe(true);
    expect(first.entries[0]?.changes[0]?.new).toBe('Count 60');
    expect(all.entries).toHaveLength(61);
    expect(all.more).toBe(false);
  });

  it('given changes by an agent device, a removed device and one the list cannot name, when they are listed, then each device is named so', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await phone.engine.sync();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    await laptop.engine.sync();
    await phone.engine.sync();
    later(clock);
    await phone.workItems.editTask(task.id, { title: 'Paint the hall' });
    await phone.engine.sync();
    await laptop.engine.sync();
    await vault.remote.removeDevice(phone.id);
    // The device list read before is kept a minute.
    clock.advance(61_000);

    // Act
    const removed = await newest(laptop, task.id);
    vi.spyOn(vault.remote, 'listDevices').mockRejectedValue(new RemoteUnavailableError());
    const offline = await newest(phone, task.id);

    // Assert
    expect(removed.device).toMatchObject({ id: phone.id, name: 'another device', removed: true, current: false });
    expect(offline.device).toMatchObject({ name: 'another device', removed: false, current: true });
  });
});

/** A laptop with the issue project Ops under PROJECT_A_KEY_ID, given to an agent device, and Secret, which it is not. */
async function withAgent() {
  const { vault, clock, laptop } = await setUp();
  const ops = await laptop.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeProjectRecord(
      { kind: 'Issue', name: 'Ops', key: 'ops', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
      1,
    ),
  });
  for (const [position, column] of ['To do', 'Closed'].entries()) {
    await laptop.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeBoardColumnRecord({ project: ops.itemId, name: column, position }, 1),
    });
  }
  await laptop.engine.save({
    kind: ISSUE_COUNTER_KIND,
    name: ISSUE_COUNTER_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeIssueCounterRecord({ project: ops.itemId, nextNumber: 1 }, 1),
  });
  const secret = await laptop.workItems.createIssue({ project: 'app', title: 'Rotate the secret' });
  const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
  await laptop.engine.sync();
  const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
  if (key === undefined) {
    throw new Error('no key');
  }
  const agent = await device(vault, clock, { name: 'Agent', agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  await agent.engine.sync();
  later(clock);
  return { vault, clock, laptop, agent, issue, secret };
}

describe("a device's changes (UC-69 step 1, FR-HI-03) and agent devices (AF-04)", () => {
  it("given an agent device's changes, when a full device lists them, then they are its entries across the vault, newest first, each naming its item, marked as an agent's", async () => {
    // Arrange
    const { clock, laptop, agent, issue } = await withAgent();
    await agent.workItems.editTask(issue.id, { title: 'Rotate the keys now' });
    later(clock);
    const comment = await agent.comments.add(issue.id, 'Done on staging.');
    await agent.engine.sync();
    await laptop.engine.sync();

    // Act
    const page = await laptop.review.deviceChanges(agent.id);

    // Assert
    expect(page.entries.map((line) => [line.item.kind, line.item.name, line.action])).toEqual([
      ['comment', 'Done on staging.', 'created'],
      ['issue', 'Rotate the keys now', 'changed'],
    ]);
    expect(page.entries[0]?.item.id).toBe(comment.id);
    expect(page.entries.every((line) => line.device.agent && line.device.name === 'Agent')).toBe(true);
    expect(await laptop.review.devicesSeen()).toEqual(expect.arrayContaining([laptop.id, agent.id]));
    expect(page.more).toBe(false);
  });

  it("given an agent device, when it reviews, then it reads the history of its projects' items and its own changes, never another project's", async () => {
    // Arrange
    const { clock, laptop, agent, issue, secret } = await withAgent();
    await laptop.workItems.editTask(secret.id, { title: 'Rotate the secret now' });
    await laptop.workItems.editTask(issue.id, { title: 'Rotate the keys today' });
    await laptop.engine.sync();
    await agent.engine.sync();
    later(clock);
    await agent.workItems.editTask(issue.id, { dueDate: '2027-01-04' });

    // Act
    const history = await said(agent, issue.id);
    const laptops = await agent.review.deviceChanges(laptop.id);
    const own = await agent.review.deviceChanges(agent.id);
    const secrets = await agent.review.itemHistory(secret.id);

    // Assert
    expect(history).toEqual([
      'changed: Due date none → 2027-01-04',
      'changed: Title Rotate the keys → Rotate the keys today',
      expect.stringMatching(/^created: /u) as unknown as string,
    ]);
    expect(laptops.entries.every((line) => line.item.id === issue.id)).toBe(true);
    expect(laptops.entries).toHaveLength(2);
    expect(only(own.entries).device.current).toBe(true);
    expect(secrets.entries).toEqual([]);
  });

  it('given an agent device, when it asks to undo a change, then it is refused, naming the rule, and nothing changes (AF-04)', async () => {
    // Arrange
    const { agent, issue } = await withAgent();
    await agent.workItems.editTask(issue.id, { title: 'Rotate the keys now' });
    const entry = await newest(agent, issue.id);

    // Act
    const undoing = agent.review.undo(entry.id);

    // Assert
    await expect(undoing).rejects.toThrow(new AgentDeviceRefusedError(AGENT_CANNOT_UNDO));
    expect(await titleOf(agent, issue.id)).toBe('Rotate the keys now');
  });
});

describe('a change named by the start of its id (FR-CL-05, UC-70 AF-03)', () => {
  it('given two changes whose ids share their first 8 characters, when found or undone by them, then it is refused listing both; a shorter start names the rule', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    later(clock);
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall' });
    const ids = ['abcd0000-0001-4000-8000-000000000000', 'abcd0000-0002-4000-8000-000000000000'];
    // The device's own entries, given ids that share their first 8 characters.
    const review = new HistoryReview({
      history: () => ({
        all: async () => (await laptop.history.all()).map((entry, index) => ({ ...entry, id: ids[index] ?? entry.id })),
      }),
      items: () => Promise.resolve(laptop.items),
      devices: (deviceId) => laptop.engine.deviceOf(deviceId),
      device: () => Promise.resolve({ id: laptop.id }),
      keys: { requireFullDevice: () => Promise.resolve() },
      targets: () => ({
        workItems: laptop.workItems,
        milestones: laptop.milestones,
        projects: laptop.projects,
        views: laptop.views,
        comments: laptop.comments,
        trash: laptop.trash,
      }),
      clock,
    });

    // Act
    const finding = review.find('ABCD0000');
    const undoing = review.undo('abcd0000');
    const short = review.find('abcd');

    // Assert
    await expect(finding).rejects.toBeInstanceOf(HistoryEntryAmbiguousError);
    await expect(finding).rejects.toMatchObject({
      code: 'history-entry-ambiguous',
      matches: [
        { id: ids[0], kind: 'change', title: expect.stringMatching(/^2026-12-12T\d\d:\d\d:\d\d\.\d{3}Z: /u) as string },
        { id: ids[1], kind: 'change', title: expect.stringMatching(/^2026-12-12T/u) as string },
      ],
    });
    await expect(undoing).rejects.toBeInstanceOf(HistoryEntryAmbiguousError);
    await expect(short).rejects.toMatchObject({ code: 'id-prefix-too-short' });
    expect(await titleOf(laptop, task.id)).toBe('Paint the hall');
  });
});

describe('undoing a change (UC-69 steps 2 and 3, FR-HI-04)', () => {
  it("given a task's edit, when it is undone, then every field it changed is back, recorded as an entry naming it, which can itself be undone", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', tags: ['home'] });
    later(clock);
    await laptop.workItems.editTask(task.id, {
      title: 'Paint the hall',
      dueDate: '2027-01-10',
      addTags: ['DIY'],
      removeTags: ['home'],
    });
    const edit = await newest(laptop, task.id);
    later(clock);

    // Act
    const { entry } = await laptop.review.undo(edit.id.slice(0, 8));

    // Assert
    const undone = await laptop.workItems.task(task.id);
    expect(undone).toMatchObject({ title: 'Paint', dueDate: null, tags: ['home'] });
    const undo = await newest(laptop, task.id);
    expect(undo.undoes).toBe(edit.id);
    expect(entry.undoneBy).toMatchObject({ id: undo.id, device: { name: 'Laptop' } });
    expect(undo.changes.map((change) => [change.label, change.new])).toEqual([
      ['Due date', 'none'],
      ['Tag', 'none'],
      ['Tag', 'home'],
      ['Title', 'Paint'],
    ]);

    // Act: the undo undone
    later(clock);
    await laptop.review.undo(undo.id);

    // Assert
    expect(await laptop.workItems.task(task.id)).toMatchObject({ title: 'Paint the hall', tags: ['DIY'] });
    expect((await newest(laptop, task.id)).undoes).toBe(undo.id);
  });

  it('given changes made since to a field the undo restores, when it is undone, then those fields are named with their values, and restoring anyway restores every field (AF-01)', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    later(clock);
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall', estimate: 2 });
    const first = await newest(laptop, task.id);
    later(clock);
    await laptop.workItems.editTask(task.id, { title: 'Paint the whole hall' });

    // Act
    const asking = laptop.review.undo(first.id);

    // Assert
    const question = await asking.catch((error: unknown) => error);
    expect(question).toBeInstanceOf(HistoryChangedSinceError);
    expect((question as HistoryChangedSinceError).fields).toEqual([
      { field: 'title', label: 'Title', current: 'Paint the whole hall', restored: 'Paint' },
    ]);
    expect((question as HistoryChangedSinceError).message).toBe(
      'Changed since: Title. Undo it anyway to restore it too.',
    );
    expect(await laptop.workItems.task(task.id)).toMatchObject({ title: 'Paint the whole hall', estimate: 2 });

    // Act: restored anyway
    await laptop.review.undo(first.id, { anyway: true });

    // Assert
    expect(await laptop.workItems.task(task.id)).toMatchObject({ title: 'Paint', estimate: null });
  });

  it("given a task's creation, when it is undone, then it goes to the Trash as a deletion, whose undo restores it", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    const created = await newest(laptop, task.id);
    later(clock);

    // Act
    await laptop.review.undo(created.id);

    // Assert
    expect(await laptop.workItems.task(task.id)).toBeNull();
    const deletion = await newest(laptop, task.id);
    expect(created.undoing).toBe('deletes');
    expect(deletion).toMatchObject({
      action: 'deleted',
      undoing: 'restores',
      undoes: created.id,
      item: { inTrash: true },
    });
    expect(deletion.changes).toEqual([
      { field: 'trashedAt', label: 'Trash', old: 'Out of the Trash', new: 'In the Trash' },
    ]);

    // Act: the deletion undone
    later(clock);
    await laptop.review.undo(deletion.id);

    // Assert
    expect(await titleOf(laptop, task.id)).toBe('Paint');
    expect(await newest(laptop, task.id)).toMatchObject({ action: 'restored', undoes: deletion.id });
    await expect(laptop.review.undo(created.id)).resolves.toBeDefined();
    await expect(laptop.review.undo(created.id)).rejects.toThrow(HistoryNothingToUndoError);
  });

  it('given a task completed and an issue closed, when each is undone, then they are back in their columns, open, as completion by column says', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    later(clock);
    await laptop.workItems.completeTask(task.id);
    await laptop.workItems.completeTask(issue.id);
    const completed = await newest(laptop, task.id);
    const closed = await newest(laptop, issue.id);
    later(clock);

    // Act
    await laptop.review.undo(completed.id);
    await laptop.review.undo(closed.id);

    // Assert
    const board = await laptop.projects.board('home');
    expect(await laptop.workItems.task(task.id)).toMatchObject({ done: false, columnId: board?.columns[0]?.id });
    expect(await laptop.workItems.task(issue.id)).toMatchObject({ done: false, closeReason: null });
    expect((await newest(laptop, issue.id)).changes.find((change) => change.field === 'completedAt')?.new).toBe('Open');
  });

  it('given a task restored from the Trash, when the restoring is undone, then it goes back to the Trash', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    later(clock);
    await laptop.workItems.deleteTask(task.id);
    later(clock);
    await laptop.trash.restore(task.id);
    const restored = await newest(laptop, task.id);
    later(clock);

    // Act
    await laptop.review.undo(restored.id);

    // Assert
    expect(restored.action).toBe('restored');
    expect(await laptop.workItems.task(task.id)).toBeNull();
    expect(await newest(laptop, task.id)).toMatchObject({ action: 'deleted', undoes: restored.id });
    await expect(laptop.review.undo(restored.id)).rejects.toThrow(HistoryNothingToUndoError);
  });

  it('given a change of a task now in the Trash, when it is undone, then it is to be restored first', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    later(clock);
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall' });
    const edit = await newest(laptop, task.id);
    await laptop.workItems.deleteTask(task.id);

    // Act
    const undoing = laptop.review.undo(edit.id);

    // Assert
    await expect(undoing).rejects.toThrow(HistoryItemInTrashError);
  });

  it("given an issue deleted, then its project deleted, when the issue's deletion is undone, then its project comes back with it (UC-51 AF-04)", async () => {
    // Arrange
    const { clock, laptop, app } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    later(clock);
    await laptop.workItems.deleteTask(issue.id);
    const deletion = await newest(laptop, issue.id);
    later(clock);
    await laptop.projects.delete('app');
    later(clock);

    // Act
    await laptop.review.undo(deletion.id);

    // Assert
    expect(await laptop.projects.get('app')).toMatchObject({ id: app.id });
    expect(await titleOf(laptop, issue.id)).toBe('Fix the login');
    expect(await said(laptop, app.id)).toEqual([
      'restored: Trash In the Trash → Out of the Trash',
      'deleted: Trash Out of the Trash → In the Trash',
      'created: Key none → app; Name none → Mosaic app',
    ]);
  });

  it('given an issue deleted whose project is gone for good, when its deletion is undone, then an issue project is asked for, and it goes into the one given (UC-51 AF-05)', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    later(clock);
    await laptop.workItems.deleteTask(issue.id);
    const deletion = await newest(laptop, issue.id);
    await laptop.projects.delete('app');
    await laptop.projects.deleteFromTrash((await laptop.projects.trashEntries())[0]?.id ?? '');
    await laptop.engine.sync();

    // Act
    const asking = laptop.review.undo(deletion.id);

    // Assert
    await expect(asking).rejects.toThrow(IssueProjectNeededError);
    await laptop.review.undo(deletion.id, { project: 'web' });
    expect(await laptop.workItems.task(issue.id)).toMatchObject({ title: 'Fix the login', number: null });
  });

  it('given an issue moved to another project, when the move is undone, then it moves back, re-encrypted there; with that project gone, the undo says why', async () => {
    // Arrange
    const { clock, laptop, app } = await setUp();
    const web = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await laptop.engine.sync();
    later(clock);
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    const move = await newest(laptop, issue.id);
    later(clock);

    // Act
    await laptop.review.undo(move.id);

    // Assert
    const back = await laptop.items.get(issue.id);
    expect(readWorkItemRecord(back?.body ?? new Uint8Array())?.project).toBe(app.id);
    expect(back?.contentKeyId).toBe(app.contentKeyId);
    expect((await newest(laptop, issue.id)).changes.find((change) => change.field === 'project')).toMatchObject({
      old: 'Mosaic web',
      new: 'Mosaic app',
    });

    // Arrange: moved again, and its first project deleted
    later(clock);
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    const again = await newest(laptop, issue.id);
    await laptop.projects.delete('app', { workItems: 'trash' });
    await laptop.projects.deleteFromTrash(app.id);

    // Act
    const undoing = laptop.review.undo(again.id);

    // Assert
    await expect(undoing).rejects.toThrow(HistoryProjectGoneError);
    expect((await laptop.workItems.task(issue.id))?.projectId).toBe(web.id);
  });

  it("given a value the item no longer allows, when the undo would restore it, then the item's own refusal says why, and nothing is saved", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    // A deleted milestone.
    const beta = await laptop.milestones.create('app', { title: 'Beta' });
    const gamma = await laptop.milestones.create('app', { title: 'Gamma' });
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login', milestone: 'Beta' });
    later(clock);
    await laptop.workItems.editTask(issue.id, { milestone: 'Gamma', title: 'Fix the login page' });
    const toGamma = await newest(laptop, issue.id);
    await laptop.milestones.delete(beta.id);
    // A removed column.
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    const board = await laptop.projects.board('home');
    const doing = await laptop.projects.addColumn('home', 'Review');
    await laptop.workItems.moveTask(task.id, { column: doing.id });
    later(clock);
    await laptop.workItems.moveTask(task.id, { column: board?.columns[0]?.id ?? '' });
    const outOfDoing = await newest(laptop, task.id);
    await laptop.projects.removeColumn('home', doing.id);
    // A title taken.
    later(clock);
    await laptop.milestones.edit(gamma.id, { title: 'Delta' });
    const renamed = await newest(laptop, gamma.id);
    await laptop.milestones.create('app', { title: 'Gamma' });

    // Act, Assert
    await expect(laptop.review.undo(toGamma.id)).rejects.toThrow(MilestoneNotFoundError);
    expect(await laptop.workItems.task(issue.id)).toMatchObject({ title: 'Fix the login page' });
    await expect(laptop.review.undo(outOfDoing.id)).rejects.toThrow(ColumnNotFoundError);
    await expect(laptop.review.undo(renamed.id)).rejects.toThrow(MilestoneTitleTakenError);
    expect((await laptop.milestones.get(gamma.id))?.title).toBe('Delta');
  });

  it('given a deleted view whose project has 20 views now, when its deletion is undone, then the limit refuses it', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const extra = await laptop.views.add('home', { name: 'Extra', type: 'List' });
    later(clock);
    await laptop.views.delete(extra.id);
    const deletion = await newest(laptop, extra.id);
    for (let n = 2; n <= 20; n++) {
      await laptop.views.add('home', { name: `View ${String(n)}`, type: 'List' });
    }

    // Act
    const undoing = laptop.review.undo(deletion.id);

    // Assert
    await expect(undoing).rejects.toThrow(ViewLimitReachedError);
    expect(deletion.action).toBe('deleted');
  });

  it("given a view's change, creation and deletion, when each is undone, then its settings come back, it is deleted, and it comes back", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const plan = await laptop.views.add('home', { name: 'Plan', type: 'Table' });
    const created = await newest(laptop, plan.id);
    later(clock);
    await laptop.views.edit(plan.id, { sorting: { field: 'due', direction: 'asc' } });
    const sorted = await newest(laptop, plan.id);
    later(clock);

    // Act
    await laptop.review.undo(sorted.id);
    const unsorted = await laptop.views.get(plan.id);
    later(clock);
    await laptop.review.undo(created.id);
    const deleted = await laptop.views.get(plan.id);
    later(clock);
    await laptop.review.undo((await newest(laptop, plan.id)).id);

    // Assert
    expect(unsorted?.sorting).toBeNull();
    expect(deleted).toBeNull();
    expect(await laptop.views.get(plan.id)).toMatchObject({ name: 'Plan', type: 'Table' });
  });

  it("given a milestone's edit, creation and deletion, when each is undone, then its fields come back, it goes to the Trash, and it is restored", async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const beta = await laptop.milestones.create('app', { title: 'Beta', dueDate: '2027-01-15' });
    const created = await newest(laptop, beta.id);
    later(clock);
    await laptop.milestones.edit(beta.id, { title: 'Beta 1', dueDate: null });
    const edit = await newest(laptop, beta.id);
    later(clock);

    // Act
    await laptop.review.undo(edit.id);
    const edited = await laptop.milestones.get(beta.id);
    later(clock);
    await laptop.review.undo(created.id);
    const trashed = await laptop.milestones.get(beta.id);
    later(clock);
    await laptop.review.undo((await newest(laptop, beta.id)).id);

    // Assert
    expect(edited).toMatchObject({ title: 'Beta', dueDate: '2027-01-15' });
    expect(trashed).toBeNull();
    expect(await laptop.milestones.get(beta.id)).toMatchObject({ title: 'Beta' });
  });

  it("given a project's rename, creation and deletion, when each is undone, then its name comes back, it is deleted as asked, and it is restored", async () => {
    // Arrange
    const { clock, laptop, home } = await setUp();
    await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    later(clock);
    await laptop.projects.rename('home', { name: 'House', key: 'house' });
    const renamed = await newest(laptop, home.id);
    const created = (await laptop.review.itemHistory(home.id)).entries.at(-1);
    later(clock);

    // Act
    await laptop.review.undo(renamed.id);
    const named = await laptop.projects.get(home.id);
    later(clock);
    const asking = laptop.review.undo(created?.id ?? '').catch((error: unknown) => error);
    const question = await asking;
    await laptop.review.undo(created?.id ?? '', { workItems: 'trash' });
    const deleted = await laptop.projects.get(home.id);
    later(clock);
    await laptop.review.undo((await newest(laptop, home.id)).id);

    // Assert
    expect(named).toMatchObject({ name: 'Home', key: 'home' });
    expect(question).toMatchObject({ code: 'project-work-items-choice-required' });
    expect(deleted).toBeNull();
    expect(await laptop.projects.get(home.id)).toMatchObject({ name: 'Home' });
    expect((await laptop.workItems.tasks('home')).map((task) => task.title)).toEqual(['Paint']);
  });

  it("given a comment's deletion, edit and writing, when each is undone, then it is written back, its old text comes back, and it is deleted (AF-02)", async () => {
    // Arrange
    const { clock, laptop, agent, issue } = await withAgent();
    const comment = await laptop.comments.add(issue.id, 'It fails on Safari.');
    const written = await newest(laptop, issue.id);
    later(clock);
    await laptop.comments.edit(comment.id, 'It fails everywhere.');
    const edit = await newest(laptop, issue.id);
    later(clock);
    await laptop.comments.delete(comment.id);
    const deletion = await newest(laptop, issue.id);
    await laptop.engine.sync();
    await agent.engine.sync();
    later(clock);

    // Act
    await laptop.review.undo(deletion.id);
    await laptop.engine.sync();
    await agent.engine.sync();
    const back = await agent.comments.of(issue.id);
    later(clock);
    await laptop.review.undo(edit.id);
    const old = await laptop.comments.of(issue.id);
    later(clock);
    await laptop.review.undo(written.id);

    // Assert
    expect(deletion.action).toBe('deleted');
    expect(back.map((each) => each.body)).toEqual(['It fails everywhere.']);
    expect(old.map((each) => each.body)).toEqual(['It fails on Safari.']);
    expect(await laptop.comments.of(issue.id)).toEqual([]);
    expect((await newest(laptop, issue.id)).undoes).toBe(written.id);
  });

  it('given an item deleted permanently, when a change of it is undone, then the undo says it is gone', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    later(clock);
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall' });
    const edit = await newest(laptop, task.id);
    await laptop.workItems.deleteTask(task.id);
    await laptop.workItems.deleteFromTrash(task.id);

    // Act
    const gone = laptop.review.undo(edit.id);

    // Assert
    await expect(gone).rejects.toThrow(HistoryItemGoneError);
  });

  it('given an issue numbered by its sync, when its history is read, then the number, settled by the sync, is no entry of it', async () => {
    // Arrange
    const { laptop } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });

    // Act
    await laptop.engine.sync();

    // Assert
    expect((await laptop.workItems.task(issue.id))?.number).toBe(1);
    expect((await said(laptop, issue.id)).length).toBe(1);
  });
});

describe('entries older than a year, and those of items deleted permanently (UC-69 AF-03, FR-HI-05)', () => {
  /** An entry made at the start, and one two days later, of a task synced to the laptop, a phone and an agent. */
  async function aged() {
    const { vault, clock, laptop, agent, issue } = await withAgent();
    const start = clock.now().getTime();
    await laptop.workItems.editTask(issue.id, { title: 'Old change' });
    const old = await newest(laptop, issue.id);
    clock.advance(2 * DAY);
    await laptop.workItems.editTask(issue.id, { title: 'Recent change' });
    const recent = await newest(laptop, issue.id);
    await laptop.engine.sync();
    const phone = await device(vault, clock, { name: 'Phone' });
    await phone.engine.sync();
    await agent.engine.sync();
    // A year and a day after the first, 364 days after the second.
    clock.set(new Date(new Date(start).setUTCFullYear(new Date(start).getUTCFullYear() + 1) + DAY));
    return { vault, clock, laptop, phone, agent, issue, old, recent };
  }

  it('given an entry a year and a day old and one 364 days old, when a full device syncs, then the old one is listed nowhere and removed from the remote, the other kept', async () => {
    // Arrange
    const { vault, laptop, phone, issue, old, recent } = await aged();

    // Act
    const listed = (await laptop.review.itemHistory(issue.id)).entries.map((line) => line.id);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(listed).toContain(recent.id);
    expect(listed).not.toContain(old.id);
    expect(await vault.remote.getItem(old.id)).toBeNull();
    expect(await vault.remote.getItem(recent.id)).not.toBeNull();
    expect(await phone.items.get(old.id)).toBeNull();
    expect((await phone.review.itemHistory(issue.id)).entries.map((line) => line.id)).toContain(recent.id);
  });

  it('given an old entry, when two full devices remove it at once, then both end without it, and the later finds it gone', async () => {
    // Arrange
    const { vault, laptop, phone, old } = await aged();

    // Act
    await laptop.engine.sync();
    const report = await phone.engine.sync();

    // Assert
    expect(report.state.status).toBe('synced');
    expect(report.rejected).toBe(0);
    expect(await vault.remote.getItem(old.id)).toBeNull();
    expect(await laptop.items.get(old.id)).toBeNull();
    expect(await phone.items.get(old.id)).toBeNull();
  });

  it('given an old entry, when an agent device syncs, then it no longer lists it, and never deletes it', async () => {
    // Arrange
    const { vault, agent, issue, old } = await aged();
    const deleting = vi.spyOn(vault.remote, 'deleteItem');

    // Act
    await agent.engine.sync();

    // Assert
    expect(deleting).not.toHaveBeenCalled();
    expect(await vault.remote.getItem(old.id)).not.toBeNull();
    expect((await agent.review.itemHistory(issue.id)).entries.map((line) => line.id)).not.toContain(old.id);
  });

  it("given an issue with comments deleted permanently, when the deletion goes through, then its history and its comments' are removed from the remote and from the other devices", async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const comment = await laptop.comments.add(issue.id, 'It fails on Safari.');
    await laptop.workItems.editTask(issue.id, { title: 'Fix the login page' });
    await laptop.engine.sync();
    const phone = await device(vault, clock, { name: 'Phone' });
    await phone.engine.sync();
    const entries = (await laptop.items.ofKind(HISTORY_ENTRY_KIND)).map((item) => item.itemId);
    const issueEntries = (await laptop.review.itemHistory(issue.id)).entries.map((line) => line.id);
    await laptop.workItems.deleteTask(issue.id);
    later(clock);

    // Act
    await laptop.workItems.deleteFromTrash(issue.id);
    await laptop.engine.sync();
    // The deletion's own entry, uploaded by the same push, goes with the next.
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(issueEntries.length).toBe(3);
    for (const id of [...issueEntries, comment.id]) {
      expect(await vault.remote.getItem(id)).toBeNull();
      expect(await phone.items.get(id)).toBeNull();
    }
    const kept = (await laptop.items.ofKind(HISTORY_ENTRY_KIND)).map((item) => item.itemId);
    expect(kept.every((id) => entries.includes(id) && !issueEntries.includes(id))).toBe(true);
    expect((await vault.remote.listChanges(null)).changes.filter((change) => change.deleted !== true).length).toBe(
      (await laptop.items.all()).length,
    );
    expect(kept.length).toBeGreaterThan(0);
  });

  it("given a task the server's purge deleted, when a full device syncs, then its history is removed from the remote too", async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall' });
    await laptop.workItems.deleteTask(task.id);
    await laptop.engine.sync();
    const ids = (await laptop.history.entriesOf(task.id)).map((entry) => entry.id);
    clock.advance(31 * DAY);

    // Act
    vault.remote.purgeTrash(new Date(clock.now().getTime() - 30 * DAY));
    await laptop.engine.sync();

    // Assert
    expect(ids).toHaveLength(3);
    for (const id of ids) {
      expect(await vault.remote.getItem(id)).toBeNull();
    }
  });
});
