import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { ItemChangedError, SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { randomKey } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import {
  ColumnLimitReachedError,
  ColumnMinimumReachedError,
  ColumnMoveToItselfError,
  ColumnNameRequiredError,
  ColumnNameTakenError,
  ColumnNotFoundError,
  ColumnPositionInvalidError,
  type BoardWorkItems,
  type ColumnWorkItem,
  type LastColumnChange,
} from './board-columns';
import { ProjectNotFoundError } from './project-names';
import {
  BOARD_COLUMN_KIND,
  PROJECT_KIND,
  readBoardColumnRecord,
  writeBoardColumnRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';

// UC-30 (FR-PJ-05 to FR-PJ-08): a board's columns added, renamed, reordered and removed on one device and seen on
// another once both sync; the bounds of 2 and 8 (AF-01, AF-02); names unique in the board (AF-03); which column is last
// before and after (AF-04); a removed column's work items moved first, through the seam the work items plug into
// (UC-32, UC-61), and none lost when another device moved one into it offline; and the owner's three rules for boards
// two devices changed offline.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

/** A project's work items as the seam holds them, for the tests: what UC-32 and UC-61 will hold as records. */
class FakeWorkItems implements BoardWorkItems {
  readonly items: (ColumnWorkItem & { project: string })[] = [];
  readonly moves: { project: string; ids: string[]; columnId: string; lastColumnId: string }[] = [];
  readonly lastChanges: { project: string; change: LastColumnChange }[] = [];
  readonly settled: { project: string; ids: string[]; lastColumnId: string; orderedAt: number }[] = [];

  put(project: string, id: string, columnId: string, done = false): void {
    this.items.push({ project, id, columnId, done });
  }

  of(projectId: string): Promise<ColumnWorkItem[]> {
    return Promise.resolve(
      this.items.filter((item) => item.project === projectId).map(({ id, columnId, done }) => ({ id, columnId, done })),
    );
  }

  move(projectId: string, ids: readonly string[], columnId: string, { lastColumnId }: { lastColumnId: string }) {
    this.moves.push({ project: projectId, ids: [...ids], columnId, lastColumnId });
    for (const item of this.items) {
      if (item.project === projectId && ids.includes(item.id)) {
        item.columnId = columnId;
        item.done = columnId === lastColumnId;
      }
    }
    return Promise.resolve();
  }

  settleDone(
    projectId: string,
    ids: readonly string[],
    { lastColumnId, orderedAt }: { lastColumnId: string; orderedAt: number },
  ): Promise<number> {
    this.settled.push({ project: projectId, ids: [...ids], lastColumnId, orderedAt });
    for (const item of this.items) {
      if (item.project === projectId && ids.includes(item.id)) {
        item.done = item.columnId === lastColumnId;
      }
    }
    return Promise.resolve(ids.length);
  }

  lastColumnChanged(projectId: string, change: LastColumnChange): Promise<void> {
    this.lastChanges.push({ project: projectId, change });
    return Promise.resolve();
  }
}

interface Device {
  projects: Projects;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  workItems: FakeWorkItems;
}

async function deviceOf(vault: UnlockedVault, clock: FakeClock, agent = false): Promise<Device> {
  const storage = new MemorySecureStorage();
  if (agent) {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, await randomKey()]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name: 'Device',
    platform: 'Linux',
    client: 'App',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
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
  const workItems = new FakeWorkItems();
  return {
    projects: new Projects({ items: () => Promise.resolve(items), sync: engine, keys, clock, workItems }),
    engine,
    items,
    workItems,
  };
}

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-07T10:00:00.000Z'));
  const laptop = await deviceOf(vault, clock);
  return { vault, clock, laptop };
}

/** The names of the board's columns, first to last. */
async function columnsOn(device: Device, key: string): Promise<string[]> {
  return ((await device.projects.board(key))?.columns ?? []).map((column) => column.name);
}

/** The identifier of the board's column named `name`. */
async function columnId(device: Device, key: string, name: string): Promise<string> {
  const column = (await device.projects.board(key))?.columns.find((each) => each.name === name);
  if (column === undefined) {
    throw new Error('No such column.');
  }
  return column.id;
}

/** The bodies of the device's column records, to see that nothing was saved. */
async function columnBodies(device: Device): Promise<string[]> {
  return (await device.items.ofKind(BOARD_COLUMN_KIND)).map((item) => new TextDecoder().decode(item.body));
}

/** Both devices synced, the first one's changes up first, then the first one again for the second's. */
async function syncBoth(first: Device, second: Device): Promise<void> {
  await first.engine.sync();
  await second.engine.sync();
  await first.engine.sync();
}

describe('Projects.addColumn (UC-30 step 1, FR-PJ-05, AF-01, AF-03)', () => {
  it('given a normal project, when a column is added, then it goes before the last column, which keeps what is done', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    const added = await laptop.projects.addColumn('home', '  Review ');

    // Assert
    expect(added).toMatchObject({ name: 'Review', workItems: 0 });
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Doing', 'Review', 'Done']);
    expect(laptop.workItems.lastChanges).toEqual([]);
  });

  it.each([
    ['an empty name', '  ', ColumnNameRequiredError],
    ['the name of a column of the board, in other letter case', 'DOING', ColumnNameTakenError],
  ])(
    'given %s, when a column is added, then it is refused saying why and nothing is saved',
    async (_case, name, error) => {
      // Arrange
      const { laptop } = await setUp();
      await laptop.projects.create({ kind: 'Normal', name: 'Home' });
      const before = await columnBodies(laptop);

      // Act
      const adding = laptop.projects.addColumn('home', name);

      // Assert
      await expect(adding).rejects.toThrow(error);
      expect(await columnBodies(laptop)).toEqual(before);
    },
  );

  it("given another project's column with the name, when a column is added, then it is: names are unique in a board only", async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.projects.addColumn('work', 'Review');

    // Act
    await laptop.projects.addColumn('home', 'Review');

    // Assert
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Doing', 'Review', 'Done']);
  });

  it('given a board of 8 columns, when another is added, then it is refused (AF-01)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      await laptop.projects.addColumn('home', name);
    }

    // Act
    const adding = laptop.projects.addColumn('home', 'Six');

    // Assert
    await expect(adding).rejects.toThrow(ColumnLimitReachedError);
    await expect(adding).rejects.toThrow('A board has at most 8 columns: remove one before adding another.');
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Doing', 'One', 'Two', 'Three', 'Four', 'Five', 'Done']);
  });

  it('given no project with the key, when a column is added, then it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();

    // Act
    const adding = laptop.projects.addColumn('nothing', 'Review');

    // Assert
    await expect(adding).rejects.toThrow(ProjectNotFoundError);
  });
});

