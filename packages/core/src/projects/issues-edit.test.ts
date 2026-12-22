import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { HISTORY_ENTRY_KIND, readHistoryEntry } from '../history/history-records';
import { ItemHistory } from '../history/item-history';
import { Notes } from '../notes/notes';
import { RemoteUnavailableError } from '../remotes/errors';
import { readFieldRecord } from '../sync/field-merge';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { TrashProjectNotNeededError } from '../trash/trash';
import { VaultTrash } from '../trash/vault-trash';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, PROJECT_B_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import { AGENT_NOT_ITS_PROJECT, ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { isDraftIssue } from './issue-numbers';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  readIssueCounterRecord,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import {
  IssueAmbiguousError,
  IssueNotFoundError,
  IssueProjectInTrashError,
  IssueProjectNeededError,
  IssueProjectNotIssueError,
  NoIssueProjectError,
  TaskDueDateRequiredError,
  TaskProjectNotNormalError,
  TaskStartAfterDueError,
  TaskTimeInvalidError,
  TaskTitleRequiredError,
  TaskTitleTooLongError,
} from './task-fields';
import { readWorkItemRecord } from './work-item-records';
import { WorkItems, type EditTask, type Task } from './work-items';

// UC-62, editing an issue (FR-IS-02, FR-IS-06, FR-HI-01), over real records, keys and sync: every detail, its due time
// (the owner's decision of 2026-12-12) and its refusals (AF-01); the history entry of each kind of change (step 2); the
// move to another issue project, a draft there numbered on its next sync, its old number never given again (step 3),
// online, offline and as other devices see it meanwhile; two devices changing it at once, a move among the changes
// (AF-03); finding it by its reference, `app#12`; and agent devices (AF-04, §7). The milestone is UC-65's. With them,
// restoring an issue from the Trash whose issue project is in the Trash, which comes back with it, or gone for good,
// when it goes into an issue project picked (UC-51 AF-04, AF-05, FR-TR-03): never into the Inbox.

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
  notes: Notes;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
}

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  {
    name = 'Device',
    agentKeys,
    newId,
  }: { name?: string; agentKeys?: Map<string, Uint8Array>; newId?: () => string } = {},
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
    ...(newId === undefined ? {} : { newId }),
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
  const notes = new Notes({
    vault: () => Promise.resolve(folder),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
  return {
    id,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects,
    workItems,
    history,
    notes,
    engine,
    items,
  };
}

/**
 * A vault with a laptop holding the Inbox, a normal project Home, and the issue projects Mosaic app (`app`) and Mosaic
 * web (`web`), and the issue app#1, Fix the login, synced.
 */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  const home = await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  const web = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
  const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
  await laptop.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, home, app, web, issue };
}

/** The setting up, and a phone holding what the laptop synced. */
async function twoDevices() {
  const set = await setUp();
  const phone = await device(set.vault, set.clock, { name: 'Phone' });
  await phone.engine.sync();
  return { ...set, phone };
}

async function issueOn(on: Device, id: string): Promise<Task> {
  const issue = await on.workItems.task(id);
  if (issue === null) {
    throw new Error('no issue');
  }
  return issue;
}

/** The titles of the work items in each column of the project's board, first column first. */
async function boardOf(on: Device, key: string): Promise<Record<string, string[]>> {
  const board = await on.workItems.taskBoard(key);
  return Object.fromEntries((board?.columns ?? []).map((column) => [column.name, column.tasks.map((t) => t.title)]));
}

/** The issue counter's next number as the remote holds it, read through `on`'s copy once synced. */
async function remoteNextNumber(on: Device, projectId: string): Promise<number | null> {
  await on.engine.sync();
  for (const item of await on.items.ofKind(ISSUE_COUNTER_KIND)) {
    const counter = readIssueCounterRecord(item.body);
    if (counter?.project === projectId) {
      return counter.nextNumber;
    }
  }
  return null;
}

/** The content key each history entry of `itemId` is saved under, oldest first. */
/** A time after every field of `body` was written. */
function clock2(body: Uint8Array): number {
  return Math.max(...Object.values(readFieldRecordOf(body))) + 1;
}

function readFieldRecordOf(body: Uint8Array): Record<string, number> {
  return Object.fromEntries(
    Object.entries(readFieldRecord(body)?.fields ?? {}).map(([name, field]) => [name, field.t]),
  );
}

async function entryKeys(on: Device, itemId: string): Promise<string[]> {
  const held = (await on.items.ofKind(HISTORY_ENTRY_KIND))
    .map((item) => ({ item, entry: readHistoryEntry(item.itemId, item.body) }))
    .filter(({ entry }) => entry?.item === itemId)
    .sort((a, b) => (a.entry?.at ?? 0) - (b.entry?.at ?? 0));
  return held.map(({ item }) => item.contentKeyId);
}

