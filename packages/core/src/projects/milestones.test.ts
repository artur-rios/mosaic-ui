import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { HISTORY_ENTRY_KIND } from '../history/history-records';
import { ItemHistory } from '../history/item-history';
import type { Notes } from '../notes/notes';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, PROJECT_B_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { TrashEntryInProjectError, TrashProjectNotNeededError } from '../trash/trash';
import { VaultTrash } from '../trash/vault-trash';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { MAX_MILESTONE_TITLE_LENGTH, readMilestoneRecord } from './milestone-records';
import {
  MilestoneAmbiguousError,
  MilestoneClosedError,
  MilestoneDateInvalidError,
  MilestoneNotFoundError,
  MilestoneOfAnotherProjectError,
  MilestoneProjectNotIssueError,
  Milestones,
  MilestoneTitleRequiredError,
  MilestoneTitleTakenError,
  MilestoneTitleTooLongError,
  numberedMilestoneTitle,
  TaskMilestoneNotIssueError,
  type Milestone,
} from './milestones';
import { joinProjectWorkItems } from './project-deletion';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  ISSUE_COUNTER_KIND,
  MILESTONE_KIND,
  PROJECT_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import { IssueProjectNeededError } from './task-fields';
import { readWorkItemRecord } from './work-item-records';
import { WorkItems } from './work-items';

// UC-65, managing milestones (FR-IS-07 to FR-IS-11, FR-HI-01, BR-54), over real records, keys and sync: the list with
// each milestone's state, due date and progress, none for one without issues (step 1, AF-04); creating and editing, titles
// refused saying why (step 2, AF-01); closing and reopening whatever its issues (step 3); an issue's milestone set, cleared
// and left behind by a move (FR-IS-08); deleting one, cleared from its issues (AF-02), refused to an agent device here and
// rejected from one elsewhere (AF-03); one title from two devices; restoring; a project's deletion moving or trashing them;
// and the dashboard's milestones due.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  id: string;
  projects: Projects;
  workItems: WorkItems;
  milestones: Milestones;
  history: ItemHistory;
  trash: VaultTrash;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  inbox: VaultInbox;
}

const NO_NOTES = {
  trashEntries: () => Promise.resolve([]),
  restore: () => Promise.reject(new Error('no notes')),
  deletePermanently: () => Promise.reject(new Error('no notes')),
} as unknown as Pick<Notes, 'trashEntries' | 'restore' | 'deletePermanently'>;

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
    ...(newId === undefined ? {} : { newId }),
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
    ...(newId === undefined ? {} : { newId }),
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
  const projects: Projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: joinProjectWorkItems(workItems.project, milestones.project),
    history,
  });
  return {
    id,
    projects,
    workItems,
    milestones,
    history,
    trash: new VaultTrash({ notes: NO_NOTES, projects, workItems, milestones }),
    engine,
    items,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
  };
}

/** An issue project under `keyId` with its board To do and Closed, and its counter, saved on `on`. */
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

/**
 * A laptop holding the issue projects Ops (`ops`, PROJECT_A_KEY_ID) with the issues Rotate the keys and Patch the
 * servers, and App (`app`, PROJECT_B_KEY_ID), and the normal project Home with a task, synced; and a phone, a full
 * device, holding what the laptop synced.
 */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  const ops = await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
  const app = await issueProject(laptop, 'app', 'App', PROJECT_B_KEY_ID);
  const rotate = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
  const patch = await laptop.workItems.createIssue({ project: 'ops', title: 'Patch the servers' });
  const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
  await laptop.engine.sync();
  const phone = await device(vault, clock, { name: 'Phone' });
  await phone.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, phone, ops, app, rotate, patch, task };
}