describe('Projects.renameColumn (UC-30 step 1, FR-PJ-06, AF-03)', () => {
  it('given a column, when it is renamed, then the board shows the new name, trimmed, in its place', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act
    const renamed = await laptop.projects.renameColumn('home', doing, ' In progress ');

    // Assert
    expect(renamed).toMatchObject({ id: doing, name: 'In progress' });
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'In progress', 'Done']);
  });

  it('given a column, when it is renamed to its own name in other letter case, then it is: its own name is free to it', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act
    await laptop.projects.renameColumn('home', doing, 'DOING');

    // Assert
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'DOING', 'Done']);
  });

  it('given a column, when it is renamed to its name as it is, then nothing is saved', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');
    const before = await columnBodies(laptop);

    // Act
    await laptop.projects.renameColumn('home', doing, ' Doing ');

    // Assert
    expect(await columnBodies(laptop)).toEqual(before);
  });

  it.each([
    ['an empty name', '', ColumnNameRequiredError],
    ["another column's name, in other letter case", 'done', ColumnNameTakenError],
  ])('given %s, when a column is renamed, then it is refused saying why (AF-03)', async (_case, name, error) => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act
    const renaming = laptop.projects.renameColumn('home', doing, name);

    // Assert
    await expect(renaming).rejects.toThrow(error);
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given a column the board does not have, when renamed, then it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    const renaming = laptop.projects.renameColumn('home', 'no-such-column', 'Review');

    // Assert
    await expect(renaming).rejects.toThrow(ColumnNotFoundError);
  });

  it('given a column changed by a sync meanwhile, when renamed, then the rename is made again over it', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');
    let refused = false;
    const racing = new Projects({
      items: () => Promise.resolve(laptop.items),
      sync: {
        save: (change) => {
          if (!refused) {
            refused = true;
            return Promise.reject(new ItemChangedError());
          }
          return laptop.engine.save(change);
        },
        setTrashed: (itemId, trashedAt) => laptop.engine.setTrashed(itemId, trashedAt),
        deletePermanently: (itemId) => laptop.engine.deletePermanently(itemId),
      },
      keys: { create: () => Promise.reject(new Error('Not used.')), requireFullDevice: () => Promise.resolve() },
      clock,
    });

    // Act
    await racing.renameColumn('home', doing, 'Busy');

    // Assert
    expect(refused).toBe(true);
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Busy', 'Done']);
  });
});