describe('editing an issue (UC-62 steps 1 and 2, FR-IS-02)', () => {
  it('given an issue, when every detail is edited, then it holds them, and it is still the same numbered issue', async () => {
    // Arrange
    const { laptop, app, issue } = await setUp();
    await laptop.notes.create({ name: 'Login', folder: '' });
    await laptop.workItems.editTask(issue.id, { addTags: ['bug'] });

    // Act
    const edited = await laptop.workItems.editTask(issue.id, {
      title: ' Fix the login page ',
      description: 'Since **12.3**',
      startDate: '2026-12-14',
      dueDate: '2026-12-20',
      dueTime: '18:00',
      addTags: ['UI'],
      removeTags: ['BUG'],
      estimate: 3,
      addLinks: ['Login'],
    });

    // Assert
    expect(edited).toMatchObject({
      kind: 'Issue',
      number: 1,
      projectId: app.id,
      title: 'Fix the login page',
      description: 'Since **12.3**',
      startDate: '2026-12-14',
      dueDate: '2026-12-20',
      dueTime: '18:00',
      tags: ['UI'],
      estimate: 3,
      recurrence: null,
    });
    expect(edited.links.map((link) => link.path)).toEqual(['Login.md']);
  });

  it('given an issue labelled, when the label is added in another case, then it is one label, spelled as added last', async () => {
    const { laptop, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { addTags: ['bug'] });

    const edited = await laptop.workItems.editTask(issue.id, { addTags: ['BUG', 'ui'] });

    expect(edited.tags).toEqual(['BUG', 'ui']);
  });

  it('given an issue, when its subtasks are added, ticked, reworded, moved and removed, then its checklist holds the changes', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.addSubtask(issue.id, 'Reproduce');
    const two = await laptop.workItems.addSubtask(issue.id, 'Fix');
    const [first, second] = two.subtasks;

    // Act
    await laptop.workItems.setSubtaskDone(issue.id, first?.id ?? '', true);
    await laptop.workItems.renameSubtask(issue.id, second?.id ?? '', 'Fix the form');
    await laptop.workItems.moveSubtask(issue.id, second?.id ?? '', 0);
    await laptop.workItems.addSubtask(issue.id, 'Ship');
    const edited = await laptop.workItems.removeSubtask(issue.id, first?.id ?? '');

    // Assert
    expect(edited.subtasks.map(({ text, done }) => [text, done])).toEqual([
      ['Fix the form', false],
      ['Ship', false],
    ]);
  });

  it('given an issue with a due time, when its due time or due date is cleared, then it is due on the day, or not at all', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { dueDate: '2026-12-20', dueTime: '09:30' });

    // Act
    const onTheDay = await laptop.workItems.editTask(issue.id, { dueTime: null });
    await laptop.workItems.editTask(issue.id, { dueTime: '10:00' });
    const undated = await laptop.workItems.editTask(issue.id, { dueDate: null, dueTime: null });

    // Assert
    expect(onTheDay).toMatchObject({ dueDate: '2026-12-20', dueTime: null });
    expect(undated).toMatchObject({ dueDate: null, dueTime: null });
  });

  it('given a due time, when an issue is created, then it keeps it, as a task does (the owner’s decision of 2026-12-12)', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const created = await laptop.workItems.createIssue({
      project: 'app',
      title: 'Release 1.0',
      dueDate: '2026-12-20',
      dueTime: '18:00',
    });
    const fromAnyForm = await laptop.workItems.createWorkItem({
      project: 'web',
      title: 'Deploy',
      dueDate: '2026-12-21',
      dueTime: '08:15',
    });

    // Assert
    expect(created).toMatchObject({ kind: 'Issue', dueDate: '2026-12-20', dueTime: '18:00' });
    expect(fromAnyForm).toMatchObject({ kind: 'Issue', dueDate: '2026-12-21', dueTime: '08:15' });
  });

  it.each([
    ['an empty title', { title: '  ' }, TaskTitleRequiredError],
    ['a title of 201 characters', { title: 'x'.repeat(201) }, TaskTitleTooLongError],
    ['a start after the due date', { startDate: '2026-12-21', dueDate: '2026-12-20' }, TaskStartAfterDueError],
    ['a due time without a due date', { dueTime: '18:00' }, TaskDueDateRequiredError],
    ['a due time not written HH:MM', { dueDate: '2026-12-20', dueTime: '6pm' }, TaskTimeInvalidError],
  ] as [string, EditTask, new () => Error][])(
    'given an issue, when it is given %s, then it is refused saying why, and unchanged (AF-01)',
    async (_case, changes, refusal) => {
      // Arrange
      const { laptop, issue } = await setUp();
      const before = await issueOn(laptop, issue.id);

      // Act
      const editing = laptop.workItems.editTask(issue.id, changes);

      // Assert
      await expect(editing).rejects.toBeInstanceOf(refusal);
      expect(await issueOn(laptop, issue.id)).toEqual(before);
      expect(await laptop.history.entriesOf(issue.id)).toHaveLength(1);
    },
  );

  it('given an issue, when it is given a title of 200 characters, then it is kept whole (AF-01)', async () => {
    const { laptop, issue } = await setUp();

    const edited = await laptop.workItems.editTask(issue.id, { title: 'é'.repeat(200) });

    expect(edited.title).toBe('é'.repeat(200));
  });

  it('given an issue, when it is made to repeat, then it is refused: an issue never repeats (FR-IS-02)', async () => {
    const { laptop, issue } = await setUp();

    const repeating = laptop.workItems.setRecurrence(issue.id, { kind: 'AfterCompletion', daysAfterCompletion: 3 });

    await expect(repeating).rejects.toMatchObject({ code: 'issue-cannot-repeat' });
  });
});

