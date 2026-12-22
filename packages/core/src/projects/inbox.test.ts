import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { sameBytes } from '../encoding';
import { RemoteContentKeyTakenError, RemoteUnavailableError } from '../remotes/errors';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { AgentKeyStore } from '../vault/agent-keys';
import { inboxIdentity } from '../vault/inbox-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { randomKey } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import { INBOX_KEY, INBOX_NAME, ProjectKeyTakenError, ProjectNameTakenError } from './project-names';
import { BOARD_COLUMN_KIND, PROJECT_KIND, VIEW_KIND, writeProjectRecord } from './project-records';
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

async function device(vault: UnlockedVault, clock: FakeClock, agent = false): Promise<Device> {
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

async function inboxBoard(of: Device) {
  const board = await of.projects.board(INBOX_KEY);
  return {
    project: board?.project,
    view: board?.view?.name,
    columns: board?.columns.map((column) => column.name),
  };
}

describe('VaultInbox.ensure (FR-PJ-03)', () => {
  it('given a new vault on a full device, when the Inbox is ensured, then the vault has the Inbox, a normal project with its three columns and its board view, under the identifiers derived from the vault key', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);

    // Act
    const made = await laptop.inbox.ensure();

    // Assert
    const identity = await inboxIdentity(vault.keys.vaultKey);
    expect(made).toBe(true);
    expect(await laptop.projects.list()).toEqual([
      {
        id: identity.projectId,
        kind: 'Normal',
        name: INBOX_NAME,
        key: INBOX_KEY,
        inbox: true,
        contentKeyId: identity.keyId,
        createdAt: 0,
        openWorkItems: 0,
      },
    ]);
    const board = await laptop.projects.board(INBOX_KEY);
    expect(board?.view).toMatchObject({ id: identity.viewId, name: 'Board', type: 'Board' });
    expect(board?.columns.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: identity.columnIds[0], name: 'To do' },
      { id: identity.columnIds[1], name: 'Doing' },
      { id: identity.columnIds[2], name: 'Done' },
    ]);
    for (const kind of [PROJECT_KIND, BOARD_COLUMN_KIND, VIEW_KIND]) {
      for (const item of await laptop.items.ofKind(kind)) {
        expect(item.contentKeyId).toBe(identity.keyId);
      }
    }
  });

  it('given the Inbox made, when it is ensured again, then nothing more is saved', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    const before = await laptop.items.all();

    // Act
    const made = await laptop.inbox.ensure();

    // Assert
    expect(made).toBe(false);
    expect(await laptop.items.all()).toEqual(before);
  });

  it('given the vault holds its Inbox under other identifiers, as after its vault key was replaced (FR-VK-20), when it is ensured, then it makes none', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const earlier = new VaultInbox({
      keys: {
        inbox: async () => ({
          ...(await inboxIdentity(await randomKey())),
          keyId: PROJECT_A_KEY_ID,
        }),
      },
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
    });
    await earlier.ensure();
    const before = await laptop.items.all();

    // Act
    const made = await laptop.inbox.ensure();

    // Assert
    expect(made).toBe(false);
    expect(await laptop.items.all()).toEqual(before);
    expect((await laptop.projects.list()).filter((project) => project.inbox)).toHaveLength(1);
  });

  it('given ensured twice at once, when both finish, then one Inbox is made', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);

    // Act
    const made = await Promise.all([laptop.inbox.ensure(), laptop.inbox.ensure()]);

    // Assert
    expect(made.sort()).toEqual([false, true]);
    expect((await laptop.projects.list()).map((project) => project.key)).toEqual([INBOX_KEY]);
    expect(await laptop.items.ofKind(BOARD_COLUMN_KIND)).toHaveLength(3);
  });

  it('given an agent device, when the Inbox is ensured, then it makes none', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const agent = await device(vault, clock, true);

    // Act
    const made = await agent.inbox.ensure();

    // Assert
    expect(made).toBe(false);
    expect(await agent.items.all()).toEqual([]);
  });

  it('given an existing vault whose Inbox another device made, when this device syncs and ensures it, then it makes nothing and lists the one Inbox', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();
    await laptop.engine.sync();
    const phone = await device(vault, clock);
    await phone.engine.sync();

    // Act
    const made = await phone.inbox.ensure();

    // Assert
    expect(made).toBe(false);
    expect(await phone.items.countPending()).toBe(0);
    expect(await inboxBoard(phone)).toEqual(await inboxBoard(laptop));
  });

  it('given two devices of an existing vault without an Inbox, when both make it offline at once and then sync, then both end with the one Inbox, one key, and nothing waiting', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    const phone = await device(vault, clock);
    const identity = await inboxIdentity(vault.keys.vaultKey);
    const keysBefore = (await vault.remote.listContentKeys()).length;
    // As the server does: another wrapping under a key's identifier is refused as taken (409).
    const put = vault.remote.putContentKey.bind(vault.remote);
    const taken: string[] = [];
    vi.spyOn(vault.remote, 'putContentKey').mockImplementation(async (key) => {
      const held = (await vault.remote.listContentKeys()).find((each) => each.keyId === key.keyId);
      if (held !== undefined && !sameBytes(held.wrappedKey, key.wrappedKey)) {
        taken.push(key.keyId);
        throw new RemoteContentKeyTakenError();
      }
      await put(key);
    });

    // Act
    await Promise.all([laptop.inbox.ensure(), phone.inbox.ensure()]);
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect((await each.projects.list()).map(({ id, name, key, inbox }) => ({ id, name, key, inbox }))).toEqual([
        { id: identity.projectId, name: INBOX_NAME, key: INBOX_KEY, inbox: true },
      ]);
      expect(await each.items.countPending()).toBe(0);
      expect(await each.items.all()).toHaveLength(5);
    }
    expect(await inboxBoard(phone)).toEqual(await inboxBoard(laptop));
    expect((await vault.remote.listContentKeys()).map((key) => key.keyId)).toContain(identity.keyId);
    expect(await vault.remote.listContentKeys()).toHaveLength(keysBefore + 1);
    expect(await vault.remote.getItem(identity.projectId)).not.toBeNull();
    expect(taken).toEqual([identity.keyId]);
  });

  it('given the remote unreachable, when the Inbox is made, then it is listed at once and goes up on the next sync', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    vault.remote.failNext('putContentKey', new RemoteUnavailableError());

    // Act
    await laptop.inbox.ensure();
    await laptop.engine.sync();
    const listed = await laptop.projects.list();
    await laptop.engine.sync();

    // Assert
    expect(listed.map((project) => project.key)).toEqual([INBOX_KEY]);
    expect(await laptop.items.countPending()).toBe(0);
    expect(await vault.remote.getItem((await inboxIdentity(vault.keys.vaultKey)).projectId)).not.toBeNull();
  });

  it('given a project named Inbox with the key inbox made before the Inbox, when the Inbox is made, then the Inbox keeps its name and key and the other is numbered', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    // Made before the name and key were left to the Inbox, which no project can take now (UC-29).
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
    await laptop.inbox.ensure();

    // Assert
    expect((await laptop.projects.list()).map(({ name, key, inbox }) => ({ name, key, inbox }))).toEqual([
      { name: 'Inbox', key: 'inbox', inbox: true },
      { name: 'Inbox 2', key: 'inbox-2', inbox: false },
    ]);
  });

  it('given the Inbox, when a project is created with its name or its key, then each is refused as taken', async () => {
    // Arrange
    const { vault, clock } = await setUp();
    const laptop = await device(vault, clock);
    await laptop.inbox.ensure();

    // Act
    const byName = laptop.projects.create({ kind: 'Normal', name: 'INBOX', key: 'mail' });
    const byKey = laptop.projects.create({ kind: 'Issue', name: 'Mail', key: 'inbox' });

    // Assert
    await expect(byName).rejects.toThrow(ProjectNameTakenError);
    await expect(byKey).rejects.toThrow(ProjectKeyTakenError);
    expect(await laptop.projects.suggestKey('Inbox')).toBe('inbox-2');
  });
});