describe('Projects.moveColumn (UC-30 step 1, FR-PJ-07, AF-04)', () => {
  it('given a board, when its first column is moved between the others, then only that column is saved, at its new place', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const todo = await columnId(laptop, 'home', 'To do');
    const before = await columnBodies(laptop);

    // Act
    const moved = await laptop.projects.moveColumn('home', todo, 1);

    // Assert
    expect(moved).toMatchObject({ id: todo, name: 'To do' });
    expect(await columnsOn(laptop, 'home')).toEqual(['Doing', 'To do', 'Done']);
    const after = await columnBodies(laptop);
    expect(after.filter((body) => !before.includes(body))).toHaveLength(1);
    expect(laptop.workItems.lastChanges).toEqual([]);
  });

  it('given a move that changes which column is last, when made, then the work items are told the last column before and after (AF-04)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const project = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const doing = await columnId(laptop, 'app', 'Doing');
    const closed = await columnId(laptop, 'app', 'Closed');

    // Act
    await laptop.projects.moveColumn('app', doing, 2);

    // Assert
    expect(await columnsOn(laptop, 'app')).toEqual(['To do', 'Closed', 'Doing']);
    expect(laptop.workItems.lastChanges).toEqual([{ project: project.id, change: { from: closed, to: doing } }]);
  });

  it('given a column moved to its own place, when moved, then nothing is saved', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');
    const before = await columnBodies(laptop);

    // Act
    await laptop.projects.moveColumn('home', doing, 1);

    // Assert
    expect(await columnBodies(laptop)).toEqual(before);
  });

  it.each([-1, 3, 1.5])(
    'given the place %d, which the board does not have, when moved, then it is refused',
    async (index) => {
      // Arrange
      const { laptop } = await setUp();
      await laptop.projects.create({ kind: 'Normal', name: 'Home' });
      const doing = await columnId(laptop, 'home', 'Doing');

      // Act
      const moving = laptop.projects.moveColumn('home', doing, index);

      // Assert
      await expect(moving).rejects.toThrow(ColumnPositionInvalidError);
      await expect(moving).rejects.toThrow("A column's position on this board is from 1 to 3.");
    },
  );

  it('given two devices offline each moving a column, when both sync, then both moves stay and they show one order', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await syncBoth(laptop, phone);
    clock.advance(1_000);
    await laptop.projects.moveColumn('home', await columnId(laptop, 'home', 'To do'), 1);
    clock.advance(1_000);
    await phone.projects.moveColumn('home', await columnId(phone, 'home', 'Done'), 0);

    // Act
    await syncBoth(laptop, phone);

    // Assert: To do after Doing (the laptop's move), Done first (the phone's).
    for (const device of [laptop, phone]) {
      expect(await columnsOn(device, 'home')).toEqual(['Done', 'Doing', 'To do']);
    }
  });

  it('given neighbours left no room by many moves, when a column is moved between them, then the board is numbered again and synced', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const todo = await columnId(laptop, 'home', 'To do');
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act: To do and Doing swap places over and over, each move halving the room before Done.
    for (let n = 0; n < 40; n++) {
      await laptop.projects.moveColumn('home', n % 2 === 0 ? todo : doing, 1);
    }
    await syncBoth(laptop, phone);

    // Assert
    for (const device of [laptop, phone]) {
      expect(await columnsOn(device, 'home')).toEqual(['To do', 'Doing', 'Done']);
    }
  });
});