describe("an issue's history (UC-62 step 2, FR-HI-01)", () => {
  /** Each kind of change of an issue, made on `on`, and the fields its entry names. */
  const kinds: [string, (on: Device, id: string) => Promise<unknown>, string[]][] = [
    ['its title', (on, id) => on.workItems.editTask(id, { title: 'Fix the login page' }), ['title']],
    ['its description', (on, id) => on.workItems.editTask(id, { description: 'Steps' }), ['description']],
    ['its start date', (on, id) => on.workItems.editTask(id, { startDate: '2026-12-14' }), ['startDate']],
    [
      'its due date and time',
      (on, id) => on.workItems.editTask(id, { dueDate: '2026-12-20', dueTime: '18:00' }),
      ['dueDate', 'dueTime'],
    ],
    ['a label added', (on, id) => on.workItems.editTask(id, { addTags: ['UI'] }), ['tag:ui']],
    ['a label removed', (on, id) => on.workItems.editTask(id, { removeTags: ['BUG'] }), ['tag:bug']],
    ['its estimate', (on, id) => on.workItems.editTask(id, { estimate: 2 }), ['estimate']],
    ['a note linked', (on, id) => on.workItems.editTask(id, { addLinks: ['Login'] }), ['link:']],
    ['a subtask added', (on, id) => on.workItems.addSubtask(id, 'Ship'), [':text', ':done', ':position']],
    [
      'a subtask ticked',
      async (on, id) => on.workItems.setSubtaskDone(id, (await issueOn(on, id)).subtasks[0]?.id ?? '', true),
      [':done'],
    ],
    [
      'a subtask reworded',
      async (on, id) => on.workItems.renameSubtask(id, (await issueOn(on, id)).subtasks[0]?.id ?? '', 'Reproduce it'),
      [':text'],
    ],
    [
      'a subtask removed',
      async (on, id) => on.workItems.removeSubtask(id, (await issueOn(on, id)).subtasks[0]?.id ?? ''),
      [':text'],
    ],
    [
      'its project',
      (on, id) => on.workItems.editTask(id, { project: 'web' }),
      // Its position, the first in an empty column as in its own, is the same.
      ['column', 'number', 'project'],
    ],
  ];

  it.each(kinds)(
    'given an issue, when %s changes, then a signed entry of its history names each changed field, old and new',
    async (_case, change, fields) => {
      // Arrange
      const { laptop, clock, issue } = await setUp();
      await laptop.notes.create({ name: 'Login', folder: '' });
      await laptop.workItems.editTask(issue.id, { addTags: ['bug'] });
      await laptop.workItems.addSubtask(issue.id, 'Reproduce');
      const before = await laptop.history.entriesOf(issue.id);
      clock.advance(1_000);

      // Act
      await change(laptop, issue.id);

      // Assert
      const entries = await laptop.history.entriesOf(issue.id);
      expect(entries).toHaveLength(before.length + 1);
      const last = entries.at(-1);
      expect(last?.device).toBe(laptop.id);
      const named = Object.keys(last?.changes ?? {});
      for (const field of fields) {
        expect(named.some((name) => name === field || name.startsWith(field) || name.endsWith(field))).toBe(true);
      }
      expect(named).toHaveLength(fields.length);
      for (const each of Object.values(last?.changes ?? {})) {
        expect(each.old).not.toEqual(each.new);
      }
    },
  );

  it('given an issue moved, when its history is read, then the move says its old and new project and number, and its old entries follow it under the new key', async () => {
    // Arrange
    const { laptop, clock, app, web, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { title: 'Fix the login page' });
    clock.advance(1_000);

    // Act
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    await laptop.engine.sync();

    // Assert
    const entries = await laptop.history.entriesOf(issue.id);
    expect(entries.at(-1)?.changes).toMatchObject({
      project: { old: app.id, new: web.id },
      number: { old: 1, new: null },
    });
    // Re-encrypted by the sync that uploads the move (the owner's decision of 2026-12-12, moved-work-item-records.ts).
    expect(await entryKeys(laptop, issue.id)).toEqual([web.contentKeyId, web.contentKeyId, web.contentKeyId]);
  });
});

