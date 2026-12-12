import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { HISTORY_ENTRY_KIND, readHistoryEntry, signHistoryEntry, writeHistoryEntry } from '../history/history-records';
import { ItemHistory } from '../history/item-history';
import { RemoteUnavailableError } from '../remotes/errors';
import type { ItemUpload } from '../remotes/remote';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { loadSodium } from '../crypto/sodium';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { issueReference, isDraftIssue, takeIssueNumber } from './issue-numbers';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  readIssueCounterRecord,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import {
  IssueDueTimeError,
  TaskStartAfterDueError,
  TaskTitleRequiredError,
  TaskTitleTooLongError,
} from './task-fields';
import { readWorkItemRecord } from './work-item-records';
import { WorkItems, type Task } from './work-items';

// UC-61, creating an issue (FR-IS-01 to FR-IS-03, FR-SY-23), over real records, keys and sync: the draft saved in the
// project's first column with its first history entry, numbered on its first sync through the project's counter and a
// conditional upload, two devices numbering at once (AF-03), offline (AF-04), a normal project (AF-06), agent devices;
// and the history (FR-HI-01) of the tasks', projects' and views' changes, and the entries other devices reject.

const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  id: string;
  signingPrivateKey: Uint8Array;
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
    signingPrivateKey: deviceKeys.signingPrivateKey,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects,
    workItems,
    history,
    engine,
    items,
  };
}

/** A vault with a laptop holding the Inbox, a normal project Home and an issue project Mosaic app (`app`), synced. */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
  await laptop.engine.sync();
  return { vault, clock, laptop, app };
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

async function counterIdOf(on: Device, projectId: string): Promise<string> {
  for (const item of await on.items.ofKind(ISSUE_COUNTER_KIND)) {
    if (readIssueCounterRecord(item.body)?.project === projectId) {
      return item.itemId;
    }
  }
  throw new Error('no counter');
}

async function issueOn(on: Device, id: string): Promise<Task | null> {
  return on.workItems.task(id);
}