describe('Projects.removeColumn (UC-30 step 3, FR-PJ-08, AF-02)', () => {
  it('given an empty column, when it is removed, then it leaves the board and its record names the column to its left', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.addColumn('home', 'Review');
    const review = await columnId(laptop, 'home', 'Review');
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act
    const removed = await laptop.projects.removeColumn('home', review);

    // Assert
    expect(removed).toMatchObject({ column: { id: review, name: 'Review' }, movedTo: { id: doing }, workItems: 0 });
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Doing', 'Done']);
    const record = readBoardColumnRecord((await laptop.items.get(review))?.body ?? new Uint8Array());
    expect(record).toMatchObject({ name: 'Review', removedInto: doing });
    expect(laptop.workItems.moves).toEqual([]);
  });

  it('given the first column, when it is removed, then its work items go to the column to its right', async () => {
    // Arrange
    const { laptop } = await setUp();
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.addColumn('home', 'Review');
    const todo = await columnId(laptop, 'home', 'To do');
    const doing = await columnId(laptop, 'home', 'Doing');
    const done = await columnId(laptop, 'home', 'Done');
    laptop.workItems.put(project.id, 'task-1', todo);
    laptop.workItems.put(project.id, 'task-2', todo);
    laptop.workItems.put(project.id, 'task-3', doing);

    // Act
    const removed = await laptop.projects.removeColumn('home', todo);

    // Assert
    expect(removed).toMatchObject({ movedTo: { id: doing, name: 'Doing' }, workItems: 2 });
    expect(laptop.workItems.moves).toEqual([
      { project: project.id, ids: ['task-1', 'task-2'], columnId: doing, lastColumnId: done },
    ]);
    expect(
      (await laptop.projects.board('home'))?.columns.map(({ name, workItems }) => `${name}:${String(workItems)}`),
    ).toEqual(['Doing:3', 'Review:0', 'Done:0']);
  });

  it('given a column holding work items and a column chosen for them, when it is removed, then they move there first', async () => {
    // Arrange
    const { laptop } = await setUp();
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.addColumn('home', 'Review');
    const review = await columnId(laptop, 'home', 'Review');
    const todo = await columnId(laptop, 'home', 'To do');
    laptop.workItems.put(project.id, 'task-1', review);

    // Act
    await laptop.projects.removeColumn('home', review, { moveTo: todo });

    // Assert
    expect(laptop.workItems.moves.map(({ ids, columnId: to }) => ({ ids, to }))).toEqual([
      { ids: ['task-1'], to: todo },
    ]);
    expect(laptop.workItems.lastChanges).toEqual([]);
  });

  it('given the last column removed, when its work items move to the one to its left, then the work items are told it is the last column now (AF-04)', async () => {
    // Arrange
    const { laptop } = await setUp();
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.addColumn('home', 'Review');
    const review = await columnId(laptop, 'home', 'Review');
    const done = await columnId(laptop, 'home', 'Done');
    laptop.workItems.put(project.id, 'task-1', done);

    // Act
    await laptop.projects.removeColumn('home', done);

    // Assert
    expect(laptop.workItems.moves).toEqual([
      { project: project.id, ids: ['task-1'], columnId: review, lastColumnId: review },
    ]);
    expect(laptop.workItems.lastChanges).toEqual([{ project: project.id, change: { from: done, to: review } }]);
  });

  it('given a board of 2 columns, when one is removed, then it is refused (AF-02)', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.removeColumn('home', await columnId(laptop, 'home', 'Doing'));

    // Act
    const removing = laptop.projects.removeColumn('home', await columnId(laptop, 'home', 'To do'));

    // Assert
    await expect(removing).rejects.toThrow(ColumnMinimumReachedError);
    await expect(removing).rejects.toThrow('A board keeps at least 2 columns: add one before removing another.');
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Done']);
  });

  it.each([
    ['the column itself', 'self', ColumnMoveToItselfError],
    ['a column the board does not have', 'no-such-column', ColumnNotFoundError],
  ])('given %s for its work items, when a column is removed, then it is refused', async (_case, target, error) => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const doing = await columnId(laptop, 'home', 'Doing');

    // Act
    const removing = laptop.projects.removeColumn('home', doing, { moveTo: target === 'self' ? doing : target });

    // Assert
    await expect(removing).rejects.toThrow(error);
    expect(await columnsOn(laptop, 'home')).toEqual(['To do', 'Doing', 'Done']);
  });

  it('given a column the board does not have, when removed, then it is not found', async () => {
    // Arrange
    const { laptop } = await setUp();
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    const removing = laptop.projects.removeColumn('home', 'no-such-column');

    // Assert
    await expect(removing).rejects.toThrow(ColumnNotFoundError);
  });
});

