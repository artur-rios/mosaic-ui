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
import {
  ProjectKeyInvalidError,
  ProjectKeyRequiredError,
  ProjectKeyTakenError,
  ProjectKeyTooLongError,
  ProjectNameRequiredError,
  ProjectNameTakenError,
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
      },
      keys: { create: () => Promise.reject(new Error('Not used.')) },
      clock,
    });

    // Act
    const changed = await racing.settle();

    // Assert
    expect(changed).toBe(1);
    expect(await phone.projects.settle()).toBe(1);
  });
});