/** The setting up, and an agent device given Ops, holding what the laptop synced. */
async function withAgent() {
  const set = await setUp();
  const key = set.vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
  if (key === undefined) {
    throw new Error('no key');
  }
  const agent = await device(set.vault, set.clock, { name: 'Agent', agentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  await agent.engine.sync();
  return { ...set, agent, agentRejected: agent.engine.state.rejected };
}

async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

/** The list as text: `<title> [open|closed] <due> <closed>/<total>`. */
function listed(milestones: readonly Milestone[]): string[] {
  return milestones.map(
    (each) =>
      `${each.title} [${each.closed ? 'closed' : 'open'}] ${each.dueDate ?? '-'} ${String(each.progress.closed)}/${String(each.progress.total)}`,
  );
}

describe("a project's milestones (UC-65 steps 1 and 2, FR-IS-07, FR-IS-10, AF-04)", () => {
  it('given milestones created, when the project’s list is read on another device, then each shows its state, due date and progress, the open first by due date', async () => {
    // Arrange
    const { laptop, phone, rotate, patch } = await setUp();
    await laptop.milestones.create('ops', { title: 'Later', dueDate: '2027-03-01' });
    await laptop.milestones.create('ops', { title: 'Undated' });
    const beta = await laptop.milestones.create('ops', {
      title: 'Beta',
      description: '**First** cut',
      dueDate: '2027-01-15',
    });
    const old = await laptop.milestones.create('ops', { title: 'Old', dueDate: '2026-11-01' });
    await laptop.milestones.close(old.id);
    await laptop.workItems.editTask(rotate.id, { milestone: 'beta' });
    await laptop.workItems.editTask(patch.id, { milestone: beta.id });
    await laptop.workItems.closeIssue(patch.id, 'Completed');

    // Act
    await syncAll(laptop, phone);
    const list = await phone.milestones.list('ops');

    // Assert
    expect(listed(list)).toEqual([
      'Beta [open] 2027-01-15 1/2',
      'Later [open] 2027-03-01 0/0',
      'Undated [open] - 0/0',
      'Old [closed] 2026-11-01 0/0',
    ]);
    expect(list[0]).toMatchObject({ id: beta.id, description: '**First** cut', closed: false, closedAt: null });
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given a milestone, when it is saved, then it is encrypted with its project’s content key, its title not in the clear on the remote', async () => {
    // Arrange
    const { vault, laptop } = await setUp();

    // Act
    const milestone = await laptop.milestones.create('ops', { title: 'Secret launch' });
    await laptop.engine.sync();

    // Assert
    const stored = await vault.remote.getItem(milestone.id);
    expect(stored?.contentKeyId).toBe(PROJECT_A_KEY_ID);
    expect(new TextDecoder().decode(stored?.content ?? new Uint8Array())).not.toContain('Secret launch');
  });

  it('given a milestone created and edited, when its history is read, then each entry names the device and the fields it changed, only those', async () => {
    // Arrange
    const { clock, laptop, phone } = await setUp();
    const milestone = await laptop.milestones.create('ops', { title: 'Beta' });
    clock.advance(1_000);

    // Act
    await laptop.milestones.edit(milestone.id, { title: 'Beta', description: 'The first cut', dueDate: '2027-01-15' });
    await laptop.milestones.edit(milestone.id, { title: 'Beta' });
    await syncAll(laptop, phone);

    // Assert
    const entries = await phone.history.entriesOf(milestone.id);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      device: laptop.id,
      changes: { title: { old: null, new: 'Beta' }, project: { old: null, new: expect.any(String) as string } },
    });
    expect(entries[1]?.changes).toEqual({
      description: { old: null, new: 'The first cut' },
      dueDate: { old: null, new: '2027-01-15' },
    });
  });

  it('given a milestone edited on two devices before they sync, when they sync, then each keeps the other’s field (FR-SY-06)', async () => {
    // Arrange
    const { clock, laptop, phone } = await setUp();
    const milestone = await laptop.milestones.create('ops', { title: 'Beta' });
    await syncAll(laptop, phone);
    clock.advance(1_000);

    // Act
    await laptop.milestones.edit(milestone.id, { title: 'Beta 1.0' });
    clock.advance(1_000);
    await phone.milestones.edit(milestone.id, { dueDate: '2027-02-01' });
    await syncAll(laptop, phone);

    // Assert
    for (const each of [laptop, phone]) {
      expect(await each.milestones.get(milestone.id)).toMatchObject({ title: 'Beta 1.0', dueDate: '2027-02-01' });
    }
  });

  it.each([
    ['empty', { title: '  ' }, MilestoneTitleRequiredError],
    ['too long', { title: 'a'.repeat(MAX_MILESTONE_TITLE_LENGTH + 1) }, MilestoneTitleTooLongError],
    ['taken ignoring case', { title: 'BETA' }, MilestoneTitleTakenError],
    ['with a due date that is no day', { title: 'Gamma', dueDate: '2027-02-30' }, MilestoneDateInvalidError],
  ])(
    'given a title %s, when a milestone is created, then it is refused saying why and nothing is saved (AF-01)',
    async (_case, input, refusal) => {
      // Arrange
      const { laptop } = await setUp();
      await laptop.milestones.create('ops', { title: 'Beta' });
      const before = (await laptop.items.ofKind(MILESTONE_KIND)).length;

      // Act
      const creating = laptop.milestones.create('ops', input);

      // Assert
      await expect(creating).rejects.toBeInstanceOf(refusal);
      expect(await laptop.items.ofKind(MILESTONE_KIND)).toHaveLength(before);
    },
  );

  it('given a title of 200 characters, and one another project’s milestone has, when created, then both are taken', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.milestones.create('app', { title: 'Beta' });

    // Act
    const long = await laptop.milestones.create('ops', { title: 'a'.repeat(MAX_MILESTONE_TITLE_LENGTH) });
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });

    // Assert
    expect(long.title).toHaveLength(MAX_MILESTONE_TITLE_LENGTH);
    expect(beta.title).toBe('Beta');
  });

  it('given a milestone, when it is renamed to another’s title ignoring case, then it is refused; its own title in another case is taken', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.milestones.create('ops', { title: 'Alpha' });
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });

    // Act
    const renaming = laptop.milestones.edit(beta.id, { title: 'alpha' });
    const recased = await laptop.milestones.edit(beta.id, { title: 'BETA' });

    // Assert
    await expect(renaming).rejects.toBeInstanceOf(MilestoneTitleTakenError);
    expect(recased.title).toBe('BETA');
  });

  it('given a normal project or none, when its milestones are listed or one is created, then it is refused saying why', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act & Assert
    await expect(laptop.milestones.list('home')).rejects.toBeInstanceOf(MilestoneProjectNotIssueError);
    await expect(laptop.milestones.create('home', { title: 'Beta' })).rejects.toBeInstanceOf(
      MilestoneProjectNotIssueError,
    );
    await expect(laptop.milestones.list('nope')).rejects.toThrow('There is no project with this key.');
  });

  it('given milestones, when one is found by its title in any case, its id or the start of it, then it is that one; otherwise it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });

    // Act & Assert
    expect((await laptop.milestones.find('ops', 'bEtA')).id).toBe(beta.id);
    expect((await laptop.milestones.find('ops', beta.id.toUpperCase())).id).toBe(beta.id);
    expect((await laptop.milestones.find('ops', beta.id.slice(0, 8))).id).toBe(beta.id);
    await expect(laptop.milestones.find('ops', 'Gamma')).rejects.toBeInstanceOf(MilestoneNotFoundError);
    await expect(laptop.milestones.find('app', 'Beta')).rejects.toBeInstanceOf(MilestoneNotFoundError);
  });
});