describe('a board managed on one device and seen on another (UC-30 main flow)', () => {
  it('given columns added, renamed, reordered and removed on the laptop, when the phone syncs, then it shows the same board', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.projects.addColumn('app', 'Review');
    await laptop.projects.addColumn('app', 'Testing');
    await laptop.projects.renameColumn('app', await columnId(laptop, 'app', 'Doing'), 'In progress');
    await laptop.projects.moveColumn('app', await columnId(laptop, 'app', 'Testing'), 1);
    await laptop.projects.removeColumn('app', await columnId(laptop, 'app', 'Review'));

    // Act
    const report = await syncBoth(laptop, phone).then(() => phone.engine.sync());

    // Assert
    expect(report.rejected).toBe(0);
    expect(await columnsOn(phone, 'app')).toEqual(['To do', 'Testing', 'In progress', 'Closed']);
    expect(await columnsOn(laptop, 'app')).toEqual(['To do', 'Testing', 'In progress', 'Closed']);
  });

  it('given a work item another device moved offline into a column removed here, when both sync, then it shows in the column the removal chose, and is moved there once settled', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await syncBoth(laptop, phone);
    const todo = await columnId(laptop, 'home', 'To do');
    const doing = await columnId(laptop, 'home', 'Doing');
    const done = await columnId(laptop, 'home', 'Done');
    await laptop.projects.removeColumn('home', doing, { moveTo: done });
    // The phone, offline, moved a task into Doing: its record names the column the laptop removed.
    phone.workItems.put(project.id, 'task-1', doing);
    phone.workItems.put(project.id, 'task-2', todo);

    // Act
    await syncBoth(laptop, phone);
    await phone.engine.sync();
    const shown = (await phone.projects.board('home'))?.columns.map(
      ({ name, workItems }) => `${name}:${String(workItems)}`,
    );
    const changed = await phone.projects.settle();

    // Assert
    expect(shown).toEqual(['To do:1', 'Done:1']);
    expect(changed).toBe(1);
    expect(phone.workItems.moves).toEqual([
      { project: project.id, ids: ['task-1'], columnId: done, lastColumnId: done },
    ]);
    expect(await phone.projects.settle()).toBe(0);
  });

  it('given a work item moved offline into a column removed into one removed too, when settled, then it goes to the first column', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.projects.addColumn('home', 'Review');
    await syncBoth(laptop, phone);
    const todo = await columnId(laptop, 'home', 'To do');
    const doing = await columnId(laptop, 'home', 'Doing');
    const review = await columnId(laptop, 'home', 'Review');
    const done = await columnId(laptop, 'home', 'Done');
    await laptop.projects.removeColumn('home', doing, { moveTo: review });
    // Review's own work items went to Done; one sent to Review by a removal made offline goes to the first column.
    await laptop.projects.removeColumn('home', review, { moveTo: done });
    phone.workItems.put(project.id, 'task-1', doing);

    // Act
    await syncBoth(laptop, phone);
    await phone.engine.sync();
    await phone.projects.settle();

    // Assert
    expect(phone.workItems.moves.map(({ ids, columnId: to }) => ({ ids, to }))).toEqual([
      { ids: ['task-1'], to: todo },
    ]);
  });
});