describe('moving an issue to another issue project (UC-62 step 3, FR-IS-06)', () => {
  it("given an issue, when it is moved, then it is a draft at the end of that board's first column, and its next sync numbers it there", async () => {
    // Arrange
    const { laptop, app, web, issue } = await setUp();
    await laptop.workItems.createIssue({ project: 'web', title: 'Add dark mode' });
    await laptop.engine.sync();

    // Act
    const moved = await laptop.workItems.editTask(issue.id, { project: 'web' });
    await laptop.engine.sync();

    // Assert
    expect(moved).toMatchObject({ projectId: web.id, number: null, done: false });
    expect(await boardOf(laptop, 'web')).toEqual({
      'To do': ['Add dark mode', 'Fix the login'],
      Doing: [],
      Closed: [],
    });
    expect(await boardOf(laptop, 'app')).toEqual({ 'To do': [], Doing: [], Closed: [] });
    expect(await issueOn(laptop, issue.id)).toMatchObject({ projectId: web.id, number: 2 });
    expect((await laptop.items.get(issue.id))?.contentKeyId).toBe(web.contentKeyId);
    expect(await remoteNextNumber(laptop, web.id)).toBe(3);
    expect(await remoteNextNumber(laptop, app.id)).toBe(2);
    expect(laptop.engine.state.pending).toBe(0);
  });

  it('given an issue moved away, when a new issue is made in its old project, then its old number is not given again', async () => {
    // Arrange
    const { laptop, app, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    await laptop.engine.sync();

    // Act
    const next = await laptop.workItems.createIssue({ project: 'app', title: 'Faster sync' });
    await laptop.engine.sync();

    // Assert
    expect((await issueOn(laptop, next.id)).number).toBe(2);
    expect(await remoteNextNumber(laptop, app.id)).toBe(3);
  });

  it('given an issue moved back to the project it came from, when synced, then it takes a new number there, never its old one', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    await laptop.engine.sync();

    // Act
    await laptop.workItems.editTask(issue.id, { project: 'app' });
    await laptop.engine.sync();

    // Assert
    expect(await issueOn(laptop, issue.id)).toMatchObject({ number: 2 });
  });

  it('given a closed issue, when it is moved, then it is open in the first column there', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.completeTask(issue.id);

    // Act
    const moved = await laptop.workItems.editTask(issue.id, { project: 'web' });

    // Assert
    expect(moved).toMatchObject({ done: false, completedAt: null });
    expect(await boardOf(laptop, 'web')).toEqual({ 'To do': ['Fix the login'], Doing: [], Closed: [] });
  });

  it('given a draft, when it is moved before its first sync, then it is numbered only in its new project', async () => {
    // Arrange
    const { laptop, app, web } = await setUp();
    const draft = await laptop.workItems.createIssue({ project: 'app', title: 'Add dark mode' });

    // Act
    await laptop.workItems.editTask(draft.id, { project: 'web' });
    await laptop.engine.sync();

    // Assert
    expect(await issueOn(laptop, draft.id)).toMatchObject({ projectId: web.id, number: 1 });
    expect(await remoteNextNumber(laptop, app.id)).toBe(2);
  });

  it('given an issue, when it is moved to the project it is in, then nothing changes and no entry is recorded', async () => {
    const { laptop, issue } = await setUp();

    const same = await laptop.workItems.editTask(issue.id, { project: 'app' });

    expect(same.number).toBe(1);
    expect(await laptop.history.entriesOf(issue.id)).toHaveLength(1);
  });

  it('given an issue, when it is moved to a normal project, then it is refused, and a task still goes to no issue project (FR-TK-08)', async () => {
    // Arrange
    const { laptop, app, issue } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    // Act
    const issueToNormal = laptop.workItems.editTask(issue.id, { project: 'home' });
    const taskToIssues = laptop.workItems.editTask(task.id, { project: 'app' });

    // Assert
    await expect(issueToNormal).rejects.toBeInstanceOf(IssueProjectNotIssueError);
    await expect(taskToIssues).rejects.toBeInstanceOf(TaskProjectNotNormalError);
    expect(await issueOn(laptop, issue.id)).toMatchObject({ projectId: app.id, number: 1 });
  });

  it('given an issue, when it is moved to a project that is not there, then it is refused', async () => {
    const { laptop, issue } = await setUp();

    await expect(laptop.workItems.editTask(issue.id, { project: 'api' })).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  it('given the device offline, when it moves an issue, then it is a draft of the new project there, and the other devices show it in its old project, numbered, until it is numbered and uploaded', async () => {
    // Arrange
    const { vault, laptop, phone, app, web, issue } = await twoDevices();

    // Act: the laptop moves it, and cannot reach the server.
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    const offline = await laptop.engine.sync();
    await phone.engine.sync();

    // Assert: a draft of Mosaic web here, still app#1 on the phone and on the remote.
    expect(offline.state.status).toBe('offline');
    expect(await issueOn(laptop, issue.id)).toMatchObject({ projectId: web.id, number: null });
    expect(isDraftIssue((await laptop.items.get(issue.id)) ?? { kind: '', body: new Uint8Array() })).toBe(true);
    expect(await issueOn(phone, issue.id)).toMatchObject({ projectId: app.id, number: 1 });
    expect(readWorkItemRecord((await phone.items.get(issue.id))?.body ?? new Uint8Array())?.project).toBe(app.id);

    // Act: back online.
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({ projectId: web.id, number: 1 });
      expect(await boardOf(on, 'app')).toEqual({ 'To do': [], Doing: [], Closed: [] });
    }
    expect((await phone.items.get(issue.id))?.contentKeyId).toBe(web.contentKeyId);
    expect(phone.engine.state.rejected).toBe(0);
  });
});