describe('a milestone by the start of its id (FR-CL-05, UC-70 AF-03)', () => {
  it('given two milestones whose ids share their first 8 characters, when found by them, then it is refused listing both; a shorter start names the rule', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    // Every item made once the project is there gets the next of abcd0000-0001-…, abcd0000-0002-…: history entries too.
    let fixed = 0;
    const laptop = await device(vault, clock, {
      newId: () =>
        fixed === 0 ? crypto.randomUUID() : `abcd0000-${String(fixed++).padStart(4, '0')}-4000-8000-000000000000`,
    });
    const ops = await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
    fixed = 1;
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    const launch = await laptop.milestones.create('ops', { title: 'Launch' });

    // Act
    const ambiguous = laptop.milestones.find('ops', 'ABCD0000');
    const short = laptop.milestones.find('ops', 'abcd');
    const one = await laptop.milestones.find('ops', launch.id);
    const forIssue = laptop.milestones.forIssue(ops, 'abcd0000', null);

    // Assert
    await expect(ambiguous).rejects.toBeInstanceOf(MilestoneAmbiguousError);
    await expect(ambiguous).rejects.toMatchObject({
      code: 'milestone-ambiguous',
      matches: [
        { id: beta.id, kind: 'milestone', title: 'Beta' },
        { id: launch.id, kind: 'milestone', title: 'Launch' },
      ],
    });
    expect(beta.id.startsWith('abcd0000-')).toBe(true);
    await expect(short).rejects.toMatchObject({ code: 'id-prefix-too-short' });
    expect(one.title).toBe('Launch');
    await expect(forIssue).rejects.toBeInstanceOf(MilestoneAmbiguousError);
  });
});

