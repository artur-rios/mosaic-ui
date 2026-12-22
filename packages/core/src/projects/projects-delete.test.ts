import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { ItemTooLargeError } from '../remotes/errors';
import type { Remote } from '../remotes/remote';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { SyncEngine, type RemoteChange } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems, type LocalItem } from '../sync/sync-items';
import { TrashEntryNotFoundError } from '../trash/trash';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import {
  InboxNotDeletableError,
  NO_PROJECT_WORK_ITEMS,
  NoOtherIssueProjectError,
  ProjectMoveTargetInvalidError,
  ProjectWorkItemsChoiceRequiredError,
  type HeldWorkItems,
  type ProjectWorkItems,
  type WorkItemsTarget,
} from './project-deletion';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  changeRecord,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  PROJECT_RECORD_KINDS,
  readBoardColumnRecord,
  readDeletionMark,
  readIssueCounterRecord,
  readViewRecord,
  VIEW_KIND,
} from './project-records';
import { Projects } from './projects';

// UC-31, deleting a project, and the Trash's handling of it (UC-50 AF-02, AF-03, AF-06; UC-51; UC-52; UC-53): the
// project goes to the Trash with its board's columns, its views and its issue counter, as one entry, restored and
// deleted permanently whole; its work items move or go with it through the seam tasks, issues and milestones plug into.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

/** The work items and milestones of projects, as the seam reports them; what deleting a project asked of them. */
class FakeWorkItems implements ProjectWorkItems {
  readonly holding = new Map<string, HeldWorkItems>();
  readonly moves: { projectId: string; to: WorkItemsTarget }[] = [];
  readonly trashings: { projectId: string; trashedAt: Date }[] = [];
  /** The ids of the items trashed with each project, by project id. */
  readonly trashedIds = new Map<string, { trashedAt: Date; ids: string[] }>();

  held(projectId: string): Promise<HeldWorkItems> {
    return Promise.resolve(this.holding.get(projectId) ?? { workItems: 0, milestones: 0 });
  }

  move(projectId: string, to: WorkItemsTarget): Promise<void> {
    this.moves.push({ projectId, to });
    this.holding.delete(projectId);
    return Promise.resolve();
  }

  trash(projectId: string, trashedAt: Date): Promise<void> {
    this.trashings.push({ projectId, trashedAt });
    this.holding.delete(projectId);
    return Promise.resolve();
  }

  trashedWith(projectId: string, trashedAt: Date): Promise<string[]> {
    const trashed = this.trashedIds.get(projectId);
    return Promise.resolve(trashed?.trashedAt.getTime() === trashedAt.getTime() ? trashed.ids : []);
  }

  open(): Promise<ReadonlyMap<string, number>> {
    return Promise.resolve(new Map([...this.holding].map(([projectId, held]) => [projectId, held.workItems])));
  }
}

interface Device {
  name: string;
  inbox: VaultInbox;
  projects: Projects;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  storage: MemorySecureStorage;
  heard: RemoteChange[];
  workItems: FakeWorkItems;
}

interface DeviceOptions {
  name?: string;
  /** The content keys an agent device holds; a full device when absent. */
  agentKeys?: Map<string, Uint8Array>;
  /** The remote as this device reaches it; the vault's when absent. */
  remote?: Remote;
}