describe('WorkItems.createIssue (UC-61 steps 1 and 2, FR-IS-01, FR-IS-02)', () => {
  it("given every detail, when an issue is created, then it is a draft without a number at the end of its board's first column", async () => {
    // Arrange
    const { laptop } = await setUp();
    const first = await laptop.workItems.createIssue({ project: 'app', title: 'Sign-in fails' });

    // Act
    const issue = await laptop.workItems.createIssue({
      project: 'app',
      title: ' Fix the login ',
      description: 'Since **12.3**',
      startDate: '2026-12-12',
      dueDate: '2026-12-20',
      tags: ['Bug', 'auth', 'bug'],
      estimate: 3,
      subtasks: ['Reproduce', 'Fix'],
    });

    // Assert
    const board = await laptop.workItems.taskBoard('app');
    expect(board?.columns.map((column) => [column.name, column.tasks.map((task) => task.id)])).toEqual([
      ['To do', [first.id, issue.id]],
      ['Doing', []],
      ['Closed', []],
    ]);
    expect(issue).toMatchObject({
      kind: 'Issue',
      number: null,
      title: 'Fix the login',
      description: 'Since **12.3**',
      startDate: '2026-12-12',
      dueDate: '2026-12-20',
      dueTime: null,
      tags: ['auth', 'Bug'],
      estimate: 3,
      done: false,
      recurrence: null,
      subtasks: [
        { text: 'Reproduce', done: false },
        { text: 'Fix', done: false },
      ],
    });
  });

  it('given an issue created, when its history is read, then its first entry is signed by the device and sets every field it was made with', async () => {
    // Arrange
    const { laptop, clock, app } = await setUp();

    // Act
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login', tags: ['Bug'] });
    const entries = await laptop.history.entriesOf(issue.id);

    // Assert
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry).toMatchObject({ item: issue.id, device: laptop.id, at: clock.now().getTime() });
    expect(entry?.changes).toMatchObject({
      kind: { old: null, new: 'Issue' },
      project: { old: null, new: app.id },
      title: { old: null, new: 'Fix the login' },
      'tag:bug': { old: null, new: 'Bug' },
    });
    expect(entry?.changes).not.toHaveProperty('number');
    const item = await laptop.items.get(entry?.id ?? '');
    expect(item?.contentKeyId).toBe(app.contentKeyId);
  });

  it.each([
    ['an empty title (AF-01)', { title: '  ' }, TaskTitleRequiredError],
    ['a title of 201 characters (AF-01)', { title: 'a'.repeat(201) }, TaskTitleTooLongError],
    [
      'a start after the due date (AF-02)',
      { title: 'Fix', startDate: '2026-12-21', dueDate: '2026-12-20' },
      TaskStartAfterDueError,
    ],
  ])(
    'given %s, when an issue is created, then it is refused saying why, and nothing is saved',
    async (_case, input, refusal) => {
      // Arrange
      const { laptop } = await setUp();

      // Act
      const creating = laptop.workItems.createIssue({ project: 'app', ...input });

      // Assert
      await expect(creating).rejects.toBeInstanceOf(refusal);
      expect(await laptop.workItems.tasks('app')).toEqual([]);
      expect(await laptop.items.ofKind(HISTORY_ENTRY_KIND)).toHaveLength(2 + 2);
    },
  );

  it('given a title of 200 characters, when an issue is created, then it is kept whole (AF-01)', async () => {
    const { laptop } = await setUp();

    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'é'.repeat(200) });

    expect(issue.title).toBe('é'.repeat(200));
  });

  it('given a due time, when a work item is created in an issue project, then it is refused: an issue is due on a day', async () => {
    const { laptop } = await setUp();

    const creating = laptop.workItems.createWorkItem({
      project: 'app',
      title: 'Fix',
      dueDate: '2026-12-20',
      dueTime: '18:00',
    });

    await expect(creating).rejects.toBeInstanceOf(IssueDueTimeError);
  });

  it('given a normal project, when an issue is created in it, then a task is created instead (AF-06)', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const made = await laptop.workItems.createIssue({ project: 'home', title: 'Paint the hall' });

    // Assert
    expect(made).toMatchObject({ kind: 'Task', number: null, title: 'Paint the hall' });
    expect((await laptop.workItems.tasks('home')).map((task) => task.id)).toEqual([made.id]);
  });

  it('given no project of that key, when an issue is created, then it is refused', async () => {
    const { laptop } = await setUp();

    await expect(laptop.workItems.createIssue({ project: 'web', title: 'Fix' })).rejects.toBeInstanceOf(
      ProjectNotFoundError,
    );
  });

  it('given no project, when a work item is created, then it is a task in the Inbox', async () => {
    const { laptop } = await setUp();

    const made = await laptop.workItems.createWorkItem({ title: 'Call the bank' });

    expect(made.kind).toBe('Task');
    expect((await laptop.workItems.tasks('inbox')).map((task) => task.id)).toEqual([made.id]);
  });
});

describe('editing an issue (UC-61 with UC-33)', () => {
  it('given an issue, when its details are edited, then they change, and its history has the change', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    clock.advance(1_000);

    // Act
    const edited = await laptop.workItems.editTask(issue.id, { title: 'Fix the login page', dueDate: '2026-12-20' });

    // Assert
    expect(edited).toMatchObject({ kind: 'Issue', title: 'Fix the login page', dueDate: '2026-12-20' });
    expect((await laptop.history.entriesOf(issue.id)).at(-1)?.changes).toEqual({
      title: { old: 'Fix the login', new: 'Fix the login page' },
      dueDate: { old: null, new: '2026-12-20' },
    });
  });

  it.each([
    ['a due time', { dueDate: '2026-12-20', dueTime: '18:00' }, 'issue-due-time'],
    ['another project', { project: 'home' }, 'not-available-yet'],
  ])('given an issue, when it is given %s, then it is refused and unchanged', async (_case, changes, code) => {
    // Arrange
    const { laptop, app } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });

    // Act
    const editing = laptop.workItems.editTask(issue.id, changes);

    // Assert
    await expect(editing).rejects.toMatchObject({ code });
    expect(await issueOn(laptop, issue.id)).toMatchObject({ projectId: app.id, dueDate: null, dueTime: null });
  });
});