describe('another device changing an issue meanwhile (UC-62 AF-03)', () => {
  it('given two devices changing other fields, when both sync, then each keeps both changes', async () => {
    // Arrange
    const { laptop, phone, clock, issue } = await twoDevices();
    await laptop.workItems.editTask(issue.id, { title: 'Fix the login page', addTags: ['ui'] });
    clock.advance(1_000);
    await phone.workItems.editTask(issue.id, { dueDate: '2026-12-20', dueTime: '18:00', addTags: ['bug'] });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({
        title: 'Fix the login page',
        dueDate: '2026-12-20',
        dueTime: '18:00',
        tags: ['bug', 'ui'],
        number: 1,
      });
    }
  });

  it('given two devices changing one field, when both sync, then the later change wins on both', async () => {
    // Arrange
    const { laptop, phone, clock, issue } = await twoDevices();
    await phone.workItems.editTask(issue.id, { title: 'Earlier' });
    clock.advance(1_000);
    await laptop.workItems.editTask(issue.id, { title: 'Later' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect((await issueOn(laptop, issue.id)).title).toBe('Later');
    expect((await issueOn(phone, issue.id)).title).toBe('Later');
  });

  it.each([
    ['the move syncs first', true],
    ['the edit syncs first', false],
  ])(
    'given one device moving an issue and another editing it, when %s, then both keep the edit in the new project, numbered there, under its key',
    async (_case, moveFirst) => {
      // Arrange
      const { laptop, phone, clock, web, issue } = await twoDevices();
      await laptop.workItems.editTask(issue.id, { project: 'web' });
      clock.advance(1_000);
      await phone.workItems.editTask(issue.id, { title: 'Fix the login page', addTags: ['bug'] });
      const [first, second] = moveFirst ? [laptop, phone] : [phone, laptop];

      // Act
      await first.engine.sync();
      await second.engine.sync();
      await first.engine.sync();

      // Assert
      for (const on of [laptop, phone]) {
        expect(await issueOn(on, issue.id)).toMatchObject({
          projectId: web.id,
          number: 1,
          title: 'Fix the login page',
          tags: ['bug'],
        });
        expect((await on.items.get(issue.id))?.contentKeyId).toBe(web.contentKeyId);
        expect(await boardOf(on, 'web')).toEqual({ 'To do': ['Fix the login page'], Doing: [], Closed: [] });
      }
      expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
    },
  );

  /** The setting up, with a third issue project, Mosaic API (`api`), holding api#1 and api#2, on both devices. */
  async function withApi() {
    const set = await twoDevices();
    const api = await set.laptop.projects.create({ kind: 'Issue', name: 'Mosaic API', key: 'api' });
    await set.laptop.workItems.createIssue({ project: 'api', title: 'Rate limits' });
    await set.laptop.workItems.createIssue({ project: 'api', title: 'Paging' });
    await set.laptop.engine.sync();
    await set.phone.engine.sync();
    set.clock.advance(1_000);
    return { ...set, api };
  }

  it('given two devices moving one issue to two projects, when the later move syncs last, then it wins: the issue is numbered in its project, never with the number the other gave it', async () => {
    // Arrange
    const { laptop, phone, clock, web, api, issue } = await withApi();
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    clock.advance(1_000);
    await phone.workItems.editTask(issue.id, { project: 'api' });

    // Act: the laptop numbers it web#1 first, after the phone's move; the phone's move merges with that.
    clock.advance(1_000);
    await laptop.engine.sync();
    clock.advance(1_000);
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({ projectId: api.id, number: 3 });
      expect((await on.items.get(issue.id))?.contentKeyId).toBe(api.contentKeyId);
      expect(await boardOf(on, 'web')).toEqual({ 'To do': [], Doing: [], Closed: [] });
    }
    expect(await remoteNextNumber(laptop, api.id)).toBe(4);
    // web#1 was given, and is never given again.
    expect(await remoteNextNumber(laptop, web.id)).toBe(2);
    expect(laptop.engine.state.pending + phone.engine.state.pending).toBe(0);
  });

  it('given two devices moving one issue to two projects, when the earlier move syncs last, then the later move and its number win', async () => {
    // Arrange
    const { laptop, phone, clock, web, api, issue } = await withApi();
    await phone.workItems.editTask(issue.id, { project: 'api' });
    clock.advance(1_000);
    await laptop.workItems.editTask(issue.id, { project: 'web' });

    // Act
    await laptop.engine.sync();
    clock.advance(1_000);
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({ projectId: web.id, number: 1 });
      expect(await boardOf(on, 'api')).toEqual({ 'To do': ['Rate limits', 'Paging'], Doing: [], Closed: [] });
    }
    expect(await remoteNextNumber(laptop, api.id)).toBe(3);
  });

  it('given a device numbering its move before it saw a later move, when its upload is refused and merged, then the issue is numbered again in the project that won', async () => {
    // Arrange
    const { vault, laptop, phone, clock, web, api, issue } = await withApi();
    await phone.workItems.editTask(issue.id, { project: 'api' });
    clock.advance(1_000);
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    clock.advance(1_000);
    await laptop.engine.sync();
    clock.advance(1_000);
    // The phone's pull misses the laptop's move, which comes as its upload is refused.
    const listChanges = vault.remote.listChanges.bind(vault.remote);
    vi.spyOn(vault.remote, 'listChanges').mockImplementationOnce(async (cursor) => {
      const feed = await listChanges(cursor);
      return { ...feed, changes: feed.changes.filter((change) => change.itemId !== issue.id) };
    });

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert: api#3 was taken and is not given again; the issue is in Mosaic web, web#2, web#1 not given again either.
    for (const on of [laptop, phone]) {
      expect(await issueOn(on, issue.id)).toMatchObject({ projectId: web.id, number: 2 });
    }
    expect(await remoteNextNumber(laptop, api.id)).toBe(4);
    expect(await remoteNextNumber(laptop, web.id)).toBe(3);
    expect(phone.engine.state.pending).toBe(0);
  });

  it('given a merge that left an issue with the number of another project, when it is read, then it is a draft, numbered again in its own on the next upload', async () => {
    // Arrange: the number field of a sync in another project, later than the project field of a move.
    const { laptop, web, issue } = await setUp();
    const item = await laptop.items.get(issue.id);
    if (item === null) {
      throw new Error('no issue');
    }
    const merged = changeRecord(item.body, { number: 7, numberedIn: web.id }, clock2(item.body));

    // Act
    const record = readWorkItemRecord(merged);

    // Assert
    expect(record?.number).toBeNull();
    expect(isDraftIssue({ kind: item.kind, body: merged })).toBe(true);
    expect(
      readWorkItemRecord(changeRecord(item.body, { number: 7, numberedIn: null }, clock2(item.body)))?.number,
    ).toBe(7);
  });
});

