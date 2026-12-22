import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PERSONAL_KEY_ID, PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { ItemChangedError, SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { randomKey } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import {
  INBOX_KEY,
  INBOX_NAME,
  ProjectKeyInvalidError,
  ProjectKeyRequiredError,
  ProjectKeyReservedError,
  ProjectKeyTakenError,
  ProjectKeyTooLongError,
  ProjectNameRequiredError,
  ProjectNameReservedError,
  ProjectNameTakenError,
  ProjectNotFoundError,
} from './project-names';
import {
  BOARD_COLUMN_KIND,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  readIssueCounterRecord,
  VIEW_KIND,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Device {
  inbox: VaultInbox;
  projects: Projects;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  storage: MemorySecureStorage;
}

async function fullDevice(vault: UnlockedVault, clock: FakeClock, agent = false): Promise<Device> {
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
  return {
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
    projects: new Projects({ items: () => Promise.resolve(items), sync: engine, keys, clock }),
    engine,
    items,
    storage,
  };
}

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-07T10:00:00.000Z'));
  return { vault, clock };
}

describe('Projects.create (UC-28)', () => {
  it('given a name, when a normal project is created, then it is listed with its kind, suggested key and no open work items', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);

    // Act
    const created = await laptop.projects.create({ kind: 'Normal', name: '  Home renovation ' });

    // Assert
    expect(created).toMatchObject({ kind: 'Normal', name: 'Home renovation', key: 'home-renovation', inbox: false });
    expect(await laptop.projects.list()).toEqual([
      expect.objectContaining({
        id: created.id,
        kind: 'Normal',
        name: 'Home renovation',
        key: 'home-renovation',
        openWorkItems: 0,
      }),
    ]);
  });

  it('given a normal project created, when its board is read, then it has To do, Doing and Done and a Board view (FR-PJ-04, FR-VW-02)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    const board = await laptop.projects.board('home');

    // Assert
    expect(board?.project.id).toBe(created.id);
    expect(board?.columns.map((column) => column.name)).toEqual(['To do', 'Doing', 'Done']);
    expect(board?.view).toMatchObject({ name: 'Board', type: 'Board' });
    expect(await laptop.items.ofKind(ISSUE_COUNTER_KIND)).toEqual([]);
  });

  it('given an issue project created, when its board is read, then it has To do, Doing and Closed and its issue counter starts at 1', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);

    // Act
    const created = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Assert
    const board = await laptop.projects.board('app');
    expect(board?.project).toMatchObject({ kind: 'Issue', key: 'app' });
    expect(board?.columns.map((column) => column.name)).toEqual(['To do', 'Doing', 'Closed']);
    const counters = await laptop.items.ofKind(ISSUE_COUNTER_KIND);
    expect(counters).toHaveLength(1);
    expect(readIssueCounterRecord(counters[0]?.body ?? new Uint8Array())).toEqual({
      project: created.id,
      nextNumber: 1,
    });
  });

  it("given a project created, when its records are saved, then each is encrypted with the project's own new content key (FR-VK-15)", async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);

    // Act
    const created = await laptop.projects.create({ kind: 'Issue', name: 'App' });

    // Assert
    const held = await new VaultKeyStore(laptop.storage).load();
    const keyId = held?.projectKeys.get(created.id);
    expect(keyId).toBeDefined();
    expect([PERSONAL_KEY_ID, PROJECT_A_KEY_ID]).not.toContain(keyId);
    const records = [
      ...(await laptop.items.ofKind(PROJECT_KIND)),
      ...(await laptop.items.ofKind(BOARD_COLUMN_KIND)),
      ...(await laptop.items.ofKind(VIEW_KIND)),
      ...(await laptop.items.ofKind(ISSUE_COUNTER_KIND)),
    ];
    expect(records).toHaveLength(6);
    expect(new Set(records.map((record) => record.contentKeyId))).toEqual(new Set([keyId]));
    expect(created.contentKeyId).toBe(keyId);
  });

  it.each<[string, { name: string; key?: string }, new () => Error]>([
    ['an empty name (AF-01)', { name: '   ' }, ProjectNameRequiredError],
    ['an empty key (AF-03)', { name: 'Home', key: '' }, ProjectKeyRequiredError],
    ['a key longer than 20 characters (AF-03)', { name: 'Home', key: 'a'.repeat(21) }, ProjectKeyTooLongError],
    ['a key with capitals (AF-03)', { name: 'Home', key: 'Home' }, ProjectKeyInvalidError],
    ['a name that suggests no key and no key (AF-03)', { name: '日本語' }, ProjectKeyRequiredError],
  ])('given %s, when created, then it is refused saying why and nothing is saved', async (_case, input, error) => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);

    // Act
    const act = laptop.projects.create({ kind: 'Normal', ...input });

    // Assert
    await expect(act).rejects.toThrow(error);
    expect(await laptop.items.all()).toEqual([]);
    expect((await new VaultKeyStore(laptop.storage).load())?.projectKeys.size).toBe(2);
  });

  it('given a project named Work, when another is named WORK, then it is refused as taken (AF-02)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });

    // Act
    const act = laptop.projects.create({ kind: 'Issue', name: 'WORK', key: 'other' });

    // Assert
    await expect(act).rejects.toThrow(ProjectNameTakenError);
    expect(await laptop.projects.list()).toHaveLength(1);
  });

  it('given a project with the key work, when another is given it, then it is refused as taken (AF-03)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });

    // Act
    const act = laptop.projects.create({ kind: 'Normal', name: 'Office', key: 'work' });

    // Assert
    await expect(act).rejects.toThrow(ProjectKeyTakenError);
  });

  it('given a key taken, when one is suggested for a name, then the next numbered key is', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work stuff', key: 'work' });

    // Act
    const suggested = await laptop.projects.suggestKey('Work');

    // Assert
    expect(suggested).toBe('work-2');
  });

  it('given a project in the Trash, when another takes its name and key, then it is created: the Trash is outside the vault', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const old = await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.engine.setTrashed(old.id, clock.now());

    // Act
    const created = await laptop.projects.create({ kind: 'Normal', name: 'work' });

    // Assert
    expect(created.key).toBe('work');
    expect((await laptop.projects.list()).map((project) => project.id)).toEqual([created.id]);
  });

  it('given projects created at once with one name, when both are created, then only the first is', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);

    // Act
    const results = await Promise.allSettled([
      laptop.projects.create({ kind: 'Normal', name: 'Work' }),
      laptop.projects.create({ kind: 'Normal', name: 'work', key: 'job' }),
    ]);

    // Assert
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
    expect(await laptop.projects.list()).toHaveLength(1);
  });

  it('given an agent device, when it creates a project, then it is refused and nothing is saved (AF-04)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const agent = await fullDevice(vault, clock, true);

    // Act
    const act = agent.projects.create({ kind: 'Normal', name: 'Work' });

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    expect(await agent.items.all()).toEqual([]);
  });
});