async function device(vault: UnlockedVault, clock: FakeClock, options: DeviceOptions = {}): Promise<Device> {
  const name = options.name ?? 'Device';
  const storage = new MemorySecureStorage();
  if (options.agentKeys === undefined) {
    await new VaultKeyStore(storage).save(vault.keys);
  } else {
    await new AgentKeyStore(storage).save({ contentKeys: options.agentKeys });
  }
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name,
    platform: 'Linux',
    client: 'App',
    kind: options.agentKeys === undefined ? 'Full' : 'Agent',
    projects: options.agentKeys === undefined ? null : [...options.agentKeys.keys()],
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: deviceKeys.encryptionPublicKey,
    signingPublicKey: deviceKeys.signingPublicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const remote = options.remote ?? vault.remote;
  const engine = new SyncEngine({
    remote: () => remote,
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
  const heard: RemoteChange[] = [];
  engine.onRemoteChange((change) => heard.push(change));
  const workItems = new FakeWorkItems();
  return {
    name,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects: new Projects({
      items: () => Promise.resolve(items),
      sync: engine,
      keys,
      clock,
      projectWorkItems: workItems,
    }),
    engine,
    items,
    storage,
    heard,
    workItems,
  };
}

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-07T10:00:00.000Z'));
  return { vault, clock };
}

/** The records of the project `projectId` this device holds, in or out of the Trash: its own and those naming it. */
async function recordsOf(on: Device, projectId: string): Promise<LocalItem[]> {
  const records: LocalItem[] = [];
  for (const kind of PROJECT_RECORD_KINDS) {
    for (const item of await on.items.ofKind(kind)) {
      const named =
        kind === BOARD_COLUMN_KIND
          ? readBoardColumnRecord(item.body)?.project
          : kind === VIEW_KIND
            ? readViewRecord(item.body)?.project
            : kind === ISSUE_COUNTER_KIND
              ? readIssueCounterRecord(item.body)?.project
              : item.itemId;
      if (named === projectId) {
        records.push(item);
      }
    }
  }
  return records;
}

/** When each record of the project was put in the Trash, by kind: null for one out of it. */
async function trashTimesOf(on: Device, projectId: string): Promise<[string, number | null][]> {
  return (await recordsOf(on, projectId))
    .map((item): [string, number | null] => [item.kind, item.trashedAt?.getTime() ?? null])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

async function names(on: Device): Promise<string[]> {
  return (await on.projects.list()).map((project) => `${project.name}/${project.key}`);
}

/**
 * A remote whose uploads and permanent deletions of the items in `held` are refused for now, as when a push stops part
 * way; emptying `held` lets them through.
 */
function gated(remote: Remote) {
  const held = new Set<string>();
  const gate = new Proxy(remote, {
    get(target, property, receiver) {
      if (property === 'putItem') {
        return (upload: Parameters<Remote['putItem']>[0]) =>
          held.has(upload.itemId) ? Promise.reject(new ItemTooLargeError(null, null, false)) : target.putItem(upload);
      }
      if (property === 'deleteItem') {
        return (itemId: string) =>
          held.has(itemId) ? Promise.reject(new ItemTooLargeError(null, null, false)) : target.deleteItem(itemId);
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { gate, held };
}

/** What the remote holds of the project `projectId`, deleted permanently or not: each record's kind and Trash time. */
async function remoteRecordsOf(vault: UnlockedVault, ids: readonly string[]) {
  const { changes } = await vault.remote.listChanges(null);
  return changes
    .filter((change) => ids.includes(change.itemId) && change.deleted !== true)
    .map((change) => change.itemId)
    .sort();
}

/** A remote whose uploads of the items `waits` names are refused for now, as when a push stops part way. */
function holding(remote: Remote, waits: (itemId: string) => boolean): Remote {
  return new Proxy(remote, {
    get(target, property, receiver) {
      if (property === 'putItem') {
        return (upload: Parameters<Remote['putItem']>[0]) =>
          waits(upload.itemId) ? Promise.reject(new ItemTooLargeError(null, null, false)) : target.putItem(upload);
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

describe('Projects.delete (UC-31 main flow, AF-02)', () => {
  it('given a normal project without work items, when deleted, then it is listed no more, and its record, columns and view are in the Trash with one deletion time, unasked (AF-02)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    clock.advance(5_000);

    // Act
    const deleted = await laptop.projects.delete('home');

    // Assert
    const at = clock.now().getTime();
    expect(deleted).toMatchObject({ project: { id: home.id, name: 'Home' }, movedTo: null });
    expect(deleted.trashedAt.getTime()).toBe(at);
    expect(await names(laptop)).toEqual(['Inbox/inbox']);
    expect(await laptop.projects.board('home')).toBeNull();
    expect(await trashTimesOf(laptop, home.id)).toEqual([
      [BOARD_COLUMN_KIND, at],
      [BOARD_COLUMN_KIND, at],
      [BOARD_COLUMN_KIND, at],
      [PROJECT_KIND, at],
      [VIEW_KIND, at],
    ]);
    // Each record says when it went with its project, which settling reads (FR-SY-27).
    for (const record of await recordsOf(laptop, home.id)) {
      expect(readDeletionMark(record.body)).toBe(at);
    }
    expect(laptop.workItems.moves).toEqual([]);
    expect(laptop.workItems.trashings).toEqual([]);
  });

  it('given an issue project, when deleted, then its issue counter goes to the Trash with it', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    await laptop.projects.delete(app.id);

    // Assert
    const at = clock.now().getTime();
    expect((await trashTimesOf(laptop, app.id)).filter(([kind]) => kind === ISSUE_COUNTER_KIND)).toEqual([
      [ISSUE_COUNTER_KIND, at],
    ]);
  });

  it('given a project in the Trash, when another project takes its name and key, then it is created or renamed: they are free', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.projects.delete('home');

    // Act
    await laptop.projects.rename('work', { name: 'HOME', key: 'home' });
    await laptop.projects.delete('home');
    await laptop.projects.create({ kind: 'Issue', name: 'Home', key: 'home' });

    // Assert
    expect(await names(laptop)).toEqual(['Home/home']);
  });

  it('given no project with the key, when deleted, then it is refused as not found', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);

    // Act
    const deleting = laptop.projects.delete('nothing');

    // Assert
    await expect(deleting).rejects.toBeInstanceOf(ProjectNotFoundError);
  });
});

describe('Projects.delete and the Inbox (UC-31 AF-01, UC-50 AF-03, FR-PJ-03)', () => {
  it('given the Inbox, when deleted, then it is refused and nothing goes to the Trash (AF-01)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const [inbox] = await laptop.projects.list();

    // Act
    const deleting = laptop.projects.delete('inbox');
    const asking = laptop.projects.deletion('inbox');

    // Assert
    await expect(deleting).rejects.toBeInstanceOf(InboxNotDeletableError);
    await expect(asking).rejects.toThrow('The Inbox cannot be deleted.');
    expect((await trashTimesOf(laptop, inbox?.id ?? '')).every(([, at]) => at === null)).toBe(true);
  });

  it("given another device's revision putting the Inbox's records in the Trash, when synced, then the Inbox is still listed and a full device takes them out of the Trash", async () => {
    // Arrange: a full device of another version puts the Inbox in the Trash, which no device of this one does.
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const phone = await device(vault, clock);
    await laptop.inbox.ensure();
    await laptop.engine.sync();
    await phone.engine.sync();
    const [inbox] = await phone.projects.list();
    for (const record of await recordsOf(phone, inbox?.id ?? '')) {
      await phone.engine.setTrashed(record.itemId, clock.now());
    }
    await phone.engine.sync();

    // Act
    await laptop.engine.sync();
    const listed = await names(laptop);
    const settled = await laptop.projects.settle();
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(listed).toEqual(['Inbox/inbox']);
    expect(settled).toBe(5);
    for (const on of [laptop, phone]) {
      expect((await trashTimesOf(on, inbox?.id ?? '')).every(([, at]) => at === null)).toBe(true);
      expect((await on.projects.board('inbox'))?.columns.map((column) => column.name)).toEqual([
        'To do',
        'Doing',
        'Done',
      ]);
    }
    expect(await laptop.projects.trashEntries()).toEqual([]);
  });
});

describe('Projects.delete on an agent device (UC-31 AF-05, System Requirements Document §7)', () => {
  it('given an agent device, when it asks to delete a project or deletes it, then it is refused and nothing goes to the Trash', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.engine.sync();
    const keyRing = await storedKeyRing(laptop.storage);
    const agent = await device(vault, clock, {
      agentKeys: new Map([[home.contentKeyId, keyRing?.keys.get(home.contentKeyId) ?? new Uint8Array(32)]]),
    });
    await agent.engine.sync();

    // Act
    const asking = agent.projects.deletion('home');
    const deleting = agent.projects.delete('home');

    // Assert
    const refusal = new AgentDeviceRefusedError('An agent device cannot delete projects. Use a full device.');
    await expect(asking).rejects.toEqual(refusal);
    await expect(deleting).rejects.toEqual(refusal);
    expect((await trashTimesOf(agent, home.id)).every(([, at]) => at === null)).toBe(true);
  });

  it("given an agent device that puts a project's view and issue counter in the Trash, when a full device syncs, then it rejects them and keeps them out of the Trash", async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.engine.sync();
    const keyRing = await storedKeyRing(laptop.storage);
    const agent = await device(vault, clock, {
      agentKeys: new Map([[app.contentKeyId, keyRing?.keys.get(app.contentKeyId) ?? new Uint8Array(32)]]),
    });
    await agent.engine.sync();
    const targets = (await recordsOf(agent, app.id)).filter(
      (item) => item.kind === VIEW_KIND || item.kind === ISSUE_COUNTER_KIND,
    );
    for (const target of targets) {
      await agent.engine.setTrashed(target.itemId, clock.now());
    }
    await agent.engine.sync();

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(targets).toHaveLength(2);
    expect(report.rejected).toBe(2);
    expect((await trashTimesOf(laptop, app.id)).every(([, at]) => at === null)).toBe(true);
  });
});

describe("Projects.deletion and the project's work items (UC-31 step 2, AF-02, AF-04, FR-PJ-10)", () => {
  it('given a normal project holding tasks, when its deletion is asked about, then it says how many and offers the Inbox', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    laptop.workItems.holding.set(home.id, { workItems: 3, milestones: 0 });

    // Act
    const deletion = await laptop.projects.deletion('home');

    // Assert
    expect(deletion.project.id).toBe(home.id);
    expect(deletion.held).toEqual({ workItems: 3, milestones: 0 });
    expect(deletion.moveTargets.map((project) => project.key)).toEqual(['inbox']);
  });

  it('given a normal project holding tasks, when deleted without saying where they go, then it is refused and nothing changes (step 2)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    laptop.workItems.holding.set(home.id, { workItems: 3, milestones: 0 });

    // Act
    const deleting = laptop.projects.delete('home');

    // Assert
    await expect(deleting).rejects.toBeInstanceOf(ProjectWorkItemsChoiceRequiredError);
    await expect(laptop.projects.delete('home')).rejects.toThrow(
      'The project holds 3 tasks: move them to the Inbox, or delete them with it.',
    );
    expect(await names(laptop)).toEqual(['Inbox/inbox', 'Home/home']);
    expect(laptop.workItems.moves).toEqual([]);
  });

  it("given a normal project holding tasks, when deleted moving them, then they go to the Inbox's first column, and the project to the Trash (step 3)", async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    laptop.workItems.holding.set(home.id, { workItems: 2, milestones: 0 });
    const inbox = await laptop.projects.board('inbox');

    // Act
    const deleted = await laptop.projects.delete('home', { workItems: 'move' });

    // Assert
    expect(laptop.workItems.moves).toEqual([
      {
        projectId: home.id,
        to: {
          projectId: inbox?.project.id,
          contentKeyId: inbox?.project.contentKeyId,
          firstColumnId: inbox?.columns[0]?.id,
          lastColumnId: inbox?.columns[2]?.id,
        },
      },
    ]);
    expect(laptop.workItems.trashings).toEqual([]);
    expect(deleted.movedTo?.key).toBe('inbox');
    expect(deleted.held).toEqual({ workItems: 2, milestones: 0 });
    expect(await names(laptop)).toEqual(['Inbox/inbox']);
  });

  it('given a normal project holding tasks, when deleted with them, then they go to the Trash at its deletion time, listed, restored and deleted permanently with it', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    laptop.workItems.holding.set(home.id, { workItems: 2, milestones: 0 });

    // Act
    const deleted = await laptop.projects.delete('home', { workItems: 'trash' });

    // Assert
    expect(laptop.workItems.trashings).toEqual([{ projectId: home.id, trashedAt: deleted.trashedAt }]);
    expect(laptop.workItems.moves).toEqual([]);
    expect(deleted.movedTo).toBeNull();
  });

  it('given an issue project holding issues and milestones, when its deletion is asked about, then only the other issue projects out of the Trash are offered', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic api', key: 'api' });
    await laptop.projects.create({ kind: 'Issue', name: 'Old', key: 'old' });
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.delete('old');
    laptop.workItems.holding.set(app.id, { workItems: 4, milestones: 1 });

    // Act
    const deletion = await laptop.projects.deletion('app');

    // Assert
    expect(deletion.held).toEqual({ workItems: 4, milestones: 1 });
    expect(deletion.moveTargets.map((project) => project.key)).toEqual(['api']);
    await expect(laptop.projects.delete('app')).rejects.toThrow(
      'The project holds 4 issues and 1 milestone: move them to another issue project, or delete them with it.',
    );
  });

  it("given an issue project holding issues, when deleted moving them to another issue project, then they go to that board's first column", async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic api', key: 'api' });
    laptop.workItems.holding.set(app.id, { workItems: 4, milestones: 1 });
    const api = await laptop.projects.board('api');

    // Act
    const deleted = await laptop.projects.delete('app', { workItems: 'move', moveTo: 'api' });

    // Assert
    expect(laptop.workItems.moves).toEqual([
      {
        projectId: app.id,
        to: {
          projectId: api?.project.id,
          contentKeyId: api?.project.contentKeyId,
          firstColumnId: api?.columns[0]?.id,
          lastColumnId: api?.columns[2]?.id,
        },
      },
    ]);
    expect(deleted.movedTo?.key).toBe('api');
    expect(await names(laptop)).toEqual(['Mosaic api/api']);
  });

  it('given an issue project holding issues, when moved to itself, a normal project or no project, then it is refused and nothing changes', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic api', key: 'api' });
    laptop.workItems.holding.set(app.id, { workItems: 1, milestones: 0 });

    // Act
    const refusals = await Promise.allSettled(
      [undefined, 'app', 'inbox', 'nothing'].map((moveTo) =>
        laptop.projects.delete('app', { workItems: 'move', ...(moveTo === undefined ? {} : { moveTo }) }),
      ),
    );

    // Assert
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({
        status: 'rejected',
        reason: expect.any(ProjectMoveTargetInvalidError) as unknown,
      });
    }
    expect(await names(laptop)).toEqual(['Inbox/inbox', 'Mosaic api/api', 'Mosaic app/app']);
    expect(laptop.workItems.moves).toEqual([]);
  });

  it('given the only issue project holding issues, when its deletion is asked about, then moving is not offered, and moving is refused (AF-04)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    laptop.workItems.holding.set(app.id, { workItems: 2, milestones: 0 });

    // Act
    const deletion = await laptop.projects.deletion('app');
    const moving = laptop.projects.delete('app', { workItems: 'move', moveTo: 'inbox' });

    // Assert
    expect(deletion.moveTargets).toEqual([]);
    await expect(moving).rejects.toBeInstanceOf(NoOtherIssueProjectError);
    await expect(laptop.projects.delete('app')).rejects.toThrow(
      'The project holds 2 issues: there is no other issue project to move them to, so delete them with it.',
    );
    await laptop.projects.delete('app', { workItems: 'trash' });
    expect(laptop.workItems.trashings.map((each) => each.projectId)).toEqual([app.id]);
  });

  it('given a project without work items, when deleted with a choice, then the choice is not needed and nothing is asked of the work items (AF-02)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    const deleted = await laptop.projects.delete('app', { workItems: 'move', moveTo: 'nothing' });

    // Assert
    expect(deleted.held).toEqual({ workItems: 0, milestones: 0 });
    expect(laptop.workItems.moves).toEqual([]);
    expect(laptop.workItems.trashings).toEqual([]);
  });

  it('given no work items plugged in, when a project is deleted, then it holds none and goes unasked', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const projects = new Projects({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { create: () => Promise.resolve(vault.keys.personalKeyId), requireFullDevice: () => Promise.resolve() },
      clock,
    });
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    const deleted = await projects.delete('home');

    // Assert
    expect(deleted.held).toEqual({ workItems: 0, milestones: 0 });
    expect(await NO_PROJECT_WORK_ITEMS.trashedWith('any', new Date())).toEqual([]);
  });
});

