import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { VaultLockedError } from '../pairing/errors';
import { RemoteContentKeyTakenError, RemoteUnavailableError } from '../remotes/errors';
import type { RecordStore } from '../storage/record-store';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { PERSONAL_KEY_ID, PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from './agent-keys';
import { inboxContentKey, inboxIdentity } from './inbox-keys';
import { nextOccurrenceId } from './occurrence-ids';
import { pomodoroSettingsId } from './pomodoro-settings-id';
import { AGENT_CANNOT_RENAME_PROJECTS, ProjectContentKeys, RecordStoreContentKeyUploads } from './project-content-keys';
import { randomKey } from './vault-crypto';
import { VaultKeyStore } from './vault-keys';

describe("a project's content key (UC-28 step 3, FR-VK-15)", () => {
  let records: { store: RecordStore; close: () => void };
  let vault: UnlockedVault;
  let storage: MemorySecureStorage;
  let keys: ProjectContentKeys;

  beforeEach(async () => {
    records = await createMemoryRecordStore();
    vault = await unlockedVault();
    storage = new MemorySecureStorage();
    await new VaultKeyStore(storage).save(vault.keys);
    keys = new ProjectContentKeys({
      storage: () => Promise.resolve(storage),
      uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
    });
  });

  afterEach(() => {
    records.close();
  });

  it('given an unlocked full device, when a project is given a key, then the device holds a new key for that project', async () => {
    // Act
    const keyId = await keys.create('project-c');

    // Assert
    const held = await new VaultKeyStore(storage).load();
    expect(held?.contentKeys.get(keyId)).toHaveLength(32);
    expect(held?.projectKeys.get('project-c')).toBe(keyId);
    expect([...(held?.contentKeys.keys() ?? [])]).toEqual(expect.arrayContaining([PERSONAL_KEY_ID, PROJECT_A_KEY_ID]));
    expect(keyId).not.toBe(PROJECT_A_KEY_ID);
  });

  it('given a new key, when keys are pushed, then the remote holds it wrapped as a project key and nothing waits', async () => {
    // Arrange
    const keyId = await keys.create('project-c');

    // Act
    await keys.push(vault.remote);

    // Assert
    const stored = (await vault.remote.listContentKeys()).find((key) => key.keyId === keyId);
    expect(stored?.kind).toBe('Project');
    expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
    vault.remote.calls.length = 0;
    await keys.push(vault.remote);
    expect(vault.remote.calls.map((call) => call.method)).not.toContain('putContentKey');
  });

  it('given the remote unreachable, when keys are pushed, then the key waits and goes up on the next push (NFR-14)', async () => {
    // Arrange
    const keyId = await keys.create('project-c');
    vault.remote.failNext('putContentKey', new RemoteUnavailableError());

    // Act
    const first = keys.push(vault.remote);

    // Assert
    await expect(first).rejects.toThrow(RemoteUnavailableError);
    expect((await new RecordStoreContentKeyUploads(records.store).list()).map((key) => key.keyId)).toEqual([keyId]);
    await keys.push(vault.remote);
    expect((await vault.remote.listContentKeys()).map((key) => key.keyId)).toContain(keyId);
  });

  it('given a key made on another device, when this device pulls the keys, then it holds it too, keeping its own', async () => {
    // Arrange
    const otherStorage = new MemorySecureStorage();
    await new VaultKeyStore(otherStorage).save(vault.keys);
    const otherRecords = await createMemoryRecordStore();
    const other = new ProjectContentKeys({
      storage: () => Promise.resolve(otherStorage),
      uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(otherRecords.store)),
    });
    const theirs = await other.create('project-c');
    await other.push(vault.remote);
    const mine = await keys.create('project-d');

    // Act
    const ring = await keys.pull(vault.remote);

    // Assert
    const held = await new VaultKeyStore(storage).load();
    expect(held?.contentKeys.get(theirs)).toEqual(
      (await new VaultKeyStore(otherStorage).load())?.contentKeys.get(theirs),
    );
    expect(held?.contentKeys.has(mine)).toBe(true);
    expect(held?.projectKeys.get('project-d')).toBe(mine);
    expect(ring?.keys.has(theirs)).toBe(true);
    expect(ring?.personalKeyId).toBe(PERSONAL_KEY_ID);
    otherRecords.close();
  });

  it('given a key on the remote the vault key does not open, when pulled, then it is left out and the others are kept', async () => {
    // Arrange
    await vault.remote.putContentKey({
      keyId: 'e5555555-0000-4000-8000-000000000000',
      kind: 'Project',
      wrappedKey: await randomKey(),
    });

    // Act
    const ring = await keys.pull(vault.remote);

    // Assert
    expect(ring?.keys.has('e5555555-0000-4000-8000-000000000000')).toBe(false);
    expect(ring?.keys.has(PROJECT_A_KEY_ID)).toBe(true);
  });

  it('given an agent device, when a project is given a key, then it is refused (AF-04) and nothing waits', async () => {
    // Arrange
    const agentStorage = new MemorySecureStorage();
    await new AgentKeyStore(agentStorage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, await randomKey()]]) });
    const agent = new ProjectContentKeys({
      storage: () => Promise.resolve(agentStorage),
      uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
    });

    // Act
    const act = agent.create('project-c');

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot create projects. Use a full device.');
    expect((await agent.pull(vault.remote))?.personalKeyId).toBeNull();
    expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
  });

  it('given a locked device, when a project is given a key, then it asks to unlock first', async () => {
    // Arrange
    await new VaultKeyStore(storage).clear();

    // Act
    const act = keys.create('project-c');

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });

  it('given an unlocked full device, when it is asked to be one before a project is renamed, then it is (UC-29)', async () => {
    // Act
    const act = keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);

    // Assert
    await expect(act).resolves.toBeUndefined();
  });

  it('given an agent device, when it is asked to be a full device before a project is renamed, then it is refused saying so (UC-29)', async () => {
    // Arrange
    const agentStorage = new MemorySecureStorage();
    await new AgentKeyStore(agentStorage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, await randomKey()]]) });
    const agent = new ProjectContentKeys({
      storage: () => Promise.resolve(agentStorage),
      uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
    });

    // Act
    const act = agent.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot rename projects. Use a full device.');
  });

  it('given a locked device, when it is asked to be a full device, then it asks to unlock first', async () => {
    // Arrange
    await new VaultKeyStore(storage).clear();

    // Act
    const act = keys.requireFullDevice(AGENT_CANNOT_RENAME_PROJECTS);

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });

  it('given keys made at once, when each is saved, then the device holds every one', async () => {
    // Act
    const made = await Promise.all([keys.create('p1'), keys.create('p2'), keys.pull(vault.remote), keys.create('p3')]);

    // Assert
    const held = await new VaultKeyStore(storage).load();
    for (const keyId of [made[0], made[1], made[3]]) {
      expect(held?.contentKeys.has(keyId)).toBe(true);
    }
  });

  it('given keys waiting, when cleared (signing out), then none waits', async () => {
    // Arrange
    await keys.create('project-c');

    // Act
    await keys.clear();

    // Assert
    expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
  });

  describe("a repeating task's next occurrence (UC-36 AF-01)", () => {
    const COMPLETED = '0192a7c4-5b3e-7d10-9a2b-3c4d5e6f7a8b';

    it('given a full device and an agent device of the project, when each names the next occurrence, then they name the same item', async () => {
      // Arrange
      const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID) ?? new Uint8Array();
      const agentStorage = new MemorySecureStorage();
      await new AgentKeyStore(agentStorage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
      const agent = new ProjectContentKeys({
        storage: () => Promise.resolve(agentStorage),
        uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
      });

      // Act
      const onFull = await keys.nextOccurrenceId(PROJECT_A_KEY_ID, COMPLETED);
      const onAgent = await agent.nextOccurrenceId(PROJECT_A_KEY_ID, COMPLETED);

      // Assert
      expect(onFull).toBe(await nextOccurrenceId(key, COMPLETED));
      expect(onAgent).toBe(onFull);
    });

    it('given a key the device does not hold, when it names the next occurrence, then there is none', async () => {
      // Act
      const named = await keys.nextOccurrenceId('no-such-key', COMPLETED);

      // Assert
      expect(named).toBeNull();
    });

    it('given a locked device, when it names the next occurrence, then it asks to unlock first', async () => {
      // Arrange
      const locked = new ProjectContentKeys({
        storage: () => Promise.resolve(new MemorySecureStorage()),
        uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
      });

      // Act
      const act = locked.nextOccurrenceId(PROJECT_A_KEY_ID, COMPLETED);

      // Assert
      await expect(act).rejects.toThrow(VaultLockedError);
    });
  });

  describe("the Inbox's key (FR-PJ-03)", () => {
    it('given an unlocked full device, when the Inbox is given its key, then the device holds the derived key for it and it waits once to go up', async () => {
      // Act
      const identity = await keys.inbox();
      const again = await keys.inbox();

      // Assert
      const expected = await inboxIdentity(vault.keys.vaultKey);
      expect(identity).toEqual(expected);
      expect(again).toEqual(expected);
      const held = await new VaultKeyStore(storage).load();
      expect(held?.contentKeys.get(expected.keyId)).toEqual((await inboxContentKey(vault.keys.vaultKey)).key);
      expect(held?.projectKeys.get(expected.projectId)).toBe(expected.keyId);
      expect((await new RecordStoreContentKeyUploads(records.store).list()).map((key) => key.keyId)).toEqual([
        expected.keyId,
      ]);
    });

    it('given a device already holding the Inbox key, when the Inbox is given its key, then nothing waits to go up', async () => {
      // Arrange
      const made = await inboxContentKey(vault.keys.vaultKey);
      await new VaultKeyStore(storage).save({
        ...vault.keys,
        contentKeys: new Map([...vault.keys.contentKeys, [made.keyId, made.key]]),
      });

      // Act
      const identity = await keys.inbox();

      // Assert
      expect(identity?.keyId).toBe(made.keyId);
      expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
    });

    it('given an agent device, when the Inbox is given its key, then there is none and nothing waits', async () => {
      // Arrange
      const agentStorage = new MemorySecureStorage();
      await new AgentKeyStore(agentStorage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, await randomKey()]]) });
      const agent = new ProjectContentKeys({
        storage: () => Promise.resolve(agentStorage),
        uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
      });

      // Act
      const identity = await agent.inbox();

      // Assert
      expect(identity).toBeNull();
      expect(await new AgentKeyStore(agentStorage).load()).toMatchObject({
        contentKeys: new Map([[PROJECT_A_KEY_ID, expect.anything()]]),
      });
      expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
    });

    it('given a locked device, when the Inbox is given its key, then there is none', async () => {
      // Arrange
      await new VaultKeyStore(storage).clear();

      // Act
      const identity = await keys.inbox();

      // Assert
      expect(identity).toBeNull();
      expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
    });

    it('given another device stored the Inbox key first, when this device pushes its own wrapping and the remote says it is taken, then it opens the remote one, finds the same key, and nothing waits', async () => {
      // Arrange
      const { keyId } = (await keys.inbox()) ?? { keyId: '' };
      const theirs = await inboxContentKey(vault.keys.vaultKey);
      await vault.remote.putContentKey(theirs.wrapped);
      vault.remote.failNext('putContentKey', new RemoteContentKeyTakenError());

      // Act
      await keys.push(vault.remote);

      // Assert
      expect(await new RecordStoreContentKeyUploads(records.store).list()).toEqual([]);
      const stored = (await vault.remote.listContentKeys()).find((key) => key.keyId === keyId);
      expect(stored?.wrappedKey).toEqual(theirs.wrapped.wrappedKey);
    });

    it('given another key stored under a waiting key id, when pushed and taken, then the push fails and the key keeps waiting', async () => {
      // Arrange
      const keyId = await keys.create('project-c');
      await vault.remote.putContentKey((await inboxContentKey(await randomKey())).wrapped);
      await vault.remote.putContentKey({ keyId, kind: 'Project', wrappedKey: await randomKey() });
      vault.remote.failNext('putContentKey', new RemoteContentKeyTakenError());

      // Act
      const act = keys.push(vault.remote);

      // Assert
      await expect(act).rejects.toThrow(RemoteContentKeyTakenError);
      expect((await new RecordStoreContentKeyUploads(records.store).list()).map((key) => key.keyId)).toEqual([keyId]);
    });
  });

  describe("the Pomodoro settings' item (UC-49, FR-PO-09)", () => {
    it('given an unlocked full device, when it names the settings, then it is the item derived from the personal key', async () => {
      // Act
      const named = await keys.pomodoroSettingsId();

      // Assert
      const personal = vault.keys.contentKeys.get(PERSONAL_KEY_ID) ?? new Uint8Array();
      expect(named).toBe(await pomodoroSettingsId(personal));
    });

    it("given an agent device, when it names the settings, then it is refused: Pomodoro is a full device's (§7)", async () => {
      // Arrange
      const agentStorage = new MemorySecureStorage();
      await new AgentKeyStore(agentStorage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, await randomKey()]]) });
      const agent = new ProjectContentKeys({
        storage: () => Promise.resolve(agentStorage),
        uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(records.store)),
      });

      // Act
      const act = agent.pomodoroSettingsId();

      // Assert
      await expect(act).rejects.toThrow(AgentDeviceRefusedError);
      await expect(act).rejects.toThrow('An agent device cannot use Pomodoro. Use a full device.');
    });

    it('given a locked device, when it names the settings, then it asks to unlock first', async () => {
      // Arrange
      await new VaultKeyStore(storage).clear();

      // Act
      const act = keys.pomodoroSettingsId();

      // Assert
      await expect(act).rejects.toThrow(VaultLockedError);
    });
  });
});