describe('finding an issue (UC-62 step 1, FR-IS-03)', () => {
  it('given issues, when one is asked for by its reference, its id or the start of it, then it is that issue, its project key in any case', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    const draft = await laptop.workItems.createIssue({ project: 'web', title: 'Add dark mode' });

    // Act
    const found = await Promise.all(
      ['app#1', ' APP#1 ', issue.id, issue.id.slice(0, 8).toUpperCase(), draft.id].map((given) =>
        laptop.workItems.findIssue(given),
      ),
    );

    // Assert
    expect(found.map((each) => each.id)).toEqual([issue.id, issue.id, issue.id, issue.id, draft.id]);
  });

  it.each([
    ['a number not given in the project', 'app#7'],
    ['a project that is not there', 'api#1'],
    ['no number', 'app#'],
    ['a task’s id', 'task'],
    ['nothing', ' '],
  ])('given %s, when an issue is asked for, then there is none', async (_case, given) => {
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    const finding = laptop.workItems.findIssue(given === 'task' ? task.id : given);

    await expect(finding).rejects.toBeInstanceOf(IssueNotFoundError);
  });

  it('given an issue moved, when its old reference is asked for, then there is none, and its new one finds it', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { project: 'web' });
    await laptop.engine.sync();

    // Act & Assert
    await expect(laptop.workItems.findIssue('app#1')).rejects.toBeInstanceOf(IssueNotFoundError);
    expect((await laptop.workItems.findIssue('web#1')).id).toBe(issue.id);
  });

  it('given two issues whose ids start alike, when the start is given, then it is ambiguous', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    const ids = ['abcd0000-0000-4000-8000-000000000001', 'abcd0000-0000-4000-8000-000000000002'];
    const laptop = await device(vault, clock, { newId: () => ids.shift() ?? crypto.randomUUID() });
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.workItems.createIssue({ project: 'app', title: 'One' });
    await laptop.workItems.createIssue({ project: 'app', title: 'Two' });

    // Act & Assert
    const finding = laptop.workItems.findIssue('ABCD0000');
    await expect(finding).rejects.toBeInstanceOf(IssueAmbiguousError);
    await expect(finding).rejects.toMatchObject({
      matches: [
        { id: 'abcd0000-0000-4000-8000-000000000001', kind: 'issue', title: 'One' },
        { id: 'abcd0000-0000-4000-8000-000000000002', kind: 'issue', title: 'Two' },
      ],
    });
    await expect(laptop.workItems.findIssue('abcd')).rejects.toMatchObject({ code: 'id-prefix-too-short' });
  });
});