describe('closing and reopening a milestone (UC-65 step 3, FR-IS-09, UC-63 AF-03)', () => {
  it('given a milestone with an open issue, when it is closed and reopened, then its state follows, its issues stay as they were, and each is in its history', async () => {
    // Arrange
    const { clock, laptop, phone, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    clock.advance(1_000);

    // Act
    const closed = await laptop.milestones.close(beta.id);
    await syncAll(laptop, phone);
    const shownClosed = await phone.milestones.get(beta.id);
    clock.advance(1_000);
    await phone.milestones.reopen(beta.id);
    await syncAll(phone, laptop);

    // Assert
    expect(closed).toMatchObject({ closed: true, closedAt: clock.now().getTime() - 1_000 });
    expect(shownClosed).toMatchObject({ closed: true, progress: { closed: 0, total: 1 } });
    expect(await laptop.milestones.get(beta.id)).toMatchObject({ closed: false, closedAt: null });
    expect(await laptop.workItems.task(rotate.id)).toMatchObject({ done: false, milestone: { id: beta.id } });
    const entries = await laptop.history.entriesOf(beta.id);
    expect(entries.map((entry) => Object.keys(entry.changes))).toEqual([
      expect.arrayContaining(['title']),
      ['closedAt'],
      ['closedAt'],
    ]);
    expect(entries[2]?.device).toBe(phone.id);
  });

  it('given a milestone closed already, when it is closed again, then nothing is saved', async () => {
    // Arrange
    const { laptop } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.close(beta.id);
    const entries = (await laptop.items.ofKind(HISTORY_ENTRY_KIND)).length;

    // Act
    await laptop.milestones.close(beta.id);
    await laptop.milestones.reopen(beta.id);
    await laptop.milestones.reopen(beta.id);

    // Assert
    expect(await laptop.items.ofKind(HISTORY_ENTRY_KIND)).toHaveLength(entries + 1);
  });

  it('given a milestone’s issues, when they are closed and reopened, then its progress follows at once; an issue in the Trash counts for none', async () => {
    // Arrange
    const { laptop, rotate, patch } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await laptop.workItems.editTask(patch.id, { milestone: 'Beta' });
    const progress = async () => (await laptop.milestones.get(beta.id))?.progress;

    // Act & Assert
    expect(await progress()).toEqual({ closed: 0, total: 2 });
    await laptop.workItems.closeIssue(rotate.id, 'Completed');
    expect(await progress()).toEqual({ closed: 1, total: 2 });
    await laptop.workItems.closeIssue(patch.id, 'NotPlanned');
    expect(await progress()).toEqual({ closed: 2, total: 2 });
    await laptop.workItems.reopenIssue(rotate.id);
    expect(await progress()).toEqual({ closed: 1, total: 2 });
    await laptop.workItems.deleteTask(rotate.id);
    expect(await progress()).toEqual({ closed: 1, total: 1 });
  });
});

describe("an issue's milestone (FR-IS-08, UC-61 step 1, UC-62 AF-02)", () => {
  it('given milestones, when an issue is created with one by its title, then it names it on every device, in its history', async () => {
    // Arrange
    const { laptop, phone } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });

    // Act
    const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Ship it', milestone: 'beta' });
    await syncAll(laptop, phone);

    // Assert
    expect(issue.milestone).toEqual({ id: beta.id, title: 'Beta', closed: false });
    expect((await phone.workItems.task(issue.id))?.milestone).toEqual({ id: beta.id, title: 'Beta', closed: false });
    expect((await phone.history.entriesOf(issue.id))[0]?.changes.milestone).toEqual({ old: null, new: beta.id });
  });

  it('given an issue with a milestone, when it is cleared, then the issue has none, recorded in its history', async () => {
    // Arrange
    const { clock, laptop, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: beta.id });
    clock.advance(1_000);

    // Act
    const cleared = await laptop.workItems.editTask(rotate.id, { milestone: null });

    // Assert
    expect(cleared.milestone).toBeNull();
    expect((await laptop.history.entriesOf(rotate.id)).at(-1)?.changes).toEqual({
      milestone: { old: beta.id, new: null },
    });
  });

  it('given a closed milestone, when an issue is given it, then it is refused; one that has it already keeps it through an edit', async () => {
    // Arrange
    const { laptop, rotate, patch } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await laptop.milestones.close(beta.id);

    // Act
    const giving = laptop.workItems.editTask(patch.id, { milestone: 'Beta' });
    const creating = laptop.workItems.createIssue({ project: 'ops', title: 'Late', milestone: 'Beta' });
    const kept = await laptop.workItems.editTask(rotate.id, { title: 'Rotate every key', milestone: 'Beta' });

    // Assert
    await expect(giving).rejects.toBeInstanceOf(MilestoneClosedError);
    await expect(creating).rejects.toBeInstanceOf(MilestoneClosedError);
    expect(kept.milestone).toEqual({ id: beta.id, title: 'Beta', closed: true });
  });

  it('given another project’s milestone, when an issue is given it by id or by title, then it is refused', async () => {
    // Arrange
    const { laptop, rotate } = await setUp();
    const other = await laptop.milestones.create('app', { title: 'Launch' });

    // Act & Assert
    await expect(laptop.workItems.editTask(rotate.id, { milestone: other.id })).rejects.toBeInstanceOf(
      MilestoneOfAnotherProjectError,
    );
    await expect(laptop.workItems.editTask(rotate.id, { milestone: 'Launch' })).rejects.toBeInstanceOf(
      MilestoneNotFoundError,
    );
    expect((await laptop.workItems.task(rotate.id))?.milestone).toBeNull();
  });

  it('given a task, when it is given a milestone, then it is refused: only an issue has one', async () => {
    // Arrange
    const { laptop, task } = await setUp();
    await laptop.milestones.create('ops', { title: 'Beta' });

    // Act & Assert
    await expect(laptop.workItems.editTask(task.id, { milestone: 'Beta' })).rejects.toBeInstanceOf(
      TaskMilestoneNotIssueError,
    );
    await expect(
      laptop.workItems.createWorkItem({ project: 'home', title: 'Sand', milestone: 'Beta' }),
    ).rejects.toBeInstanceOf(TaskMilestoneNotIssueError);
  });

  it('given an issue with a milestone, when it moves to another issue project, then it leaves its milestone behind, recorded in its history', async () => {
    // Arrange
    const { clock, laptop, phone, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    clock.advance(1_000);

    // Act
    const moved = await laptop.workItems.editTask(rotate.id, { project: 'app' });
    await syncAll(laptop, phone);

    // Assert
    expect(moved.milestone).toBeNull();
    expect((await phone.workItems.task(rotate.id))?.milestone).toBeNull();
    expect((await phone.history.entriesOf(rotate.id)).at(-1)?.changes.milestone).toEqual({ old: beta.id, new: null });
    expect((await phone.milestones.get(beta.id))?.progress).toEqual({ closed: 0, total: 0 });
  });

  it('given an issue moving to another issue project, when it is given one of that project’s milestones at once, then it has that one', async () => {
    // Arrange
    const { laptop, rotate } = await setUp();
    await laptop.milestones.create('ops', { title: 'Beta' });
    const launch = await laptop.milestones.create('app', { title: 'Launch' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });

    // Act
    const moved = await laptop.workItems.editTask(rotate.id, { project: 'app', milestone: 'Launch' });

    // Assert
    expect(moved).toMatchObject({ projectId: launch.projectId, milestone: { id: launch.id } });
  });

  it('given an issue naming a milestone of another project, as two devices’ changes can leave, when it is read, then it shows none and counts for none', async () => {
    // Arrange
    const { laptop, rotate } = await setUp();
    const other = await laptop.milestones.create('app', { title: 'Launch' });
    const held = await laptop.items.get(rotate.id);
    await laptop.engine.save({
      itemId: rotate.id,
      kind: held?.kind ?? '',
      name: held?.name ?? '',
      contentKeyId: held?.contentKeyId ?? '',
      body: changeRecord(held?.body ?? new Uint8Array(), { milestone: other.id }, 5),
    });

    // Act & Assert
    expect((await laptop.workItems.task(rotate.id))?.milestone).toBeNull();
    expect((await laptop.milestones.get(other.id))?.progress).toEqual({ closed: 0, total: 0 });
  });
});