describe('Projects in the Trash (UC-51, UC-52 for a project)', () => {
  it('given a project deleted, when the Trash is read, then it is one entry with its name, kind, key and every record, and the Inbox never is', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    laptop.workItems.holding.set(app.id, { workItems: 2, milestones: 0 });
    const deleted = await laptop.projects.delete('app', { workItems: 'trash' });
    laptop.workItems.trashedIds.set(app.id, { trashedAt: deleted.trashedAt, ids: ['issue-1', 'issue-2'] });

    // Act
    const entries = await laptop.projects.trashEntries();

    // Assert
    expect(entries).toEqual([
      {
        id: app.id,
        kind: 'project',
        path: 'Mosaic app',
        trashedAt: deleted.trashedAt,
        files: [],
        folders: [],
        items: expect.any(Array) as unknown,
        project: { kind: 'Issue', key: 'app', workItems: 2 },
      },
    ]);
    const records = (await recordsOf(laptop, app.id)).map((item) => item.itemId);
    expect(entries[0]?.items.map((item) => item.itemId).sort()).toEqual([...records, 'issue-1', 'issue-2'].sort());
    expect(entries[0]?.items.at(-1)?.itemId).toBe(app.id);
  });

  it('given a project in the Trash, when restored, then it is listed again with its columns, view and counter out of the Trash', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.projects.renameColumn('app', (await laptop.projects.board('app'))?.columns[1]?.id ?? '', 'Review');
    await laptop.projects.delete('app');
    clock.advance(60_000);

    // Act
    const restored = await laptop.projects.restoreFromTrash(app.id);

    // Assert
    expect(restored).toMatchObject({
      project: { id: app.id, name: 'Mosaic app', key: 'app' },
      from: { name: 'Mosaic app', key: 'app' },
    });
    expect(await names(laptop)).toEqual(['Mosaic app/app']);
    expect((await laptop.projects.board('app'))?.columns.map((column) => column.name)).toEqual([
      'To do',
      'Review',
      'Closed',
    ]);
    expect((await trashTimesOf(laptop, app.id)).every(([, at]) => at === null)).toBe(true);
    expect(await laptop.projects.trashEntries()).toEqual([]);
  });

  it('given a project in the Trash whose name and key another project took since, when restored, then it takes the next numbered name and key (UC-51 AF-01, FR-PJ-13)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const old = await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.projects.delete('work');
    await laptop.projects.create({ kind: 'Normal', name: 'WORK', key: 'work' });
    await laptop.projects.create({ kind: 'Normal', name: 'Work 2', key: 'work-2' });

    // Act
    const restored = await laptop.projects.restoreFromTrash(old.id);
    const settled = await laptop.projects.settle();

    // Assert
    expect(restored.project).toMatchObject({ id: old.id, name: 'Work 3', key: 'work-3' });
    expect(restored.from).toEqual({ name: 'Work', key: 'work' });
    expect(settled).toBe(0);
    expect(await names(laptop)).toEqual(['WORK/work', 'Work 2/work-2', 'Work 3/work-3']);
  });

  it('given a project in the Trash with work items deleted with it, when restored, then they are restored with it', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const task = await laptop.engine.save({
      kind: 'task-for-test',
      name: 'task-for-test',
      body: new Uint8Array([1]),
      contentKeyId: home.contentKeyId,
    });
    laptop.workItems.holding.set(home.id, { workItems: 1, milestones: 0 });
    const deleted = await laptop.projects.delete('home', { workItems: 'trash' });
    await laptop.engine.setTrashed(task.itemId, deleted.trashedAt);
    laptop.workItems.trashedIds.set(home.id, { trashedAt: deleted.trashedAt, ids: [task.itemId] });

    // Act
    await laptop.projects.restoreFromTrash(home.id);

    // Assert
    expect((await laptop.engine.item(task.itemId))?.trashedAt).toBeNull();
  });

  it('given nothing in the Trash with the identifier, or the Inbox, when restored, then it is refused as not found', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const [inbox] = await laptop.projects.list();

    // Act
    const refusals = await Promise.allSettled(
      [home.id, inbox?.id ?? '', 'nothing'].map((id) => laptop.projects.restoreFromTrash(id)),
    );

    // Assert
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({ status: 'rejected', reason: expect.any(TrashEntryNotFoundError) as unknown });
    }
  });

  it('given a project in the Trash, when deleted permanently, then none of its records is left, here or on the remote', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.engine.sync();
    await laptop.projects.delete('app');
    await laptop.engine.sync();
    const ids = (await recordsOf(laptop, app.id)).map((item) => item.itemId);

    // Act
    const deleted = await laptop.projects.deleteFromTrash(app.id);
    const listedMeanwhile = await laptop.projects.trashEntries();
    await laptop.engine.sync();

    // Assert
    expect(deleted.waiting).toBe(6);
    expect(deleted.entry.id).toBe(app.id);
    expect(listedMeanwhile).toEqual([]);
    expect(await recordsOf(laptop, app.id)).toEqual([]);
    for (const id of ids) {
      expect(await vault.remote.getItem(id)).toBeNull();
    }
  });

  it('given a project deleted, when 30 days pass and the server purges, then every one of its records goes at once, and every device removes them', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const phone = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.projects.delete('app');
    await laptop.engine.sync();
    await phone.engine.sync();
    const ids = (await recordsOf(phone, app.id)).map((item) => item.itemId);

    // Act
    clock.advance(30 * 86_400_000 + 1);
    const purged = vault.remote.purgeTrash(new Date(clock.now().getTime() - 30 * 86_400_000));
    await phone.engine.sync();

    // Assert
    expect(purged.sort()).toEqual([...ids].sort());
    expect(await recordsOf(phone, app.id)).toEqual([]);
    expect(await phone.projects.trashEntries()).toEqual([]);
  });

  it('given an agent device, when it restores or deletes a project permanently, then it is refused', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.delete('home');
    await laptop.engine.sync();
    const keyRing = await storedKeyRing(laptop.storage);
    const agent = await device(vault, clock, {
      agentKeys: new Map([[home.contentKeyId, keyRing?.keys.get(home.contentKeyId) ?? new Uint8Array(32)]]),
    });
    await agent.engine.sync();

    // Act
    const results = await Promise.allSettled([
      agent.projects.restoreFromTrash(home.id),
      agent.projects.deleteFromTrash(home.id),
    ]);

    // Assert
    for (const result of results) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: new AgentDeviceRefusedError('An agent device cannot use the Trash. Use a full device.'),
      });
    }
  });
});