describe('numbering an issue on its first sync (UC-61 step 3, FR-SY-23, BR-52)', () => {
  it('given drafts, when the device syncs, then each takes the next number, the counter goes up and another device shows them numbered', async () => {
    // Arrange
    const { vault, clock, laptop, app } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    const first = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    clock.advance(1_000);
    const second = await laptop.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    // Changed since: still numbered after the one created before it.
    await laptop.workItems.editTask(first.id, { title: 'Fix the login page' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect((await issueOn(laptop, first.id))?.number).toBe(1);
    expect((await issueOn(laptop, second.id))?.number).toBe(2);
    expect((await issueOn(phone, first.id))?.number).toBe(1);
    expect((await issueOn(phone, second.id))?.number).toBe(2);
    expect(await remoteNextNumber(phone, app.id)).toBe(3);
    expect(laptop.engine.state.pending).toBe(0);
    expect(issueReference('app', 12)).toBe('app#12');
  });

  it('given a draft, when it cannot be numbered, then it is never uploaded without its number', async () => {
    // Arrange
    const { vault, laptop, app } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const counterId = await counterIdOf(laptop, app.id);
    const getItem = vault.remote.getItem.bind(vault.remote);
    vi.spyOn(vault.remote, 'getItem').mockImplementation((itemId) =>
      itemId === counterId ? Promise.resolve(null) : getItem(itemId),
    );
    const putItem = vi.spyOn(vault.remote, 'putItem');

    // Act
    await laptop.engine.sync();

    // Assert
    expect(putItem.mock.calls.map(([upload]) => upload.itemId)).not.toContain(issue.id);
    expect((await issueOn(laptop, issue.id))?.number).toBeNull();
    expect(await vault.remote.getItem(issue.id)).toBeNull();
  });

  it('given the device offline, when it syncs, then the issue stays a draft without a number; the next sync numbers it (AF-04)', async () => {
    // Arrange
    const { vault, laptop } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    vault.remote.failNext('listChanges', new RemoteUnavailableError());

    // Act
    const offline = await laptop.engine.sync();

    // Assert
    expect(offline.state.status).toBe('offline');
    expect((await issueOn(laptop, issue.id))?.number).toBeNull();
    expect(await vault.remote.getItem(issue.id)).toBeNull();

    // Act: back online.
    await laptop.engine.sync();

    // Assert
    expect((await issueOn(laptop, issue.id))?.number).toBe(1);
    expect(await vault.remote.getItem(issue.id)).not.toBeNull();
  });

  it('given two devices that created issues offline at once, when both sync, then every issue has its own number (AF-03, FR-IS-06)', async () => {
    // Arrange
    const { vault, clock, laptop, app } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await phone.engine.sync();
    const onLaptop = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const onPhone = await phone.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    clock.advance(1_000);
    const alsoOnPhone = await phone.workItems.createIssue({ project: 'app', title: 'Faster sync' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    const numbers = await Promise.all(
      [onLaptop, onPhone, alsoOnPhone].map(async (issue) => (await issueOn(laptop, issue.id))?.number),
    );
    expect(numbers).toEqual([1, 2, 3]);
    expect(await remoteNextNumber(phone, app.id)).toBe(4);
  });

  it('given another device takes the number while this one uploads the counter, when this one syncs, then its upload is refused and it takes the next number (AF-03)', async () => {
    // Arrange
    const { vault, clock, laptop, app } = await setUp();
    const phone = await device(vault, clock, { name: 'Phone' });
    await phone.engine.sync();
    const counterId = await counterIdOf(laptop, app.id);
    const onLaptop = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const onPhone = await phone.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    const putItem = vault.remote.putItem.bind(vault.remote);
    const refused: string[] = [];
    let interleaved = false;
    vi.spyOn(vault.remote, 'putItem').mockImplementation(async (upload: ItemUpload) => {
      if (upload.itemId === counterId && upload.deviceId === laptop.id && !interleaved) {
        // The phone numbers its own issue between the laptop's reading of the counter and its upload.
        interleaved = true;
        await phone.engine.sync();
      }
      try {
        return await putItem(upload);
      } catch (error) {
        refused.push(
          `${upload.deviceId === laptop.id ? 'laptop' : 'phone'}:${upload.itemId === counterId ? 'counter' : 'item'}`,
        );
        throw error;
      }
    });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(refused).toEqual(['laptop:counter']);
    expect((await issueOn(phone, onPhone.id))?.number).toBe(1);
    expect((await issueOn(laptop, onLaptop.id))?.number).toBe(2);
    expect((await issueOn(phone, onLaptop.id))?.number).toBe(2);
    expect(await remoteNextNumber(laptop, app.id)).toBe(3);
  });

  it('given a number taken but the issue not uploaded, when the device syncs again, then the issue keeps its number and the next issue takes the one after', async () => {
    // Arrange
    const { vault, laptop } = await setUp();
    const first = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const putItem = vault.remote.putItem.bind(vault.remote);
    vi.spyOn(vault.remote, 'putItem').mockImplementation((upload: ItemUpload) =>
      upload.itemId === first.id ? Promise.reject(new RemoteUnavailableError()) : putItem(upload),
    );
    await laptop.engine.sync();
    vi.restoreAllMocks();

    // Act
    const second = await laptop.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    await laptop.engine.sync();

    // Assert
    expect((await issueOn(laptop, first.id))?.number).toBe(1);
    expect((await issueOn(laptop, second.id))?.number).toBe(2);
    expect(await vault.remote.getItem(first.id)).not.toBeNull();
  });

  it('given a draft deleted before its first sync, when the device syncs, then it is numbered as it goes up to the Trash, and keeps its number restored', async () => {
    // Arrange
    const { vault, laptop } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await laptop.workItems.deleteTask(issue.id);

    // Act
    await laptop.engine.sync();
    const trashed = readWorkItemRecord((await laptop.items.get(issue.id))?.body ?? new Uint8Array());
    await laptop.workItems.restoreFromTrash(issue.id);
    await laptop.engine.sync();

    // Assert
    expect(trashed?.number).toBe(1);
    expect((await vault.remote.getItem(issue.id))?.trashedAt).toBeNull();
    expect((await issueOn(laptop, issue.id))?.number).toBe(1);
  });

  it("given an issue project deleted with its issues moved to another, when synced, then they are drafts there and take that project's numbers (FR-IS-06)", async () => {
    // Arrange
    const { laptop } = await setUp();
    const web = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic web', key: 'web' });
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const there = await laptop.workItems.createIssue({ project: 'web', title: 'Add dark mode' });
    await laptop.engine.sync();

    // Act
    await laptop.projects.delete('app', { workItems: 'move', moveTo: 'web' });
    const moved = await issueOn(laptop, issue.id);
    await laptop.engine.sync();

    // Assert
    expect(moved).toMatchObject({ projectId: web.id, number: null });
    expect((await issueOn(laptop, there.id))?.number).toBe(1);
    expect((await issueOn(laptop, issue.id))?.number).toBe(2);
  });

  it('given the clock of the device numbering behind the one before, when the counter is taken, then its field is still the later one', () => {
    // Arrange
    const counter = writeIssueCounterRecord({ project: 'p', nextNumber: 5 }, 9_000);

    // Act
    const taken = takeIssueNumber(counter, 1_000);

    // Assert
    expect(taken?.number).toBe(5);
    expect(taken?.field).toEqual({ v: 6, t: 9_001 });
    expect(readIssueCounterRecord(taken?.body ?? new Uint8Array())?.nextNumber).toBe(6);
    expect(takeIssueNumber(new TextEncoder().encode('{}'), 1)).toBeNull();
  });

  it('given a draft never uploaded, when it is discarded, then it and its history are gone; a numbered one is not discarded', async () => {
    // Arrange
    const { laptop } = await setUp();
    const draft = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const numbered = await laptop.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    await laptop.engine.sync();
    const again = await laptop.workItems.createIssue({ project: 'app', title: 'Faster sync' });

    // Act
    const discarded = await laptop.workItems.discardDraft(again.id);
    const kept = await laptop.workItems.discardDraft(numbered.id);

    // Assert
    expect([discarded, kept]).toEqual([true, false]);
    expect(await laptop.items.get(again.id)).toBeNull();
    expect(await laptop.history.entriesOf(again.id)).toEqual([]);
    expect((await laptop.workItems.tasks('app')).map((issue) => issue.id)).toEqual([draft.id, numbered.id]);
  });

  it('given a draft whose history went up while it could not be numbered, when it is discarded and synced, then its history is deleted on the remote too', async () => {
    // Arrange
    const { vault, laptop, app } = await setUp();
    const counterId = await counterIdOf(laptop, app.id);
    const getItem = vault.remote.getItem.bind(vault.remote);
    const counterGone = vi
      .spyOn(vault.remote, 'getItem')
      .mockImplementation((itemId) => (itemId === counterId ? Promise.resolve(null) : getItem(itemId)));
    const draft = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await laptop.engine.sync();
    counterGone.mockRestore();
    const [entry] = await laptop.history.entriesOf(draft.id);
    const uploaded = await vault.remote.getItem(entry?.id ?? '');

    // Act
    await laptop.workItems.discardDraft(draft.id);
    await laptop.engine.sync();

    // Assert
    expect(uploaded).not.toBeNull();
    expect(await vault.remote.getItem(entry?.id ?? '')).toBeNull();
    expect(await vault.remote.getItem(draft.id)).toBeNull();
    expect(laptop.engine.state.pending).toBe(0);
  });

  it('given work items, when asked which are drafts, then only an issue without its number, not being deleted, is', async () => {
    // Arrange
    const { laptop } = await setUp();
    const issue = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    const draft = await laptop.items.get(issue.id);
    const taskItem = await laptop.items.get(task.id);
    if (draft === null || taskItem === null) {
      throw new Error('not saved');
    }

    // Act & Assert
    expect(isDraftIssue(draft)).toBe(true);
    expect(isDraftIssue(taskItem)).toBe(false);
    expect(isDraftIssue({ ...draft, deleting: true })).toBe(false);
  });
});

describe('issues on an agent device (UC-61 actors, §7)', () => {
  /** A full device whose issue project App is under PROJECT_A_KEY_ID, and an agent device given that project. */
  async function withAgent() {
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    const laptop = await device(vault, clock, { name: 'Laptop' });
    const project = await laptop.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Issue', name: 'Mosaic app', key: 'app', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, name] of ['To do', 'Closed'].entries()) {
      await laptop.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
      });
    }
    await laptop.engine.save({
      kind: ISSUE_COUNTER_KIND,
      name: ISSUE_COUNTER_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeIssueCounterRecord({ project: project.itemId, nextNumber: 1 }, 1),
    });
    await laptop.engine.sync();
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no key');
    }
    const agent = await device(vault, clock, { name: 'Agent', agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
    await agent.engine.sync();
    return { vault, clock, laptop, agent, appId: project.itemId };
  }

  it('given an agent device, when it creates an issue in its project and syncs, then it is numbered and a full device shows it with its history', async () => {
    // Arrange
    const { laptop, agent } = await withAgent();

    // Act
    const issue = await agent.workItems.createIssue({ project: 'app', title: 'Triage the backlog', tags: ['ops'] });
    await agent.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect((await issueOn(agent, issue.id))?.number).toBe(1);
    expect(await issueOn(laptop, issue.id)).toMatchObject({ kind: 'Issue', number: 1, title: 'Triage the backlog' });
    expect((await laptop.history.entriesOf(issue.id)).map((entry) => entry.device)).toEqual([agent.id]);
    expect(laptop.engine.state.rejected).toBe(0);
  });

  it('given an agent device, when it links a note to an issue, then it is refused', async () => {
    const { agent } = await withAgent();

    const creating = agent.workItems.createIssue({ project: 'app', title: 'Triage', links: ['Plan'] });

    await expect(creating).rejects.toBeInstanceOf(AgentDeviceRefusedError);
  });

  it("given an agent device's history entry about the project itself, when a full device pulls it, then it is rejected", async () => {
    // Arrange
    const { laptop, agent, clock, appId } = await withAgent();
    const unsigned = {
      id: crypto.randomUUID(),
      item: appId,
      device: agent.id,
      at: clock.now().getTime(),
      changes: { name: { old: 'Mosaic app', new: 'Taken over' } },
    };
    await agent.engine.save({
      itemId: unsigned.id,
      kind: HISTORY_ENTRY_KIND,
      name: HISTORY_ENTRY_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeHistoryEntry({ ...unsigned, signature: await signHistoryEntry(agent.signingPrivateKey, unsigned) }),
    });
    await agent.engine.sync();

    // Act
    await laptop.engine.sync();

    // Assert
    expect(await laptop.items.get(unsigned.id)).toBeNull();
    expect(laptop.engine.state.rejected).toBe(1);
  });
});

describe('the history of tasks, projects and views (FR-HI-01, the owner’s decision of 2026-12-12)', () => {
  it("given a task changed, when its history is read, then its entries are oldest first, each naming the device, the time and each changed field's old and new values", async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint', tags: ['diy'] });
    clock.advance(60_000);

    // Act
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall', addTags: ['Paint'], removeTags: ['diy'] });
    clock.advance(60_000);
    await laptop.workItems.completeTask(task.id);
    await laptop.workItems.editTask(task.id, { title: 'Paint the hall' });

    // Assert
    const entries = await laptop.history.entriesOf(task.id);
    const createdAt = entries[0]?.at ?? 0;
    expect(entries.map((entry) => entry.at - createdAt)).toEqual([0, 60_000, 120_000]);
    expect(entries[1]).toMatchObject({
      device: laptop.id,
      changes: {
        title: { old: 'Paint', new: 'Paint the hall' },
        'tag:diy': { old: 'diy', new: null },
        'tag:paint': { old: null, new: 'Paint' },
      },
    });
    expect(Object.keys(entries[1]?.changes ?? {})).toEqual(['tag:diy', 'tag:paint', 'title']);
    expect(entries[2]?.changes).toMatchObject({ completedAt: { old: null, new: clock.now().getTime() } });
  });

  it('given a project created and renamed, when the histories are read, then the project and its view each have their creation, and the project its rename', async () => {
    // Arrange
    const { laptop, clock } = await setUp();
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
    const view = (await laptop.projects.board('garden'))?.view;
    clock.advance(1_000);

    // Act
    await laptop.projects.rename('garden', { name: 'Back garden', key: 'back' });

    // Assert
    const entries = await laptop.history.entriesOf(project.id);
    expect(entries.map((entry) => entry.changes)).toEqual([
      expect.objectContaining({ name: { old: null, new: 'Garden' }, key: { old: null, new: 'garden' } }),
      { name: { old: 'Garden', new: 'Back garden' }, key: { old: 'garden', new: 'back' } },
    ]);
    expect((await laptop.history.entriesOf(view?.id ?? '')).map((entry) => entry.changes)).toEqual([
      expect.objectContaining({ name: { old: null, new: 'Board' }, type: { old: null, new: 'Board' } }),
    ]);
  });

  it("given another device's changes, when it pulls them, then it holds their entries, signed by the device that made them", async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
    clock.advance(1_000);
    await laptop.workItems.editTask(task.id, { dueDate: '2026-12-20' });
    await laptop.engine.sync();
    const phone = await device(vault, clock, { name: 'Phone' });

    // Act
    await phone.engine.sync();

    // Assert
    expect((await phone.history.entriesOf(task.id)).map((entry) => [entry.device, Object.keys(entry.changes)])).toEqual(
      [
        [laptop.id, expect.arrayContaining(['title', 'kind', 'project', 'column'])],
        [laptop.id, ['dueDate']],
      ],
    );
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given a change that changes no value, when saved, then it records no entry', async () => {
    const { laptop } = await setUp();
    const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });

    await laptop.workItems.moveTask(task.id, {});

    expect(await laptop.history.entriesOf(task.id)).toHaveLength(1);
  });

  it.each([
    ['signed by a device not of the vault', 'foreign'],
    ['naming one device and signed by another', 'forged'],
    ['changed after it was signed', 'altered'],
  ])(
    'given a history entry %s, when another device pulls it, then it is rejected and reported, and that device keeps none of it',
    async (_case, how) => {
      // Arrange
      const { vault, clock, laptop } = await setUp();
      const phone = await device(vault, clock, { name: 'Phone' });
      const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
      const sodium = await loadSodium();
      const stranger = sodium.crypto_sign_keypair();
      const unsigned = {
        id: crypto.randomUUID(),
        item: task.id,
        device: how === 'foreign' ? crypto.randomUUID() : phone.id,
        at: clock.now().getTime(),
        changes: { title: { old: 'Paint', new: 'Burn' } },
      };
      const signature = await signHistoryEntry(
        how === 'altered' ? laptop.signingPrivateKey : stranger.privateKey,
        how === 'altered' ? { ...unsigned, device: laptop.id } : unsigned,
      );
      const written = how === 'altered' ? { ...unsigned, device: laptop.id, at: unsigned.at + 1 } : unsigned;
      await laptop.engine.save({
        itemId: unsigned.id,
        kind: HISTORY_ENTRY_KIND,
        name: HISTORY_ENTRY_KIND,
        contentKeyId: (await laptop.items.get(task.id))?.contentKeyId,
        body: writeHistoryEntry({ ...written, signature }),
      });
      await laptop.engine.sync();

      // Act
      const pulled = await phone.engine.sync();

      // Assert
      expect(pulled.rejected).toBe(1);
      expect(phone.engine.state.rejected).toBe(1);
      expect(await phone.items.get(unsigned.id)).toBeNull();
      expect((await phone.history.entriesOf(task.id)).map((entry) => entry.id)).not.toContain(unsigned.id);
      expect(
        readHistoryEntry(unsigned.id, (await laptop.items.get(unsigned.id))?.body ?? new Uint8Array()),
      ).not.toBeNull();
    },
  );
});