describe('deleting a milestone (UC-65 AF-02, AF-03, FR-IS-11, UC-50 AF-04)', () => {
  it('given a milestone on issues, one of them in the Trash, when it is deleted, then it is in the Trash and cleared from each, each change in its history, on every device', async () => {
    // Arrange
    const { clock, laptop, phone, rotate, patch } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await laptop.workItems.editTask(patch.id, { milestone: 'Beta' });
    await laptop.workItems.deleteTask(patch.id);
    clock.advance(1_000);

    // Act
    const deleted = await laptop.milestones.delete(beta.id);
    await syncAll(laptop, phone);

    // Assert
    expect(deleted).toMatchObject({ milestone: { id: beta.id, title: 'Beta' }, issues: 2 });
    expect(await phone.milestones.list('ops')).toEqual([]);
    expect((await phone.items.get(beta.id))?.trashedAt).not.toBeNull();
    for (const id of [rotate.id, patch.id]) {
      expect(readWorkItemMilestone(await phone.items.get(id))).toBeNull();
      expect((await phone.history.entriesOf(id)).at(-1)?.changes).toEqual({ milestone: { old: beta.id, new: null } });
    }
    expect((await phone.history.entriesOf(beta.id)).at(-1)?.changes).toEqual({
      trashedAt: { old: null, new: deleted.trashedAt.getTime() },
    });
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given a milestone deleted, when the Trash is listed, then it is an entry under its title, going back to its project', async () => {
    // Arrange
    const { laptop, ops } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.delete(beta.id);

    // Act
    const entry = (await laptop.trash.trashEntries()).find((each) => each.id === beta.id);

    // Assert
    expect(entry).toMatchObject({
      kind: MILESTONE_KIND,
      path: 'Beta',
      milestone: { project: { id: ops, name: 'Ops', key: 'ops' }, withProject: false, needsProject: false },
    });
  });

  it('given an agent device, when it deletes a milestone, then it is refused naming the rule, and nothing changes (AF-03)', async () => {
    // Arrange
    const { laptop, agent, rotate } = await withAgent();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await syncAll(laptop, agent);

    // Act
    const deleting = agent.milestones.delete(beta.id);

    // Assert
    await expect(deleting).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(deleting).rejects.toThrow('An agent device cannot delete milestones. Use a full device.');
    expect(await agent.milestones.get(beta.id)).toMatchObject({ progress: { total: 1 } });
    for (const using of [
      agent.milestones.trashEntries(),
      agent.milestones.restoreFromTrash(beta.id),
      agent.milestones.deleteFromTrash(beta.id),
    ]) {
      await expect(using).rejects.toThrow('An agent device cannot use the Trash');
    }
  });

  it('given an agent device’s revision putting a milestone in the Trash, made around the CLI, when a full device syncs, then it is rejected and the milestone stays (AF-03, §7)', async () => {
    // Arrange
    // The server refuses it; a folder or drive remote has no server, and the memory remote lets it through as one does.
    const { laptop, agent } = await withAgent();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await syncAll(laptop, agent);
    await agent.engine.setTrashed(beta.id, new Date('2026-12-12T11:00:00.000Z'));
    await agent.engine.sync();

    // Act
    await laptop.engine.sync();

    // Assert
    expect((await laptop.items.get(beta.id))?.rejection).toBe('agent-deletion');
    expect(listed(await laptop.milestones.list('ops'))).toEqual(['Beta [open] - 0/0']);
  });
});