describe("a work item's done state settled back to its column (UC-34's postcondition)", () => {
  it('given work items done out of the last column or open in it, when settled, then the work items are told, with when the board was last reordered', async () => {
    // Arrange
    const { clock, laptop } = await setUp();
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    const todo = await columnId(laptop, 'home', 'To do');
    const doing = await columnId(laptop, 'home', 'Doing');
    clock.advance(60_000);
    await laptop.projects.moveColumn('home', doing, 2);
    const reordered = clock.now().getTime();
    const done = await columnId(laptop, 'home', 'Done');
    laptop.workItems.put(project.id, 'open-in-last', doing);
    laptop.workItems.put(project.id, 'done-elsewhere', done, true);
    laptop.workItems.put(project.id, 'done-in-last', doing, true);
    laptop.workItems.put(project.id, 'open-elsewhere', todo);
    clock.advance(60_000);

    // Act
    const changed = await laptop.projects.settle();

    // Assert
    expect(changed).toBe(2);
    expect(laptop.workItems.settled).toEqual([
      { project: project.id, ids: ['open-in-last', 'done-elsewhere'], lastColumnId: doing, orderedAt: reordered },
    ]);
    expect(await laptop.projects.settle()).toBe(0);
  });

  it('given a done work item out of the last column on an agent device, when settled, then nothing is told: full devices settle it', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const agent = await deviceOf(vault, clock, true);
    const project = await agent.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Home', key: 'home', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, name] of ['To do', 'Done'].entries()) {
      await agent.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
      });
    }
    agent.workItems.put(project.itemId, 'done-elsewhere', await columnId(agent, 'home', 'To do'), true);

    // Act
    const changed = await agent.projects.settle();

    // Assert
    expect(changed).toBe(0);
    expect(agent.workItems.settled).toEqual([]);
  });
});

describe('boards two devices changed offline (the owner decisions)', () => {
  it('given two devices offline adding columns past 8, when both sync, then the board keeps them all and adding waits until it has fewer than 8 (decision 1)', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await syncBoth(laptop, phone);
    for (const name of ['One', 'Two', 'Three']) {
      await laptop.projects.addColumn('home', name);
    }
    for (const name of ['Four', 'Five', 'Six']) {
      await phone.projects.addColumn('home', name);
    }

    // Act
    await syncBoth(laptop, phone);
    const adding = phone.projects.addColumn('home', 'Seven');

    // Assert
    expect(await columnsOn(laptop, 'home')).toHaveLength(9);
    expect(await columnsOn(phone, 'home')).toEqual(await columnsOn(laptop, 'home'));
    await expect(adding).rejects.toThrow(ColumnLimitReachedError);
    await phone.projects.removeColumn('home', await columnId(phone, 'home', 'One'));
    await expect(phone.projects.addColumn('home', 'Seven')).rejects.toThrow(ColumnLimitReachedError);
    await phone.projects.removeColumn('home', await columnId(phone, 'home', 'Two'));
    await expect(phone.projects.addColumn('home', 'Seven')).resolves.toMatchObject({ name: 'Seven' });
  });

  it('given two devices offline each removing a column of a board of 3, when both sync and settle, then the column removed last comes back, empty, on both (decision 2)', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    const project = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await syncBoth(laptop, phone);
    const todo = await columnId(laptop, 'home', 'To do');
    const doing = await columnId(laptop, 'home', 'Doing');
    laptop.workItems.put(project.id, 'task-1', todo);
    phone.workItems.put(project.id, 'task-2', doing);
    clock.advance(1_000);
    await laptop.projects.removeColumn('home', todo);
    clock.advance(1_000);
    const done = await columnId(phone, 'home', 'Done');
    await phone.projects.removeColumn('home', doing, { moveTo: done });

    // Act
    await syncBoth(laptop, phone);
    const shown = await columnsOn(laptop, 'home');
    expect(await laptop.projects.settle()).toBe(1);
    await syncBoth(laptop, phone);
    expect(await phone.projects.settle()).toBe(0);

    // Assert: Doing, removed last, is back without its own work item, which stays in Done, where its removal moved it.
    expect(shown).toEqual(['Doing', 'Done']);
    for (const device of [laptop, phone]) {
      expect(await columnsOn(device, 'home')).toEqual(['Doing', 'Done']);
    }
    expect(laptop.workItems.items.map(({ columnId: at }) => at)).toEqual([doing]);
    expect(phone.workItems.items.map(({ columnId: at }) => at)).toEqual([done]);
    expect(readBoardColumnRecord((await phone.items.get(doing))?.body ?? new Uint8Array())?.removedInto).toBeNull();
  });

  it('given two devices offline each adding a column of one name, when both sync and settle, then the column made first keeps it and the newer is numbered on both (decision 3)', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await syncBoth(laptop, phone);
    await laptop.projects.addColumn('home', 'Review');
    clock.advance(1_000);
    await phone.projects.addColumn('home', 'review');

    // Act
    await syncBoth(laptop, phone);
    const shown = await columnsOn(laptop, 'home');
    expect(await phone.projects.settle()).toBe(1);
    await syncBoth(phone, laptop);
    expect(await laptop.projects.settle()).toBe(0);

    // Assert
    expect(shown.filter((name) => name.toLowerCase().startsWith('review')).sort()).toEqual(['Review', 'review 2']);
    for (const device of [laptop, phone]) {
      expect(
        (await columnsOn(device, 'home')).filter((name) => name.toLowerCase().startsWith('review')).sort(),
      ).toEqual(['Review', 'review 2']);
    }
  });

  it('given a column renamed offline to the name of one renamed on another device, when both sync and settle, then the column made first keeps it (decision 3)', async () => {
    // Arrange
    const { vault, clock, laptop } = await setUp();
    const phone = await deviceOf(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    clock.advance(1_000);
    await laptop.projects.addColumn('home', 'Review');
    await syncBoth(laptop, phone);
    clock.advance(1_000);
    await laptop.projects.renameColumn('home', await columnId(laptop, 'home', 'Review'), 'Waiting');
    clock.advance(1_000);
    await phone.projects.renameColumn('home', await columnId(phone, 'home', 'Doing'), 'Waiting');

    // Act
    await syncBoth(laptop, phone);
    await laptop.projects.settle();
    await syncBoth(laptop, phone);

    // Assert: Doing was made with the project, before Review.
    for (const device of [laptop, phone]) {
      expect(await columnsOn(device, 'home')).toEqual(['To do', 'Waiting', 'Waiting 2', 'Done']);
    }
  });
});