describe('issues edited on an agent device (UC-62 AF-04, §7)', () => {
  /** An issue project under `keyId` with its board and counter, saved on `on`: its id. */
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

  /** A laptop with the issue projects Ops and Support, given to an agent device, and Secret, which it is not given. */
  async function withAgent() {
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    const laptop = await device(vault, clock, { name: 'Laptop' });
    const ops = await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
    const support = await issueProject(laptop, 'support', 'Support', PROJECT_B_KEY_ID);
    await laptop.projects.create({ kind: 'Issue', name: 'Secret', key: 'secret' });
    const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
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
    clock.advance(1_000);
    return { vault, clock, laptop, agent, ops, support, issue };
  }

  it('given an agent device, when it edits an issue of its project and moves it to its other one, then a full device shows it numbered there, with the agent’s history', async () => {
    // Arrange
    const { laptop, agent, support, issue } = await withAgent();

    // Act
    await agent.workItems.editTask(issue.id, { title: 'Rotate the keys now', dueDate: '2026-12-20', dueTime: '09:00' });
    await agent.workItems.editTask(issue.id, { project: 'support' });
    await agent.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await issueOn(laptop, issue.id)).toMatchObject({
      projectId: support,
      number: 1,
      title: 'Rotate the keys now',
      dueTime: '09:00',
    });
    expect((await laptop.items.get(issue.id))?.contentKeyId).toBe(PROJECT_B_KEY_ID);
    expect((await laptop.history.entriesOf(issue.id)).slice(1).map((entry) => entry.device)).toEqual([
      agent.id,
      agent.id,
    ]);
    expect(laptop.engine.state.rejected).toBe(0);
  });

  it('given an agent device, when it moves an issue to a project it was not given, then it is refused naming the rule, and the issue stays', async () => {
    // Arrange
    const { agent, ops, issue } = await withAgent();

    // Act
    const moving = agent.workItems.editTask(issue.id, { project: 'secret' });

    // Assert
    await expect(moving).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(moving).rejects.toThrow('An agent device moves issues between its own projects only');
    expect(await issueOn(agent, issue.id)).toMatchObject({ projectId: ops, number: 1 });
  });

  it('given an agent device, when it finds an issue by a reference whose project it was not given, then it is refused naming the rule, saying nothing of whether it exists (UC-70 AF-04)', async () => {
    // Arrange
    const { agent } = await withAgent();

    // Act
    const other = agent.workItems.findIssue('secret#1');
    const own = agent.workItems.findIssue('ops#99');

    // Assert
    await expect(other).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(other).rejects.toThrow(AGENT_NOT_ITS_PROJECT);
    await expect(own).rejects.toBeInstanceOf(IssueNotFoundError);
  });

  it("given an agent device's revision moving an issue to a project outside its own, when a full device syncs, then it is rejected", async () => {
    // Arrange
    const { laptop, agent, ops, issue } = await withAgent();
    const secret = await laptop.projects.get('secret');
    const secretItem = secret === null ? null : await laptop.items.get(secret.id);
    if (secret === null || secretItem === null) {
      throw new Error('no project');
    }
    await agent.items.put({ ...secretItem, pending: false });
    const item = await agent.items.get(issue.id);
    if (item === null) {
      throw new Error('no issue');
    }
    // Numbered there too, as it would have to be to go up (UC-61).
    await agent.engine.save({
      ...item,
      body: changeRecord(item.body, { project: secret.id, number: 1, numberedIn: secret.id }, 1e15),
    });

    // Act
    await agent.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(await issueOn(laptop, issue.id)).toMatchObject({ projectId: ops, number: 1 });
    expect((await laptop.items.get(issue.id))?.rejection).toBe('agent-outside-projects');
  });
});