describe('milestones on an agent device (UC-65 actors, §7)', () => {
  it('given an agent device given the project, when it creates, edits, closes and reopens a milestone and gives it to an issue, then a full device takes every change and rejects nothing', async () => {
    // Arrange
    const { clock, laptop, agent, rotate, agentRejected } = await withAgent();

    // Act
    const beta = await agent.milestones.create('ops', { title: 'Beta' });
    clock.advance(1_000);
    await agent.milestones.edit(beta.id, { dueDate: '2027-01-01' });
    await agent.milestones.close(beta.id);
    await agent.milestones.reopen(beta.id);
    await agent.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await syncAll(agent, laptop);

    // Assert
    expect(listed(await laptop.milestones.list('ops'))).toEqual(['Beta [open] 2027-01-01 0/1']);
    expect((await laptop.history.entriesOf(beta.id)).map((entry) => entry.device)).toEqual([
      agent.id,
      agent.id,
      agent.id,
      agent.id,
    ]);
    expect(laptop.engine.state.rejected).toBe(0);
    expect(agent.engine.state.rejected).toBe(agentRejected);
  });
});

describe('one title on two devices (AF-01 across devices, FR-PJ-13’s way)', () => {
  it('given two devices that created milestones of one title ignoring case before syncing, when they sync, then the one created first keeps it and the newer is numbered on both', async () => {
    // Arrange
    const { clock, laptop, phone } = await setUp();
    const first = await laptop.milestones.create('ops', { title: 'Beta' });
    clock.advance(1_000);
    const second = await phone.milestones.create('ops', { title: 'BETA' });

    // Act
    await syncAll(laptop, phone);
    const settled = await laptop.projects.settle();
    await syncAll(laptop, phone);

    // Assert
    expect(settled).toBeGreaterThan(0);
    for (const each of [laptop, phone]) {
      expect((await each.milestones.list('ops')).map((milestone) => [milestone.id, milestone.title])).toEqual([
        [first.id, 'Beta'],
        [second.id, 'BETA 2'],
      ]);
    }
    expect(readMilestoneRecord((await phone.items.get(second.id))?.body ?? new Uint8Array())?.title).toBe('BETA 2');
  });

  it('given a long title numbered, when it is numbered, then it stays within 200 characters', () => {
    // Act
    const numbered = numberedMilestoneTitle('a'.repeat(MAX_MILESTONE_TITLE_LENGTH), 12);

    // Assert
    expect(Array.from(numbered)).toHaveLength(MAX_MILESTONE_TITLE_LENGTH);
    expect(numbered.endsWith(' 12')).toBe(true);
  });
});