describe('board columns on an agent device (the System Requirements Document §7)', () => {
  async function agentWithProject(vault: UnlockedVault, clock: FakeClock): Promise<Device> {
    const agent = await deviceOf(vault, clock, true);
    const project = await agent.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Home', key: 'home', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, name] of ['To do', 'Done', 'done'].entries()) {
      await agent.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1 + position),
      });
    }
    return agent;
  }

  it.each([
    ['adds', (projects: Projects) => projects.addColumn('home', 'Review')],
    ['renames', (projects: Projects, id: string) => projects.renameColumn('home', id, 'Review')],
    ['moves', (projects: Projects, id: string) => projects.moveColumn('home', id, 1)],
    ['removes', (projects: Projects, id: string) => projects.removeColumn('home', id)],
  ])(
    'given an agent device, when it %s a column, then it is refused: only a full device changes a board',
    async (_case, act) => {
      // Arrange
      const { vault, clock } = await setUp();
      const agent = await agentWithProject(vault, clock);
      const before = await columnBodies(agent);

      // Act
      const changing = act(agent.projects, await columnId(agent, 'home', 'To do'));

      // Assert
      await expect(changing).rejects.toThrow(AgentDeviceRefusedError);
      await expect(changing).rejects.toThrow("An agent device cannot change a board's columns. Use a full device.");
      expect(await columnBodies(agent)).toEqual(before);
    },
  );

  it('given two columns of one name on an agent device, when settled, then nothing is saved, and the board shows them numbered meanwhile', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const agent = await agentWithProject(vault, clock);
    const before = await columnBodies(agent);

    // Act
    const changed = await agent.projects.settle();

    // Assert
    expect(changed).toBe(0);
    expect(await columnBodies(agent)).toEqual(before);
    expect(await columnsOn(agent, 'home')).toEqual(['To do', 'Done', 'done 2']);
  });
});