describe('Projects deleted across devices (UC-31, UC-50 AF-06, UC-52 AF-04, FR-SY-27)', () => {
  it('given a project deleted on the laptop, when both sync, then the phone lists it no more and holds it in its Trash; restored there, the laptop lists it again', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const phone = await device(vault, clock);
    const app = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    await laptop.projects.delete('app');
    await laptop.engine.sync();
    await phone.engine.sync();
    const listed = await names(phone);
    const entries = await phone.projects.trashEntries();
    await phone.projects.restoreFromTrash(app.id);
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(listed).toEqual([]);
    expect(entries.map((entry) => [entry.kind, entry.path, entry.items.length])).toEqual([
      ['project', 'Mosaic app', 6],
    ]);
    expect(await names(laptop)).toEqual(['Mosaic app/app']);
    expect((await laptop.projects.board('app'))?.columns).toHaveLength(3);
    expect(await laptop.projects.settle()).toBe(0);
  });

  it('given a project renamed on the phone before it synced its deletion on the laptop, when both sync and settle, then the whole project comes back on both, renamed, and the laptop hears the phone brought it back', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock, { name: 'Laptop' });
    const phone = await device(vault, clock, { name: 'Phone' });
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.advance(1_000);
    await phone.projects.rename('home', { name: 'House' });
    clock.advance(1_000);
    await laptop.projects.delete('home');

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.settle();
    await phone.engine.sync();
    await laptop.engine.sync();
    await laptop.projects.settle();
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await names(on)).toEqual(['House/home']);
      expect((await trashTimesOf(on, home.id)).every(([, at]) => at === null)).toBe(true);
      expect(await on.projects.trashEntries()).toEqual([]);
    }
    expect(laptop.heard.filter((change) => change.cameBack)).toEqual([
      expect.objectContaining({ itemId: home.id, kind: PROJECT_KIND, by: 'Phone' }),
    ]);
  });

  it('given a column renamed on the phone before it synced the deletion the laptop made first, when both sync and settle, then the whole project comes back, not only the column', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock, { name: 'Laptop' });
    const phone = await device(vault, clock, { name: 'Phone' });
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.engine.sync();
    await phone.engine.sync();
    const doing = (await phone.projects.board('home'))?.columns[1]?.id ?? '';
    clock.advance(1_000);
    await laptop.projects.delete('home');
    await laptop.engine.sync();
    clock.advance(1_000);
    await phone.projects.renameColumn('home', doing, 'In progress');

    // Act
    await phone.engine.sync();
    await phone.projects.settle();
    await phone.engine.sync();
    await laptop.engine.sync();
    await laptop.projects.settle();
    await laptop.engine.sync();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await names(on)).toEqual(['Home/home']);
      expect((await on.projects.board('home'))?.columns.map((column) => column.name)).toEqual([
        'To do',
        'In progress',
        'Done',
      ]);
      expect((await trashTimesOf(on, home.id)).every(([, at]) => at === null)).toBe(true);
    }
    expect(laptop.heard.filter((change) => change.cameBack)).toEqual([
      expect.objectContaining({ itemId: doing, kind: BOARD_COLUMN_KIND, by: 'Phone' }),
    ]);
  });

  it('given a column added on the phone to a project the laptop deleted meanwhile, when both sync and settle, then the new column goes to the Trash with the project', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const phone = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.addColumn('home', 'Review');
    clock.advance(1_000);
    const deleted = await laptop.projects.delete('home');

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.settle();
    await phone.engine.sync();
    await laptop.engine.sync();
    await laptop.projects.settle();

    // Assert
    for (const on of [laptop, phone]) {
      expect(await names(on)).toEqual([]);
      const times = await trashTimesOf(on, home.id);
      expect(times).toHaveLength(6);
      expect(times.every(([, at]) => at === deleted.trashedAt.getTime())).toBe(true);
      expect((await on.projects.trashEntries())[0]?.items).toHaveLength(6);
    }
  });

  for (const [held, which] of [
    ['members', 'the project before its columns, view and counter'],
    ['project', 'the columns, view and counter before the project'],
  ] as const) {
    it(`given the laptop's deletion arriving part way, ${which}, when the phone settles meanwhile, then nothing comes back, and once the rest arrives the project is whole in the Trash`, async () => {
      // Arrange: the laptop's uploads of some records wait, as when a push stops part way.
      const { vault, clock } = await setUp();
      let waits: (itemId: string) => boolean = () => false;
      const laptop = await device(vault, clock, { remote: holding(vault.remote, (itemId) => waits(itemId)) });
      const phone = await device(vault, clock);
      const app = await phone.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
      await phone.engine.sync();
      await laptop.engine.sync();
      await laptop.projects.delete('app');
      waits = (itemId) => (held === 'project') === (itemId === app.id);

      // Act
      await laptop.engine.sync();
      await phone.engine.sync();
      const partly = await trashTimesOf(phone, app.id);
      await phone.projects.settle();
      await phone.engine.sync();
      waits = () => false;
      await laptop.engine.sync();
      await phone.engine.sync();
      await phone.projects.settle();
      await phone.engine.sync();
      await laptop.engine.sync();
      await laptop.projects.settle();

      // Assert
      expect(
        partly.filter(([kind, at]) => at !== null && (kind === PROJECT_KIND) === (held === 'members')),
      ).not.toEqual([]);
      for (const on of [laptop, phone]) {
        expect(await names(on)).toEqual([]);
        const times = await trashTimesOf(on, app.id);
        expect(times).toHaveLength(6);
        expect(new Set(times.map(([, at]) => at))).toEqual(new Set([clock.now().getTime()]));
      }
    });
  }

  it('given a project restored on the phone before the laptop deleted it permanently, when both sync, then the deletion is refused and the project is back on both (UC-52 AF-04)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const phone = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.delete('home');
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.restoreFromTrash(home.id);
    await phone.engine.sync();
    const refused: string[] = [];
    laptop.engine.onDeletionRefused((refusal) => refused.push(refusal.itemId));

    // Act
    await laptop.projects.deleteFromTrash(home.id);
    await laptop.engine.sync();
    await laptop.projects.settle();

    // Assert
    expect(refused).toContain(home.id);
    expect(await names(laptop)).toEqual(['Home/home']);
    expect((await laptop.projects.board('home'))?.columns).toHaveLength(3);
  });
});