describe('restoring a milestone (UC-51 AF-04, AF-05 for a milestone, FR-TR-03)', () => {
  it('given a deleted milestone, when it is restored, then it is back in its project but not on the issues it was cleared from, its restoring in its history', async () => {
    // Arrange
    const { clock, laptop, phone, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await laptop.milestones.delete(beta.id);
    clock.advance(1_000);

    // Act
    const restored = await laptop.trash.restore(beta.id);
    await syncAll(laptop, phone);

    // Assert
    expect(restored).toMatchObject({
      kind: MILESTONE_KIND,
      from: 'Beta',
      path: 'Beta',
      milestone: { project: { key: 'ops' }, projectRestored: false, moved: false },
    });
    expect(listed(await phone.milestones.list('ops'))).toEqual(['Beta [open] - 0/0']);
    expect((await phone.workItems.task(rotate.id))?.milestone).toBeNull();
    expect((await phone.history.entriesOf(beta.id)).at(-1)?.changes).toMatchObject({ trashedAt: { new: null } });
  });

  it('given a deleted milestone whose title another milestone took since, when it is restored, then it is numbered', async () => {
    // Arrange
    const { laptop } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.delete(beta.id);
    await laptop.milestones.create('ops', { title: 'beta' });

    // Act
    const restored = await laptop.trash.restore('Beta');

    // Assert
    expect(restored).toMatchObject({ from: 'Beta', path: 'Beta 2' });
    expect((await laptop.milestones.list('ops')).map((each) => each.title).sort()).toEqual(['Beta 2', 'beta']);
  });

  it('given a milestone deleted, then its project, when the milestone is restored, then its project comes back with it (AF-04)', async () => {
    // Arrange
    const { clock, laptop, phone, ops } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.delete(beta.id);
    clock.advance(1_000);
    await laptop.projects.delete('ops', { workItems: 'trash' });

    // Act
    const entry = (await laptop.trash.trashEntries()).find((each) => each.id === beta.id);
    const restored = await laptop.trash.restore(beta.id);
    await syncAll(laptop, phone);

    // Assert
    expect(entry?.milestone).toMatchObject({ withProject: true, needsProject: false });
    expect(restored.milestone).toMatchObject({ project: { id: ops }, projectRestored: true, moved: false });
    expect((await phone.projects.get('ops'))?.id).toBe(ops);
    expect(listed(await phone.milestones.list('ops'))).toEqual(['Beta [open] - 0/0']);
  });

  it('given a milestone whose project is gone for good, when it is restored, then it asks for an issue project, and goes into the one picked, under its key, its history following it (AF-05)', async () => {
    // Arrange
    const { vault, clock, laptop, phone, ops, app } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.create('app', { title: 'beta' });
    await laptop.milestones.delete(beta.id);
    clock.advance(1_000);
    await laptop.projects.delete('ops', { workItems: 'trash' });
    await laptop.projects.deleteFromTrash(ops);
    await syncAll(laptop, phone);

    // Act
    const entry = (await laptop.trash.trashEntries()).find((each) => each.id === beta.id);
    const unasked = laptop.trash.restore(beta.id);
    await expect(unasked).rejects.toBeInstanceOf(IssueProjectNeededError);
    const restored = await laptop.trash.restore(beta.id, { project: 'app' });
    await syncAll(laptop, phone);

    // Assert
    expect(entry?.milestone).toMatchObject({ withProject: false, needsProject: true });
    expect(restored).toMatchObject({ path: 'Beta 2', milestone: { project: { id: app }, moved: true } });
    expect((await phone.milestones.list('app')).map((each) => each.title).sort()).toEqual(['Beta 2', 'beta']);
    expect((await vault.remote.getItem(beta.id))?.contentKeyId).toBe(PROJECT_B_KEY_ID);
    for (const held of await laptop.items.ofKind(HISTORY_ENTRY_KIND)) {
      const entries = await laptop.history.entriesOf(beta.id);
      if (entries.some((each) => each.id === held.itemId)) {
        expect(held.contentKeyId).toBe(PROJECT_B_KEY_ID);
      }
    }
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given an issue with a milestone whose project is gone for good, when the issue is restored into another issue project, then it goes without the milestone, recorded in its history', async () => {
    // Arrange
    const { clock, laptop, ops, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await laptop.workItems.deleteTask(rotate.id);
    clock.advance(1_000);
    await laptop.projects.delete('ops', { workItems: 'trash' });
    await laptop.projects.deleteFromTrash(ops);
    await laptop.engine.sync();
    clock.advance(1_000);

    // Act
    const restored = await laptop.trash.restore(rotate.id, { project: 'app' });

    // Assert
    expect(restored.task?.moved).toBe(true);
    expect((await laptop.workItems.task(rotate.id))?.milestone).toBeNull();
    expect(readWorkItemMilestone(await laptop.items.get(rotate.id))).toBeNull();
    expect((await laptop.history.entriesOf(rotate.id)).at(-1)?.changes.milestone).toEqual({ old: beta.id, new: null });
  });

  it('given a milestone that goes back to its project, when it is restored into a project picked, then it is refused', async () => {
    // Arrange
    const { laptop } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.delete(beta.id);

    // Act & Assert
    await expect(laptop.trash.restore(beta.id, { project: 'app' })).rejects.toBeInstanceOf(TrashProjectNotNeededError);
    await expect(laptop.milestones.restoreFromTrash(beta.id, 'app')).rejects.toBeInstanceOf(TrashProjectNotNeededError);
  });

  it('given a deleted milestone, when it is deleted permanently, then it leaves the Trash and the remote', async () => {
    // Arrange
    const { vault, laptop, phone } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.milestones.delete(beta.id);
    await laptop.engine.sync();

    // Act
    const deleted = await laptop.trash.deletePermanently(beta.id);
    await syncAll(laptop, phone);

    // Assert
    expect(deleted.entry.id).toBe(beta.id);
    expect(await laptop.trash.trashEntries()).toEqual([]);
    expect(await phone.items.get(beta.id)).toBeNull();
    expect(await vault.remote.getItem(beta.id)).toBeNull();
  });
});

describe("a project's deletion and its milestones (UC-31 with UC-65, FR-PJ-10)", () => {
  it('given an issue project with milestones, when it is deleted, then the question counts them', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.milestones.create('ops', { title: 'Beta' });

    // Act
    const deletion = await laptop.projects.deletion('ops');

    // Assert
    expect(deletion.held).toEqual({ workItems: 2, milestones: 1 });
  });

  it('given an issue project with milestones on issues, when it is deleted moving them, then the milestones move with the issues, which keep them, a taken title numbered, under the new key, their history following', async () => {
    // Arrange
    const { vault, clock, laptop, phone, app, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta', dueDate: '2027-01-01' });
    const gamma = await laptop.milestones.create('ops', { title: 'Gamma' });
    await laptop.milestones.create('app', { title: 'BETA' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await syncAll(laptop, phone);
    clock.advance(1_000);

    // Act
    await laptop.projects.delete('ops', { workItems: 'move', moveTo: 'app' });
    await syncAll(laptop, phone);

    // Assert
    for (const each of [laptop, phone]) {
      expect(listed(await each.milestones.list('app'))).toEqual([
        'Beta 2 [open] 2027-01-01 0/1',
        'BETA [open] - 0/0',
        'Gamma [open] - 0/0',
      ]);
      expect((await each.workItems.task(rotate.id))?.milestone).toEqual({
        id: beta.id,
        title: 'Beta 2',
        closed: false,
      });
    }
    for (const id of [beta.id, gamma.id]) {
      expect((await vault.remote.getItem(id))?.contentKeyId).toBe(PROJECT_B_KEY_ID);
      expect((await phone.history.entriesOf(id)).at(-1)?.changes.project).toEqual({
        old: expect.any(String) as string,
        new: app,
      });
    }
    const entries = new Set((await laptop.history.entriesOf(beta.id)).map((entry) => entry.id));
    for (const held of await laptop.items.ofKind(HISTORY_ENTRY_KIND)) {
      if (entries.has(held.itemId)) {
        expect(held.contentKeyId).toBe(PROJECT_B_KEY_ID);
      }
    }
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given an issue project with milestones, when it is deleted with them, then they go to the Trash in its entry and come back with it', async () => {
    // Arrange
    const { clock, laptop, phone, ops, rotate } = await setUp();
    const beta = await laptop.milestones.create('ops', { title: 'Beta' });
    await laptop.workItems.editTask(rotate.id, { milestone: 'Beta' });
    await syncAll(laptop, phone);
    clock.advance(1_000);

    // Act
    await laptop.projects.delete('ops', { workItems: 'trash' });
    await syncAll(laptop, phone);
    const entries = await phone.trash.trashEntries();
    const deleting = phone.milestones.restoreFromTrash(beta.id);
    await phone.trash.restore(ops);
    await syncAll(phone, laptop);

    // Assert
    expect(entries.map((entry) => entry.id)).toEqual([ops]);
    expect(entries[0]?.items).toContainEqual({ itemId: beta.id, kind: MILESTONE_KIND, path: 'Ops' });
    expect(entries[0]?.project?.workItems).toBe(2);
    await expect(deleting).rejects.toBeInstanceOf(TrashEntryInProjectError);
    expect(listed(await laptop.milestones.list('ops'))).toEqual(['Beta [open] - 0/1']);
    expect((await laptop.workItems.task(rotate.id))?.milestone?.id).toBe(beta.id);
  });
});

describe("the dashboard's milestones due (FR-TD-02, UC-38 step 2)", () => {
  it('given open and closed milestones, when the day’s are read, then the open ones due by today are listed with their open issues not due already, overdue marked, the oldest first', async () => {
    // Arrange
    const { laptop, rotate, patch } = await setUp();
    const late = await laptop.milestones.create('ops', { title: 'Late', dueDate: '2026-12-01' });
    const today = await laptop.milestones.create('ops', { title: 'Today', dueDate: '2026-12-12' });
    const closed = await laptop.milestones.create('ops', { title: 'Closed', dueDate: '2026-12-02' });
    await laptop.milestones.create('ops', { title: 'Soon', dueDate: '2026-12-20' });
    const empty = await laptop.milestones.create('app', { title: 'Empty', dueDate: '2026-12-03' });
    await laptop.workItems.editTask(rotate.id, { milestone: late.id });
    await laptop.workItems.editTask(patch.id, { milestone: today.id, dueDate: '2026-12-12' });
    const third = await laptop.workItems.createIssue({ project: 'ops', title: 'Write notes', milestone: today.id });
    const done = await laptop.workItems.createIssue({ project: 'ops', title: 'Done', milestone: today.id });
    await laptop.workItems.closeIssue(done.id, 'Completed');
    await laptop.workItems.createIssue({ project: 'ops', title: 'Hidden', milestone: closed.id });
    await laptop.milestones.close(closed.id);

    // Act
    const due = await laptop.milestones.dueBy('2026-12-12');

    // Assert
    expect(
      due.map((each) => [each.milestone.title, each.project.key, each.overdue, each.issues.map((task) => task.id)]),
    ).toEqual([
      ['Late', 'ops', true, [rotate.id]],
      ['Today', 'ops', false, [third.id]],
    ]);
    expect(due.some((each) => each.milestone.id === empty.id)).toBe(false);
  });

  it('given a closed milestone due, when it is reopened, then its open issues are listed again', async () => {
    // Arrange
    const { laptop, rotate } = await setUp();
    const late = await laptop.milestones.create('ops', { title: 'Late', dueDate: '2026-12-01' });
    await laptop.workItems.editTask(rotate.id, { milestone: late.id });
    await laptop.milestones.close(late.id);
    const whileClosed = await laptop.milestones.dueBy('2026-12-12');

    // Act
    await laptop.milestones.reopen(late.id);

    // Assert
    expect(whileClosed).toEqual([]);
    expect((await laptop.milestones.dueBy('2026-12-12')).map((each) => each.milestone.title)).toEqual(['Late']);
  });
});

/** The milestone a work item's record names, as held; null for none. */
function readWorkItemMilestone(item: { body: Uint8Array } | null): string | null {
  return item === null ? null : (readWorkItemRecord(item.body)?.milestone ?? null);
}