describe('Projects.list (UC-28 step 1, FR-PJ-09)', () => {
  it('given projects, when listed, then the Inbox comes first and the others by name ignoring case', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'beta' });
    await laptop.projects.create({ kind: 'Issue', name: 'Alpha' });
    await laptop.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Inbox', key: 'inbox', contentKeyId: PROJECT_A_KEY_ID, inbox: true, createdAt: 1 },
        1,
      ),
    });

    // Act
    const listed = await laptop.projects.list();

    // Assert
    expect(listed.map((project) => project.name)).toEqual(['Inbox', 'Alpha', 'beta']);
  });

  it('given a project record of a newer format, when listed, then it is left out', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: new TextEncoder().encode('{"format":2,"fields":{}}'),
    });

    // Act
    const listed = await laptop.projects.list();

    // Assert
    expect(listed).toEqual([]);
  });
});

describe('Projects across devices (UC-28 postcondition: the project syncs)', () => {
  it('given a project created on the laptop, when both devices sync, then the phone lists it and shows its board', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    await laptop.engine.sync();
    const report = await phone.engine.sync();

    // Assert
    expect(report).toMatchObject({ pulled: 6, rejected: 0, state: { status: 'synced' } });
    expect(await phone.projects.list()).toEqual([
      expect.objectContaining({ id: created.id, kind: 'Issue', name: 'Mosaic app', key: 'app' }),
    ]);
    expect((await phone.projects.board('app'))?.columns.map((column) => column.name)).toEqual([
      'To do',
      'Doing',
      'Closed',
    ]);
  });

  it('given two devices offline each creating a project named Work keyed work, when both sync and settle, then both hold Work and Work 2, work and work-2', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    const first = await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    clock.advance(1_000);
    const second = await phone.projects.create({ kind: 'Issue', name: 'work' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    const listedBeforeSettling = await phone.projects.list();
    expect(await phone.projects.settle()).toBe(1);
    await phone.engine.sync();
    await laptop.engine.sync();
    expect(await laptop.projects.settle()).toBe(0);

    // Assert
    for (const device of [laptop, phone]) {
      expect((await device.projects.list()).map(({ id, name, key }) => ({ id, name, key }))).toEqual([
        { id: first.id, name: 'Work', key: 'work' },
        { id: second.id, name: 'work 2', key: 'work-2' },
      ]);
    }
    expect(listedBeforeSettling.map((project) => project.key)).toEqual(['work', 'work-2']);
  });

  it('given a project whose numbered name another project has, when settled, then the next free number is taken', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.projects.create({ kind: 'Normal', name: 'Work 2', key: 'work-2' });
    clock.advance(1_000);
    await phone.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    await phone.projects.settle();

    // Assert
    expect((await phone.projects.list()).map(({ name, key }) => `${name}/${key}`)).toEqual([
      'Work/work',
      'Work 2/work-2',
      'Work 3/work-3',
    ]);
  });

  it('given a project changed meanwhile, when settled, then it is left for the next time and the others are settled', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    clock.advance(1_000);
    await phone.projects.create({ kind: 'Normal', name: 'Work' });
    await phone.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.engine.sync();
    await phone.engine.sync();
    let refused = false;
    const racing = new Projects({
      items: () => Promise.resolve(phone.items),
      sync: {
        save: (change) => {
          if (!refused) {
            refused = true;
            return Promise.reject(new ItemChangedError());
          }
          return phone.engine.save(change);
        },
        setTrashed: (itemId, trashedAt) => phone.engine.setTrashed(itemId, trashedAt),
        deletePermanently: (itemId) => phone.engine.deletePermanently(itemId),
      },
      keys: { create: () => Promise.reject(new Error('Not used.')), requireFullDevice: () => Promise.resolve() },
      clock,
    });

    // Act
    const changed = await racing.settle();

    // Assert
    expect(changed).toBe(1);
    expect(await phone.projects.settle()).toBe(1);
  });
});