describe('Projects restored on one device while deleted permanently on another (UC-31, UC-52 AF-01, AF-04)', () => {
  /** A project in the Trash of both devices, then restored on the phone and deleted permanently on the laptop. */
  async function racing() {
    const { vault, clock } = await setUp();
    const phoneGate = gated(vault.remote);
    const laptopGate = gated(vault.remote);
    const laptop = await device(vault, clock, { name: 'Laptop', remote: laptopGate.gate });
    const phone = await device(vault, clock, { name: 'Phone', remote: phoneGate.gate });
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const ids = (await recordsOf(laptop, home.id)).map((record) => record.itemId);
    const members = ids.filter((id) => id !== home.id);
    await laptop.projects.delete('home');
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.projects.restoreFromTrash(home.id);
    await laptop.projects.deleteFromTrash(home.id);
    return { vault, laptop, phone, home, ids, members, phoneGate, laptopGate };
  }

  /** Both devices sync, then settle, then sync again, as many times as it takes to be still. */
  async function settleBoth(...devices: Device[]) {
    for (let round = 0; round < 3; round++) {
      for (const each of devices) {
        await each.engine.sync();
        await each.projects.settle();
        await each.engine.sync();
      }
    }
  }

  it("given the phone's restoring of the record reaching the server first and of its columns after the laptop's deletion, when both sync, then the whole project is back on both", async () => {
    // Arrange
    const { vault, laptop, phone, ids, members, phoneGate } = await racing();
    for (const member of members) {
      phoneGate.held.add(member);
    }
    await phone.engine.push();

    // Act: the laptop sends its deletion without hearing of the restoring first; the phone's columns follow.
    await laptop.engine.push();
    phoneGate.held.clear();
    await settleBoth(phone, laptop);

    // Assert
    for (const each of [laptop, phone]) {
      expect(await names(each)).toEqual(['Home/home']);
      expect((await each.projects.board('home'))?.columns.map((column) => column.name)).toEqual([
        'To do',
        'Doing',
        'Done',
      ]);
      expect(await each.projects.trashEntries()).toEqual([]);
    }
    expect(await remoteRecordsOf(vault, ids)).toEqual([...ids].sort());
  });

  it('given the laptop hearing of the restoring before it sends its deletion, when both sync, then the whole project is back on both', async () => {
    // Arrange
    const { laptop, phone, members, phoneGate } = await racing();
    for (const member of members) {
      phoneGate.held.add(member);
    }
    await phone.engine.push();

    // Act
    await laptop.engine.sync();
    phoneGate.held.clear();
    await settleBoth(phone, laptop);

    // Assert
    for (const each of [laptop, phone]) {
      expect((await each.projects.board('home'))?.columns).toHaveLength(3);
    }
  });

  it("given the laptop's deletion of the record reaching the server first and of its columns after the phone's restoring, when both sync, then nothing of the project is left anywhere", async () => {
    // Arrange
    const { vault, laptop, phone, ids, members, laptopGate } = await racing();
    for (const member of members) {
      laptopGate.held.add(member);
    }
    await laptop.engine.push();

    // Act: the phone sends its restoring without hearing of the deletion first; the laptop's columns follow.
    await phone.engine.push();
    laptopGate.held.clear();
    await settleBoth(laptop, phone);

    // Assert
    expect(await remoteRecordsOf(vault, ids)).toEqual([]);
    for (const each of [laptop, phone]) {
      expect(await names(each)).toEqual([]);
      expect(await each.projects.trashEntries()).toEqual([]);
      expect(await recordsOf(each, ids[0] ?? '')).toEqual([]);
      expect(await each.items.countPending()).toBe(0);
    }
  });

  it('given the laptop offline when it deleted the project permanently, when the phone restored the record first and the queued deletion is sent, then its columns are kept and the project is whole on both', async () => {
    // Arrange: the laptop deletes while the server cannot be reached, which queues every deletion (UC-52 AF-01); the
    // phone's restoring of the record reaches the server, and of its columns not yet.
    const { vault, laptop, phone, ids, members, phoneGate, laptopGate } = await racing();
    for (const id of ids) {
      laptopGate.held.add(id);
    }
    await laptop.engine.push();
    for (const member of members) {
      phoneGate.held.add(member);
    }
    await phone.engine.push();

    // Act: the laptop is back, and sends what it queued before hearing of the restoring.
    laptopGate.held.clear();
    await laptop.engine.push();
    phoneGate.held.clear();
    await settleBoth(laptop, phone);

    // Assert
    for (const each of [laptop, phone]) {
      expect((await each.projects.board('home'))?.columns).toHaveLength(3);
    }
    expect(await remoteRecordsOf(vault, ids)).toEqual([...ids].sort());
  });

  it("given only the project's record deleted before the device stopped, when its records are read, then the Trash lists nothing broken and they wait for the purge", async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.delete('home');
    await laptop.engine.sync();

    // Act: as if it stopped between the record and its members.
    await laptop.engine.deletePermanently(home.id);
    await laptop.engine.sync();

    // Assert
    expect(await laptop.projects.trashEntries()).toEqual([]);
    expect(await laptop.projects.list()).toEqual([]);
    expect((await laptop.items.ofKind(BOARD_COLUMN_KIND)).every((column) => column.trashedAt !== null)).toBe(true);
  });
});

describe('Projects.projectOf', () => {
  it('given a project and its records, when asked whose they are, then each answers the project, and none once it is in the Trash', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const home = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const records = await recordsOf(laptop, home.id);

    // Act
    const owners = await Promise.all(records.map((record) => laptop.projects.projectOf(record.itemId)));
    await laptop.projects.delete('home');
    const afterwards = await laptop.projects.projectOf(home.id);

    // Assert
    expect(owners.map((owner) => owner?.id)).toEqual(records.map(() => home.id));
    expect(afterwards).toBeNull();
    expect(await laptop.projects.projectOf('nothing')).toBeNull();
  });
});

describe('changeRecord and the deletion mark', () => {
  it('given a record without a mark, when read, then it has none', () => {
    expect(readDeletionMark(changeRecord(new Uint8Array(), { name: 'x' }, 1))).toBeNull();
  });
});