describe('restoring an issue whose project is in the Trash or gone (UC-51 AF-04, AF-05, FR-TR-03)', () => {
  function trashOf(on: Device): VaultTrash {
    return new VaultTrash({ notes: on.notes, projects: on.projects, workItems: on.workItems });
  }

  /** The setting up with the issue deleted on its own, then its project Mosaic app deleted, synced. */
  async function issueAndProjectDeleted() {
    const set = await twoDevices();
    const { clock, laptop, issue } = set;
    await laptop.workItems.deleteTask(issue.id);
    clock.advance(1_000);
    await laptop.projects.delete('app');
    await laptop.engine.sync();
    clock.advance(1_000);
    return set;
  }

  /** The setting up with the issue deleted on its own, then its project Mosaic app deleted permanently, synced. */
  async function projectGone() {
    const set = await issueAndProjectDeleted();
    await set.laptop.projects.deleteFromTrash(set.app.id);
    await set.laptop.engine.sync();
    set.clock.advance(1_000);
    return set;
  }

  it('given an issue whose project is in the Trash, when the Trash is listed, then its entry says the project comes back with it, not the Inbox', async () => {
    // Arrange
    const { laptop, app, issue } = await issueAndProjectDeleted();

    // Act
    const entry = (await trashOf(laptop).trashEntries()).find((each) => each.id === issue.id);

    // Assert
    expect(entry?.task).toEqual({
      project: { id: app.id, name: 'Mosaic app', key: 'app' },
      inbox: false,
      issue: true,
      withProject: true,
      needsProject: false,
    });
  });

  it('given an issue whose project is in the Trash, when it is restored, then its project comes back with its board, and the issue is in it with its number, on both devices (AF-04)', async () => {
    // Arrange
    const { laptop, phone, app, issue } = await issueAndProjectDeleted();
    const trash = trashOf(laptop);

    // Act
    const restored = await trash.restore(issue.id);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(restored.task).toEqual({
      project: { id: app.id, name: 'Mosaic app', key: 'app' },
      column: 'To do',
      inbox: false,
      issue: true,
      projectRestored: true,
      moved: false,
    });
    for (const on of [laptop, phone]) {
      expect(await on.projects.get('app')).toMatchObject({ id: app.id, kind: 'Issue' });
      expect(await boardOf(on, 'app')).toEqual({ 'To do': ['Fix the login'], Doing: [], Closed: [] });
      expect(await issueOn(on, issue.id)).toMatchObject({ projectId: app.id, number: 1 });
    }
    expect((await trash.trashEntries()).map((entry) => entry.id)).toEqual([]);
  });

  it('given an issue whose project is in the Trash, when the work items restore it on their own, then it is refused: never into the Inbox', async () => {
    // Arrange
    const { laptop, issue } = await issueAndProjectDeleted();

    // Act
    const restoring = laptop.workItems.restoreFromTrash(issue.id);

    // Assert
    await expect(restoring).rejects.toBeInstanceOf(IssueProjectInTrashError);
    expect((await laptop.items.get(issue.id))?.trashedAt).not.toBeNull();
  });

  it('given an issue whose project is gone for good, when the Trash is listed, then its entry says it needs an issue project', async () => {
    // Arrange
    const { laptop, issue } = await projectGone();

    // Act
    const entry = (await trashOf(laptop).trashEntries()).find((each) => each.id === issue.id);

    // Assert
    expect(entry?.task).toMatchObject({ inbox: false, issue: true, withProject: false, needsProject: true });
  });

  it.each([
    ['no project', undefined, IssueProjectNeededError, 'issue-project-needed'],
    ['a normal project', 'home', IssueProjectNotIssueError, 'issue-project-not-issue'],
    ['a project not there', 'nope', ProjectNotFoundError, 'project-not-found'],
  ])(
    'given an issue whose project is gone for good, when it is restored into %s, then it is refused and stays in the Trash (AF-05)',
    async (_case, project, refusal, code) => {
      // Arrange
      const { laptop, issue } = await projectGone();

      // Act
      const restoring = trashOf(laptop).restore(issue.id, project === undefined ? {} : { project });

      // Assert
      await expect(restoring).rejects.toBeInstanceOf(refusal);
      await expect(restoring).rejects.toMatchObject({ code });
      expect((await laptop.items.get(issue.id))?.trashedAt).not.toBeNull();
    },
  );

  it('given a closed issue whose project is gone for good, when it is restored into another issue project, then it is open at the end of its first column, a draft numbered there by the next sync, under its key, on both devices (AF-05)', async () => {
    // Arrange
    const set = await twoDevices();
    const { clock, laptop, phone, app, web, issue } = set;
    const there = await laptop.workItems.createIssue({ project: 'web', title: 'Add dark mode' });
    await laptop.workItems.completeTask(issue.id);
    await laptop.workItems.deleteTask(issue.id);
    clock.advance(1_000);
    await laptop.projects.delete('app');
    await laptop.projects.deleteFromTrash(app.id);
    await laptop.engine.sync();
    clock.advance(1_000);

    // Act
    const restored = await trashOf(laptop).restore(issue.id, { project: 'web' });
    const draft = await issueOn(laptop, issue.id);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(restored.task).toEqual({
      project: { id: web.id, name: 'Mosaic web', key: 'web' },
      column: 'To do',
      inbox: false,
      issue: true,
      projectRestored: false,
      moved: true,
    });
    expect(draft).toMatchObject({ projectId: web.id, number: null, completedAt: null });
    for (const on of [laptop, phone]) {
      expect(await boardOf(on, 'web')).toEqual({ 'To do': ['Add dark mode', 'Fix the login'], Doing: [], Closed: [] });
      expect(await issueOn(on, issue.id)).toMatchObject({ projectId: web.id, number: 2 });
    }
    expect((await issueOn(laptop, there.id)).number).toBe(1);
    expect((await laptop.items.get(issue.id))?.contentKeyId).toBe(web.contentKeyId);
  });

  it('given an issue whose project is gone for good and no issue project left, when it is restored, then it says so and restores nothing (AF-05)', async () => {
    // Arrange
    const { laptop, web, issue } = await projectGone();
    await laptop.projects.delete('web');
    await laptop.projects.deleteFromTrash(web.id);
    const trash = trashOf(laptop);

    // Act
    const unasked = trash.restore(issue.id);
    const asked = trash.restore(issue.id, { project: 'home' });

    // Assert
    for (const restoring of [unasked, asked]) {
      await expect(restoring).rejects.toBeInstanceOf(NoIssueProjectError);
      await expect(restoring).rejects.toMatchObject({ code: 'no-issue-project' });
    }
    expect((await laptop.items.get(issue.id))?.trashedAt).not.toBeNull();
  });

  it('given an entry that goes back where it was, when it is restored into a project picked, then it is refused and stays in the Trash', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    await laptop.workItems.deleteTask(issue.id);
    const trash = trashOf(laptop);

    // Act
    const restoring = trash.restore(issue.id, { project: 'web' });

    // Assert
    await expect(restoring).rejects.toBeInstanceOf(TrashProjectNotNeededError);
    await expect(restoring).rejects.toMatchObject({ code: 'trash-project-not-needed' });
    expect((await laptop.items.get(issue.id))?.trashedAt).not.toBeNull();
  });
});