/** What a device lists, by identifier: each project's name and key. */
async function namesOn(device: Device): Promise<{ id: string; name: string; key: string }[]> {
  return (await device.projects.list()).map(({ id, name, key }) => ({ id, name, key }));
}

/** The bodies of the device's project records, to see that nothing was saved. */
async function projectBodies(device: Device): Promise<string[]> {
  return (await device.items.ofKind(PROJECT_KIND)).map((item) => new TextDecoder().decode(item.body));
}

describe('Projects.rename (UC-29)', () => {
  it('given a project, when it is renamed with spaces around the new name, then it is listed under the trimmed name with its key and identifier (steps 1-2)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Normal', name: 'Home renovation' });
    clock.advance(1_000);

    // Act
    const renamed = await laptop.projects.rename('home-renovation', { name: '  Kitchen  ' });

    // Assert
    expect(renamed).toMatchObject({ id: created.id, kind: 'Normal', name: 'Kitchen', key: 'home-renovation' });
    expect(await namesOn(laptop)).toEqual([{ id: created.id, name: 'Kitchen', key: 'home-renovation' }]);
  });

  it('given a project, when its key is changed, then the new key finds it and its board, and the old key finds nothing (step 3, FR-PJ-11)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });

    // Act
    const renamed = await laptop.projects.rename('app', { key: 'mosaic' });

    // Assert
    expect(renamed).toMatchObject({ id: created.id, name: 'Mosaic app', key: 'mosaic' });
    expect((await laptop.projects.get('mosaic'))?.id).toBe(created.id);
    expect((await laptop.projects.board('mosaic'))?.columns.map((column) => column.name)).toEqual([
      'To do',
      'Doing',
      'Closed',
    ]);
    expect(await laptop.projects.get('app')).toBeNull();
    expect(await laptop.projects.board('app')).toBeNull();
  });

  it('given a project, when its name and key change at once, then both are saved in its one record, its columns and views naming it by identifier', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Normal', name: 'Work' });

    // Act
    await laptop.projects.rename(created.id, { name: 'Office', key: 'office' });

    // Assert
    expect(await namesOn(laptop)).toEqual([{ id: created.id, name: 'Office', key: 'office' }]);
    expect(await laptop.items.ofKind(PROJECT_KIND)).toHaveLength(1);
    expect((await laptop.projects.board('office'))?.columns).toHaveLength(3);
    // Nothing but the project's own record holds its key: every other record names the project by identifier.
    for (const kind of [BOARD_COLUMN_KIND, VIEW_KIND]) {
      for (const item of await laptop.items.ofKind(kind)) {
        const body = new TextDecoder().decode(item.body);
        expect(body).toContain(created.id);
        expect(body).not.toContain('"work"');
        expect(body).not.toContain('"office"');
      }
    }
  });

  it('given a project, when it is renamed to its own name in other letter case and given its own key, then it is saved: its own name and key are free to it', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Normal', name: 'Work' });

    // Act
    const renamed = await laptop.projects.rename('work', { name: 'WORK', key: 'work' });

    // Assert
    expect(renamed).toMatchObject({ id: created.id, name: 'WORK', key: 'work' });
  });

  it.each<[string, { name?: string; key?: string }, new () => Error]>([
    ['an empty name (AF-01)', { name: '   ' }, ProjectNameRequiredError],
    ["another project's name in other letter case (AF-01)", { name: 'OFFICE' }, ProjectNameTakenError],
    ['an empty key (AF-02)', { key: '' }, ProjectKeyRequiredError],
    ['a key longer than 20 characters (AF-02)', { key: 'a'.repeat(21) }, ProjectKeyTooLongError],
    ['a key with capitals or spaces (AF-02)', { key: 'My Work' }, ProjectKeyInvalidError],
    ["another project's key (AF-02)", { key: 'office' }, ProjectKeyTakenError],
  ])(
    'given %s, when a project is renamed, then it is refused saying why and nothing is saved',
    async (_case, changes, error) => {
      // Arrange
      const { vault, clock } = await setUp();
      const laptop = await fullDevice(vault, clock);
      await laptop.projects.create({ kind: 'Normal', name: 'Work' });
      await laptop.projects.create({ kind: 'Normal', name: 'Office' });
      const before = await projectBodies(laptop);

      // Act
      const act = laptop.projects.rename('work', changes);

      // Assert
      await expect(act).rejects.toThrow(error);
      expect(await projectBodies(laptop)).toEqual(before);
    },
  );

  it('given no project with the key, when it is renamed, then it is refused as not found, and so is a project in the Trash', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const trashed = await laptop.projects.create({ kind: 'Normal', name: 'Old' });
    await laptop.engine.setTrashed(trashed.id, clock.now());

    // Act
    const missing = laptop.projects.rename('nothing', { name: 'Something' });
    const inTrash = laptop.projects.rename('old', { name: 'Older' });

    // Assert
    await expect(missing).rejects.toThrow(ProjectNotFoundError);
    await expect(inTrash).rejects.toThrow(ProjectNotFoundError);
  });

  it('given a project, when it is renamed with nothing new, then nothing is saved', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    const before = await laptop.items.ofKind(PROJECT_KIND);

    // Act
    await laptop.projects.rename('work', { name: ' Work ', key: 'work' });

    // Assert
    expect(await laptop.items.ofKind(PROJECT_KIND)).toEqual(before);
  });

  it('given an agent device, when it renames a project, then it is refused and nothing is saved (System Requirements Document §7)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const agent = await fullDevice(vault, clock, true);
    await agent.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Work', key: 'work', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    const before = await projectBodies(agent);

    // Act
    const act = agent.projects.rename('work', { name: 'Office' });

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot rename projects. Use a full device.');
    expect(await projectBodies(agent)).toEqual(before);
  });

  it('given renames of two projects at once to one name, when both are saved, then only the first is', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.projects.create({ kind: 'Normal', name: 'Home' });

    // Act
    const results = await Promise.allSettled([
      laptop.projects.rename('work', { name: 'Shared' }),
      laptop.projects.rename('home', { name: 'shared' }),
    ]);

    // Assert
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
  });

  it('given a project changed meanwhile by a sync, when it is renamed, then the rename is made again over the project as it is now', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });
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
    const renamed = await racing.rename('work', { name: 'Office' });

    // Assert
    expect(refused).toBe(true);
    expect(renamed.name).toBe('Office');
    expect((await laptop.projects.get('work'))?.name).toBe('Office');
  });
});

describe('Projects.rename and the Inbox (UC-29, FR-PJ-02, FR-PJ-03, System Requirements Document §4.10)', () => {
  it('given the Inbox, when it is renamed and given another key, then it is listed first under them, still the Inbox', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.inbox.ensure();
    await laptop.projects.create({ kind: 'Normal', name: 'Alpha' });

    // Act
    const renamed = await laptop.projects.rename(INBOX_KEY, { name: 'Triage', key: 'triage' });

    // Assert
    expect(renamed).toMatchObject({ name: 'Triage', key: 'triage', inbox: true });
    expect((await laptop.projects.list()).map(({ name, key, inbox }) => ({ name, key, inbox }))).toEqual([
      { name: 'Triage', key: 'triage', inbox: true },
      { name: 'Alpha', key: 'alpha', inbox: false },
    ]);
  });

  it('given the Inbox renamed, when another project is created or renamed with the name Inbox or the key inbox, then it is refused: they are left to the Inbox', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.inbox.ensure();
    await laptop.projects.rename(INBOX_KEY, { name: 'Triage', key: 'triage' });
    await laptop.projects.create({ kind: 'Normal', name: 'Work' });

    // Act
    const results = await Promise.allSettled([
      laptop.projects.create({ kind: 'Normal', name: 'inbox', key: 'mail' }),
      laptop.projects.create({ kind: 'Normal', name: 'Mail', key: INBOX_KEY }),
      laptop.projects.rename('work', { name: 'INBOX' }),
      laptop.projects.rename('work', { key: INBOX_KEY }),
    ]);

    // Assert
    expect(
      results.map((result) => (result.status === 'rejected' ? (result.reason as Error).constructor : null)),
    ).toEqual([ProjectNameReservedError, ProjectKeyReservedError, ProjectNameReservedError, ProjectKeyReservedError]);
    expect((await laptop.projects.list()).map((project) => project.key)).toEqual(['triage', 'work']);
  });

  it('given a project named Inbox, keyed inbox, from before they were left to the Inbox, when only its name changes, then it keeps the key: it may keep what it had', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Inbox', key: 'inbox', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });

    // Act
    const renamed = await laptop.projects.rename(INBOX_KEY, { name: 'Mail' });
    const back = laptop.projects.rename(INBOX_KEY, { name: 'inbox' });

    // Assert
    expect(renamed).toMatchObject({ name: 'Mail', key: INBOX_KEY, inbox: false });
    await expect(back).rejects.toThrow(ProjectNameReservedError);
  });

  it('given the Inbox renamed, when it is renamed back to Inbox and inbox, then it takes them again', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    await laptop.inbox.ensure();
    await laptop.projects.rename(INBOX_KEY, { name: 'Triage', key: 'triage' });

    // Act
    const back = await laptop.projects.rename('triage', { name: INBOX_NAME, key: INBOX_KEY });

    // Assert
    expect(back).toMatchObject({ name: INBOX_NAME, key: INBOX_KEY, inbox: true });
  });

  it('given the Inbox renamed on the laptop, when a phone that made the Inbox offline, at the time 0 of its making, syncs first, then both devices end with the new name and key', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    await laptop.inbox.ensure();
    await phone.inbox.ensure();
    clock.advance(1_000);
    await laptop.projects.rename(INBOX_KEY, { name: 'Triage', key: 'triage' });

    // Act: the phone's Inbox, made at the time 0, goes up first; the laptop's rename is then the stale upload, merged.
    await phone.engine.sync();
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    for (const device of [laptop, phone]) {
      expect((await device.projects.list()).map(({ name, key, inbox }) => ({ name, key, inbox }))).toEqual([
        { name: 'Triage', key: 'triage', inbox: true },
      ]);
    }
  });
});

describe('Projects renamed across devices (UC-29, FR-SY-06, FR-PJ-13)', () => {
  it('given a project renamed and given another key on the laptop, when both devices sync, then the phone lists it under both and opens its board by the new key only', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.advance(1_000);
    await laptop.projects.rename('app', { name: 'Mosaic', key: 'mosaic' });

    // Act
    await laptop.engine.sync();
    const report = await phone.engine.sync();

    // Assert
    expect(report).toMatchObject({ pulled: 1, rejected: 0 });
    expect(await namesOn(phone)).toEqual([{ id: created.id, name: 'Mosaic', key: 'mosaic' }]);
    expect((await phone.projects.board('mosaic'))?.project.id).toBe(created.id);
    expect(await phone.projects.board('app')).toBeNull();
  });

  it('given two devices offline renaming one project differently, when both sync, then each field keeps its latest change on both devices', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    const created = await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.advance(1_000);
    await laptop.projects.rename('work', { name: 'Office', key: 'office' });
    clock.advance(1_000);
    await phone.projects.rename('work', { name: 'Studio' });

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert: the phone's later name, and the laptop's key, which the phone did not change.
    for (const device of [laptop, phone]) {
      expect(await namesOn(device)).toEqual([{ id: created.id, name: 'Studio', key: 'office' }]);
    }
  });

  it('given two projects renamed offline to one name and key on two devices, when both sync and settle, then the older project keeps them and the newer is numbered (FR-PJ-13)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    const older = await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    clock.advance(1_000);
    const newer = await laptop.projects.create({ kind: 'Normal', name: 'Home' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.advance(1_000);
    // The newer project is renamed first: the project created first keeps the name, whenever it was renamed.
    await phone.projects.rename('home', { name: 'Shared', key: 'shared' });
    clock.advance(1_000);
    await laptop.projects.rename('work', { name: 'shared', key: 'shared' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    expect(await phone.projects.settle()).toBe(1);
    await phone.engine.sync();
    await laptop.engine.sync();
    expect(await laptop.projects.settle()).toBe(0);

    // Assert
    for (const device of [laptop, phone]) {
      expect(await namesOn(device)).toEqual([
        { id: older.id, name: 'shared', key: 'shared' },
        { id: newer.id, name: 'Shared 2', key: 'shared-2' },
      ]);
    }
  });

  it('given a project renamed offline to the name and key of one created offline on another device, when both sync and settle, then the older project keeps them (FR-PJ-13)', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await fullDevice(vault, clock);
    const phone = await fullDevice(vault, clock);
    const older = await laptop.projects.create({ kind: 'Normal', name: 'Work' });
    await laptop.engine.sync();
    await phone.engine.sync();
    clock.advance(1_000);
    const created = await phone.projects.create({ kind: 'Normal', name: 'Garden' });
    clock.advance(1_000);
    await laptop.projects.rename('work', { name: 'Garden', key: 'garden' });

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();
    await laptop.projects.settle();
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    for (const device of [laptop, phone]) {
      expect(await namesOn(device)).toEqual([
        { id: older.id, name: 'Garden', key: 'garden' },
        { id: created.id, name: 'Garden 2', key: 'garden-2' },
      ]);
    }
  });
});

describe('Projects.settle on an agent device (System Requirements Document §7)', () => {
  it('given two projects with one name on an agent device, when settled, then nothing is saved: a full device settles them, and the agent lists them numbered meanwhile', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const agent = await fullDevice(vault, clock, true);
    for (const createdAt of [1, 2]) {
      await agent.engine.save({
        kind: PROJECT_KIND,
        name: PROJECT_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeProjectRecord(
          { kind: 'Normal', name: 'Work', key: 'work', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt },
          createdAt,
        ),
      });
    }
    const before = await projectBodies(agent);

    // Act
    const changed = await agent.projects.settle();

    // Assert
    expect(changed).toBe(0);
    expect(await projectBodies(agent)).toEqual(before);
    expect((await agent.projects.list()).map((project) => project.key)).toEqual(['work', 'work-2']);
  });
});
