import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { HISTORY_ENTRY_KIND, readHistoryEntry, verifyHistoryEntry } from '../history/history-records';
import { ItemHistory } from '../history/item-history';
import { RemoteUnavailableError } from '../remotes/errors';
import type { Remote } from '../remotes/remote';
import { readFieldRecord } from '../sync/field-merge';
import { encryptItem } from '../sync/item-envelope';
import { signRevision } from '../sync/revision-signature';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems, type LocalItem } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import type { MemoryRemote } from '../testing/memory-remote';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, PROJECT_B_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { COMMENT_KIND, readCommentRecord, writeCommentRecord } from './comment-records';
import { Comments } from './comments';
import { VaultInbox } from './inbox';
import { writeMilestoneRecord } from './milestone-records';
import { movedWorkItemRecords } from './moved-work-item-records';
import {
  MILESTONE_KIND,
  BOARD_COLUMN_KIND,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  WORK_ITEM_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import { WorkItems } from './work-items';
import { writeWorkItemRecord } from './work-item-records';

// A work item's history entries, and an issue's comments and their entries, follow it when it moves to another project
// (FR-VK-15, FR-SY-22, the owner's decision of 2026-12-12): the first full device that syncs after the move re-encrypts
// them under the work item's project's content key, their content unchanged and no history entry recorded; an agent
// device never does, and another device rejects an agent device's revision of an entry another device signed. Over real
// records, keys and sync, the agent devices reading through a view of the remote that, as the server does, holds them
// to their projects' keys.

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
  projects: Projects;
  workItems: WorkItems;
  comments: Comments;
  history: ItemHistory;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  inbox: VaultInbox;
}

/** `remote` as the server shows it to an agent device given `keyIds`: only the items under those keys (FR-SY-22). */
function agentView(remote: MemoryRemote, keyIds: readonly string[]): Remote {
  const visible = async (itemId: string) => {
    const item = await remote.getItem(itemId);
    return item !== null && keyIds.includes(item.contentKeyId) ? item : null;
  };
  return new Proxy(remote, {
    get(target, property, receiver) {
      if (property === 'getItem') {
        return visible;
      }
      if (property === 'listChanges') {
        return async (cursor: string | null) => {
          const feed = await target.listChanges(cursor);
          const changes = [];
          for (const change of feed.changes) {
            if (change.deleted === true || (await visible(change.itemId)) !== null) {
              changes.push(change);
            }
          }
          return { ...feed, changes };
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  { name = 'Device', agentKeys }: { name?: string; agentKeys?: readonly string[] } = {},
): Promise<Device> {
  const storage = new MemorySecureStorage();
  if (agentKeys === undefined) {
    await new VaultKeyStore(storage).save(vault.keys);
  } else {
    const keys = new Map<string, Uint8Array>();
    for (const keyId of agentKeys) {
      const key = vault.keys.contentKeys.get(keyId);
      if (key === undefined) {
        throw new Error('no key');
      }
      keys.set(keyId, key);
    }
    await new AgentKeyStore(storage).save({ contentKeys: keys });
  }
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name,
    platform: 'Linux',
    client: agentKeys === undefined ? 'App' : 'Cli',
    kind: agentKeys === undefined ? 'Full' : 'Agent',
    projects: agentKeys === undefined ? null : [...agentKeys],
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
  const remote = agentKeys === undefined ? vault.remote : agentView(vault.remote, agentKeys);
  const engine = new SyncEngine({
    remote: () => remote,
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
  const comments = new Comments({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    device: () => Promise.resolve(signing),
    devices: (deviceId) => engine.deviceOf(deviceId),
    history,
    clock,
  });
  return {
    id,
    signingPrivateKey: deviceKeys.signingPrivateKey,
    projects,
    workItems,
    comments,
    history,
    engine,
    items,
    inbox: new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }),
  };
}

/** An issue project under `keyId` with its board To do and Closed, and its counter, saved on `on`. */
async function issueProject(on: Device, key: string, name: string, keyId: string): Promise<void> {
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
}

async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

/**
 * A laptop holding the issue projects Ops (`ops`, PROJECT_A_KEY_ID) and Support (`support`, PROJECT_B_KEY_ID) and the
 * issue ops#1, edited once; an agent device given both, which wrote a comment on it, and the laptop one; and a phone, a
 * full device: all synced.
 */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
  await issueProject(laptop, 'support', 'Support', PROJECT_B_KEY_ID);
  const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
  clock.advance(1_000);
  await laptop.workItems.editTask(issue.id, { title: 'Rotate the keys now' });
  await laptop.engine.sync();
  const agent = await device(vault, clock, { name: 'Agent', agentKeys: [PROJECT_A_KEY_ID, PROJECT_B_KEY_ID] });
  await agent.engine.sync();
  clock.advance(1_000);
  const agentComment = await agent.comments.add(issue.id, 'Triaged: needs a key rotation.');
  clock.advance(1_000);
  await agent.engine.sync();
  await laptop.engine.sync();
  const laptopComment = await laptop.comments.add(issue.id, 'I can take this.');
  await laptop.engine.sync();
  const phone = await device(vault, clock, { name: 'Phone' });
  await phone.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, agent, phone, issue, comments: [agentComment.id, laptopComment.id] };
}

/** The ids of the issue's comments and history entries `on` holds: the issue's entries and its comments' entries. */
async function recordsOf(on: Device, issueId: string): Promise<string[]> {
  const ids: string[] = [];
  for (const item of await on.items.ofKind(COMMENT_KIND)) {
    if (readCommentRecord(item.body)?.workItem === issueId) {
      ids.push(item.itemId);
    }
  }
  for (const item of await on.items.ofKind(HISTORY_ENTRY_KIND)) {
    const entry = readHistoryEntry(item.itemId, item.body);
    if (entry !== null && (entry.workItem ?? entry.item) === issueId) {
      ids.push(item.itemId);
    }
  }
  return ids.sort();
}

/** The content keys the remote holds the items `ids` under, each once, sorted. */
async function remoteKeys(vault: UnlockedVault, ids: readonly string[]): Promise<string[]> {
  const keys = new Set<string>();
  for (const id of ids) {
    const item = await vault.remote.getItem(id);
    keys.add(item?.contentKeyId ?? 'none');
  }
  return [...keys].sort();
}

/** The content keys `on` holds the items `ids` under, each once, sorted. */
async function localKeys(on: Device, ids: readonly string[]): Promise<string[]> {
  const keys = new Set<string>();
  for (const id of ids) {
    keys.add((await on.items.get(id))?.contentKeyId ?? 'none');
  }
  return [...keys].sort();
}

/**
 * What each of the items `ids` says on `on`, by id: its kind, name and fields, each field's value and time, in the order
 * of their names (a merge of two records writes their fields in that order).
 */
async function contents(on: Device, ids: readonly string[]): Promise<Record<string, unknown>> {
  const said: Record<string, unknown> = {};
  for (const id of ids) {
    const item = await on.items.get(id);
    const fields = item === null ? {} : (readFieldRecord(item.body)?.fields ?? {});
    said[id] =
      item === null
        ? 'none'
        : [item.kind, item.name, Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))];
  }
  return said;
}

describe('a full device moving an issue (the owner’s decision of 2026-12-12, FR-VK-15)', () => {
  it('given an issue with comments and history, when a full device moves it, then its sync re-encrypts them all under the new project’s key at once, their content unchanged and no entry recorded', async () => {
    // Arrange
    const { vault, laptop, phone, issue } = await setUp();
    const records = await recordsOf(laptop, issue.id);
    const before = await contents(phone, records);

    // Act
    await laptop.workItems.editTask(issue.id, { project: 'support' });
    const report = await laptop.engine.sync();

    // Assert: the move's own entry is the only new record; every other went up under Support's key, signed here.
    const after = await recordsOf(laptop, issue.id);
    expect(after.filter((id) => !records.includes(id))).toHaveLength(1);
    expect(await remoteKeys(vault, after)).toEqual([PROJECT_B_KEY_ID]);
    expect(await localKeys(laptop, after)).toEqual([PROJECT_B_KEY_ID]);
    for (const id of records) {
      expect((await vault.remote.getItem(id))?.deviceId).toBe(laptop.id);
    }
    expect(report.state.pending).toBe(0);
    await phone.engine.sync();
    expect(await contents(phone, records)).toEqual(before);
    expect(await localKeys(phone, after)).toEqual([PROJECT_B_KEY_ID]);
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given a re-encrypted history entry, when it is read on another device, then its own signature is still its device’s', async () => {
    // Arrange
    const { vault, laptop, phone, agent, issue } = await setUp();

    // Act
    await laptop.workItems.editTask(issue.id, { project: 'support' });
    await syncAll(laptop, phone);

    // Assert
    const { devices } = await vault.remote.listDevices();
    const entries = (await phone.items.ofKind(HISTORY_ENTRY_KIND))
      .map((item) => readHistoryEntry(item.itemId, item.body))
      .filter((entry) => entry !== null && (entry.workItem ?? entry.item) === issue.id);
    expect(new Set(entries.map((entry) => entry?.device))).toEqual(new Set([laptop.id, agent.id]));
    for (const entry of entries) {
      const signer = devices.find((each) => each.id === entry?.device);
      expect(entry !== null && signer !== undefined && (await verifyHistoryEntry(signer.signingPublicKey, entry))).toBe(
        true,
      );
    }
  });

  it('given a full device offline when it moves an issue, when it syncs next, then the issue and its records go up under the new key together', async () => {
    // Arrange
    const { vault, laptop, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { project: 'support' });
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    const offline = await laptop.engine.sync();
    const records = await recordsOf(laptop, issue.id);
    expect(offline.state.status).toBe('offline');
    expect(await remoteKeys(vault, [issue.id])).toEqual([PROJECT_A_KEY_ID]);

    // Act
    await laptop.engine.sync();

    // Assert
    expect(await remoteKeys(vault, [issue.id, ...records])).toEqual([PROJECT_B_KEY_ID]);
    expect(laptop.engine.state.pending).toBe(0);
  });

  it('given an issue moved twice before its records were re-encrypted, when a full device syncs, then they go under the latest project’s key', async () => {
    // Arrange: the agent moves it to Support; the laptop takes that, then moves it to a project of its own.
    const { vault, laptop, agent, phone, issue } = await setUp();
    const secret = await laptop.projects.create({ kind: 'Issue', name: 'Secret', key: 'secret' });
    await agent.workItems.editTask(issue.id, { project: 'support' });
    await agent.engine.sync();
    await laptop.engine.pull();
    await laptop.workItems.editTask(issue.id, { project: 'secret' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    const records = await recordsOf(laptop, issue.id);
    expect(await remoteKeys(vault, [issue.id, ...records])).toEqual([secret.contentKeyId]);
    expect(await localKeys(phone, records)).toEqual([secret.contentKeyId]);
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given a draft with a comment, when it is moved before its first sync, then nothing of it ever goes up under the old key', async () => {
    // Arrange
    const { vault, laptop, phone } = await setUp();
    const draft = await laptop.workItems.createIssue({ project: 'ops', title: 'Renew the certificate' });
    const comment = await laptop.comments.add(draft.id, 'Expires on Friday.');

    // Act
    await laptop.workItems.editTask(draft.id, { project: 'support' });
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    const records = await recordsOf(laptop, draft.id);
    expect(records).toContain(comment.id);
    const uploads = vault.remote.calls
      .filter((call) => call.method === 'putItem')
      .map((call) => call.args[0] as { itemId: string; contentKeyId: string })
      .filter((upload) => upload.itemId === draft.id || records.includes(upload.itemId));
    expect(uploads.length).toBeGreaterThan(records.length);
    expect(new Set(uploads.map((upload) => upload.contentKeyId))).toEqual(new Set([PROJECT_B_KEY_ID]));
    expect((await phone.comments.of(draft.id)).map((each) => each.body)).toEqual(['Expires on Friday.']);
  });

  it('given a draft whose comment went up before it, when it is moved, then its comment and entries follow it to the new key', async () => {
    // Arrange: the draft cannot be numbered (its project's counter cannot be read), so only its comment goes up.
    const { vault, laptop } = await setUp();
    const draft = await laptop.workItems.createIssue({ project: 'ops', title: 'Renew the certificate' });
    const comment = await laptop.comments.add(draft.id, 'Expires on Friday.');
    const counters = (await laptop.items.ofKind(ISSUE_COUNTER_KIND)).map((item) => item.itemId);
    const getItem = vault.remote.getItem.bind(vault.remote);
    const unreadable = vi
      .spyOn(vault.remote, 'getItem')
      .mockImplementation(async (itemId) => (counters.includes(itemId) ? null : getItem(itemId)));
    await laptop.engine.sync();
    expect(await vault.remote.getItem(draft.id)).toBeNull();
    expect(await remoteKeys(vault, [comment.id])).toEqual([PROJECT_A_KEY_ID]);
    unreadable.mockRestore();

    // Act
    await laptop.workItems.editTask(draft.id, { project: 'support' });
    await laptop.engine.sync();

    // Assert
    const records = await recordsOf(laptop, draft.id);
    expect(await remoteKeys(vault, [draft.id, ...records])).toEqual([PROJECT_B_KEY_ID]);
  });
});

describe('an agent device moving an issue (the owner’s decision of 2026-12-12, §7)', () => {
  it('given an agent device that moves an issue, when it syncs, then it re-encrypts nothing, and the next full device to sync does', async () => {
    // Arrange
    const { vault, laptop, agent, phone, issue } = await setUp();
    const records = await recordsOf(laptop, issue.id);

    // Act
    await agent.workItems.editTask(issue.id, { project: 'support' });
    await agent.engine.sync();

    // Assert: the issue moved; its records wait under its old key, as the agent left them.
    expect(await remoteKeys(vault, [issue.id])).toEqual([PROJECT_B_KEY_ID]);
    expect(await remoteKeys(vault, records)).toEqual([PROJECT_A_KEY_ID]);
    expect(agent.engine.state.pending).toBe(0);

    // Act: the phone, a full device, syncs first.
    await phone.engine.sync();

    // Assert
    expect(await remoteKeys(vault, records)).toEqual([PROJECT_B_KEY_ID]);
    for (const id of records) {
      expect((await vault.remote.getItem(id))?.deviceId).toBe(phone.id);
    }
    await syncAll(laptop, agent);
    expect(laptop.engine.state.rejected + phone.engine.state.rejected + agent.engine.state.rejected).toBe(0);
    expect(laptop.engine.state.pending).toBe(0);
  });

  it('given two full devices finding the same move, when both re-encrypt at once, then they end with the same records, under the new key, nothing waiting', async () => {
    // Arrange: both take the agent's move before either uploads.
    const { vault, laptop, agent, phone, issue } = await setUp();
    await agent.workItems.editTask(issue.id, { project: 'support' });
    await agent.engine.sync();
    await laptop.engine.pull();
    await phone.engine.pull();
    const records = await recordsOf(laptop, issue.id);
    const before = await contents(laptop, records);
    // All but the move's own entry, which the agent wrote under Support's key.
    const moved = records.length - 1;
    expect(await localKeys(phone, records)).toEqual([PROJECT_A_KEY_ID, PROJECT_B_KEY_ID]);

    // Act
    const first = await laptop.engine.push();
    const second = await phone.engine.push();
    await syncAll(laptop, phone);

    // Assert
    expect(first.pushed).toBe(moved);
    expect(second.conflictCopies).toBe(0);
    expect(await remoteKeys(vault, records)).toEqual([PROJECT_B_KEY_ID]);
    for (const on of [laptop, phone]) {
      expect(await recordsOf(on, issue.id)).toEqual(records);
      expect(await contents(on, records)).toEqual(before);
      expect(await localKeys(on, records)).toEqual([PROJECT_B_KEY_ID]);
      expect(on.engine.state.pending).toBe(0);
      expect(on.engine.state.rejected).toBe(0);
    }
  });
  it('given a full device re-encrypting under an older move’s key first, when one that took a later move uploads after it, then the later key wins without the first syncing again', async () => {
    // Arrange: the agent moves it to Support; the laptop takes that and moves it on to Secret; the phone, which took
    // only the agent's move, re-encrypts under Support's key first.
    const { vault, laptop, agent, phone, issue } = await setUp();
    const secret = await laptop.projects.create({ kind: 'Issue', name: 'Secret', key: 'secret' });
    await agent.workItems.editTask(issue.id, { project: 'support' });
    await agent.engine.sync();
    await phone.engine.pull();
    await laptop.engine.pull();
    await laptop.workItems.editTask(issue.id, { project: 'secret' });
    await phone.engine.push();
    expect(await remoteKeys(vault, await recordsOf(phone, issue.id))).toEqual([PROJECT_B_KEY_ID]);

    // Act: the laptop's uploads are refused as stale, and merged with the phone's.
    const pushed = await laptop.engine.push();

    // Assert
    const records = await recordsOf(laptop, issue.id);
    expect(await remoteKeys(vault, [issue.id, ...records])).toEqual([secret.contentKeyId]);
    expect(await localKeys(laptop, records)).toEqual([secret.contentKeyId]);
    expect(pushed.state.pending).toBe(0);
    await phone.engine.sync();
    expect(await localKeys(phone, records)).toEqual([secret.contentKeyId]);
    expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
  });
});

describe('the agent devices of the projects an issue left and joined (FR-SY-22)', () => {
  it('given an issue moved and its records re-encrypted, when an agent device of its old project syncs, then it receives none of them', async () => {
    // Arrange
    const { vault, clock, laptop, issue } = await setUp();
    await laptop.workItems.editTask(issue.id, { project: 'support' });
    await laptop.engine.sync();

    // Act
    const opsAgent = await device(vault, clock, { name: 'Ops agent', agentKeys: [PROJECT_A_KEY_ID] });
    await opsAgent.engine.sync();

    // Assert
    expect(await recordsOf(opsAgent, issue.id)).toEqual([]);
    expect(await opsAgent.items.get(issue.id)).toBeNull();
    expect(opsAgent.engine.state.rejected).toBe(0);
  });

  it('given an issue moved and its records re-encrypted, when an agent device of its new project syncs, then it shows the whole thread and history, rejecting nothing', async () => {
    // Arrange
    const { vault, clock, laptop, agent, issue, comments } = await setUp();
    await laptop.workItems.editTask(issue.id, { project: 'support' });
    await laptop.engine.sync();

    // Act
    const supportAgent = await device(vault, clock, { name: 'Support agent', agentKeys: [PROJECT_B_KEY_ID] });
    await supportAgent.engine.sync();

    // Assert
    expect(await recordsOf(supportAgent, issue.id)).toEqual(await recordsOf(laptop, issue.id));
    const thread = await supportAgent.comments.of(issue.id);
    expect(thread.map((comment) => [comment.id, comment.device.id, comment.body])).toEqual([
      [comments[0], agent.id, 'Triaged: needs a key rotation.'],
      [comments[1], laptop.id, 'I can take this.'],
    ]);
    expect((await supportAgent.history.entriesOf(issue.id)).length).toBe(
      (await laptop.history.entriesOf(issue.id)).length,
    );
    expect(supportAgent.engine.state.rejected).toBe(0);
  });
});

describe('an agent device and another device’s history entry (§7, FR-SY-21)', () => {
  /** The laptop's entry of the issue's creation, as `on` holds it. */
  async function laptopEntry(on: Device, issueId: string, laptopId: string): Promise<LocalItem> {
    for (const item of await on.items.ofKind(HISTORY_ENTRY_KIND)) {
      const entry = readHistoryEntry(item.itemId, item.body);
      if (entry?.item === issueId && entry.device === laptopId) {
        return item;
      }
    }
    throw new Error('no entry');
  }

  it('given an agent device holding another device’s entry under another of its keys, when it syncs, then it does not upload it', async () => {
    // Arrange: as if the agent re-encrypted the laptop's entry itself, which it never does.
    const { vault, laptop, agent, issue } = await setUp();
    const held = await laptopEntry(agent, issue.id, laptop.id);
    await agent.items.put({ ...held, contentKeyId: PROJECT_B_KEY_ID, pending: true });

    // Act
    await agent.engine.sync();

    // Assert
    expect(await remoteKeys(vault, [held.itemId])).toEqual([PROJECT_A_KEY_ID]);
    expect((await vault.remote.getItem(held.itemId))?.deviceId).toBe(laptop.id);
    expect((await agent.items.get(held.itemId))?.failure).toBe('agent-refused');
  });

  it('given an agent device’s revision re-encrypting another device’s entry, when a full device syncs, then it is rejected, and the entry kept as it was', async () => {
    // Arrange: the agent's revision, made and signed as its sync would, sent past its own device.
    const { vault, laptop, agent, phone, issue } = await setUp();
    const held = await laptopEntry(agent, issue.id, laptop.id);
    const key = vault.keys.contentKeys.get(PROJECT_B_KEY_ID);
    if (key === undefined || held.revision === null) {
      throw new Error('no key');
    }
    const signed = {
      itemId: held.itemId,
      baseRevision: held.revision,
      contentKeyId: PROJECT_B_KEY_ID,
      trashedAt: null,
      content: await encryptItem(key, held.itemId, PROJECT_B_KEY_ID, {
        kind: held.kind,
        name: held.name,
        body: held.body,
      }),
    };
    await vault.remote.putItem({
      ...signed,
      deviceId: agent.id,
      signature: await signRevision(agent.signingPrivateKey, signed),
    });

    // Act
    await phone.engine.sync();

    // Assert
    const kept = await phone.items.get(held.itemId);
    expect(kept?.rejection).toBe('agent-history');
    expect(kept?.contentKeyId).toBe(PROJECT_A_KEY_ID);
    expect(new TextDecoder().decode(kept?.body)).toBe(new TextDecoder().decode(held.body));
  });

  it('given an agent device’s own comment and entries, when a full device re-encrypts them and the agent syncs, then all are taken, and the agent’s own entries it re-uploads are not refused', async () => {
    // Arrange
    const { laptop, agent, phone, issue } = await setUp();

    // Act
    await laptop.workItems.editTask(issue.id, { project: 'support' });
    await syncAll(laptop, agent, phone);

    // Assert
    expect(laptop.engine.state.rejected + agent.engine.state.rejected + phone.engine.state.rejected).toBe(0);
    expect(agent.engine.state.failure).toBeNull();
  });
});

/** A normal project under `keyId` with its board To do, Doing and Done, saved on `on`. */
async function normalProject(on: Device, key: string, name: string, keyId: string): Promise<void> {
  const project = await on.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: keyId,
    body: writeProjectRecord({ kind: 'Normal', name, key, contentKeyId: keyId, inbox: false, createdAt: 1 }, 1),
  });
  for (const [position, column] of ['To do', 'Doing', 'Done'].entries()) {
    await on.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: keyId,
      body: writeBoardColumnRecord({ project: project.itemId, name: column, position }, 1),
    });
  }
}

/**
 * A laptop holding the normal projects Home (`home`, PROJECT_A_KEY_ID) and Garden (`garden`, PROJECT_B_KEY_ID) and a
 * task of Home edited once; an agent device given both, and a phone, a full device: all synced.
 */
async function withTask() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  await normalProject(laptop, 'home', 'Home', PROJECT_A_KEY_ID);
  await normalProject(laptop, 'garden', 'Garden', PROJECT_B_KEY_ID);
  const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint the fence' });
  clock.advance(1_000);
  await laptop.workItems.editTask(task.id, { title: 'Paint the fence green' });
  await laptop.engine.sync();
  const agent = await device(vault, clock, { name: 'Agent', agentKeys: [PROJECT_A_KEY_ID, PROJECT_B_KEY_ID] });
  const phone = await device(vault, clock, { name: 'Phone' });
  await syncAll(agent, phone);
  clock.advance(1_000);
  return { vault, clock, laptop, agent, phone, task };
}

describe('moving a task to another project (FR-VK-15, the owner’s decision of 2026-12-12)', () => {
  it('given a task with history, when a full device moves it, then its sync re-encrypts its entries under the new project’s key at once, their content unchanged', async () => {
    // Arrange
    const { vault, laptop, phone, task } = await withTask();
    const records = await recordsOf(laptop, task.id);
    const before = await contents(phone, records);

    // Act
    await laptop.workItems.editTask(task.id, { project: 'garden' });
    const report = await laptop.engine.sync();

    // Assert
    const after = await recordsOf(laptop, task.id);
    expect(after.filter((id) => !records.includes(id))).toHaveLength(1);
    expect(await remoteKeys(vault, [task.id, ...after])).toEqual([PROJECT_B_KEY_ID]);
    expect(report.state.pending).toBe(0);
    await phone.engine.sync();
    expect(await contents(phone, records)).toEqual(before);
    expect(await localKeys(phone, after)).toEqual([PROJECT_B_KEY_ID]);
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given an agent device that moves a task, when it syncs, then it re-encrypts nothing, and the next full device to sync does', async () => {
    // Arrange
    const { vault, laptop, agent, phone, task } = await withTask();
    const records = await recordsOf(laptop, task.id);

    // Act
    await agent.workItems.editTask(task.id, { project: 'garden' });
    await agent.engine.sync();

    // Assert
    expect(await remoteKeys(vault, [task.id])).toEqual([PROJECT_B_KEY_ID]);
    expect(await remoteKeys(vault, records)).toEqual([PROJECT_A_KEY_ID]);

    // Act
    await phone.engine.sync();

    // Assert
    expect(await remoteKeys(vault, records)).toEqual([PROJECT_B_KEY_ID]);
    for (const id of records) {
      expect((await vault.remote.getItem(id))?.deviceId).toBe(phone.id);
    }
    await syncAll(laptop, agent);
    expect(laptop.engine.state.rejected + phone.engine.state.rejected + agent.engine.state.rejected).toBe(0);
  });

  it('given a task moved and its entries re-encrypted, when an agent device of its old project syncs, then it receives none of them', async () => {
    // Arrange
    const { vault, clock, laptop, task } = await withTask();
    await laptop.workItems.editTask(task.id, { project: 'garden' });
    await laptop.engine.sync();

    // Act
    const homeAgent = await device(vault, clock, { name: 'Home agent', agentKeys: [PROJECT_A_KEY_ID] });
    await homeAgent.engine.sync();

    // Assert
    expect(await recordsOf(homeAgent, task.id)).toEqual([]);
    expect(await homeAgent.items.get(task.id)).toBeNull();
    expect(homeAgent.engine.state.rejected).toBe(0);
  });
});

describe('movedWorkItemRecords', () => {
  const ISSUE = 'f0000000-0000-4000-8000-000000000001';
  const TASK = 'f0000000-0000-4000-8000-000000000002';
  const OLD = PROJECT_A_KEY_ID;
  const NEW = PROJECT_B_KEY_ID;

  function item(itemId: string, kind: string, contentKeyId: string, body: Uint8Array, more: Partial<LocalItem> = {}) {
    return {
      itemId,
      kind,
      contentKeyId,
      name: kind,
      body,
      trashedAt: null,
      revision: '1',
      base: null,
      pending: false,
      changedAt: new Date(0),
      rejection: null,
      failure: null,
      ...more,
    } satisfies LocalItem;
  }

  const workItem = (id: string, kind: 'Task' | 'Issue', keyId: string) =>
    item(
      id,
      WORK_ITEM_KIND,
      keyId,
      writeWorkItemRecord(
        {
          kind,
          project: crypto.randomUUID(),
          column: crypto.randomUUID(),
          position: 1,
          title: 'A',
          description: null,
          startDate: null,
          dueDate: null,
          dueTime: null,
          tags: [],
          estimate: null,
          completedAt: null,
          createdAt: 1,
          links: [],
          subtasks: [],
          recurrence: null,
          plannedFor: null,
          scheduledFor: null,
          number: kind === 'Issue' ? 1 : null,
          closeReason: null,
          milestone: null,
        },
        1,
      ),
    );
  const comment = (id: string, keyId: string, more: Partial<LocalItem> = {}) =>
    item(
      id,
      COMMENT_KIND,
      keyId,
      writeCommentRecord({ workItem: ISSUE, body: 'Hi', device: crypto.randomUUID(), createdAt: 1 }),
      more,
    );
  const entry = (id: string, keyId: string, about: { item: string; workItem?: string }) =>
    item(
      id,
      HISTORY_ENTRY_KIND,
      keyId,
      new TextEncoder().encode(
        JSON.stringify({
          format: 1,
          fields: {
            item: { v: about.item, t: 1 },
            device: { v: crypto.randomUUID(), t: 1 },
            at: { v: 1, t: 1 },
            changes: { v: {}, t: 1 },
            ...(about.workItem === undefined ? {} : { workItem: { v: about.workItem, t: 1 } }),
            signature: { v: 'AAAA', t: 1 },
          },
        }),
      ),
    );

  it('given an issue’s comments and entries and a task’s entries under another key than their work item’s, when listed, then each is named with that key; those under it already are not', () => {
    const records = [
      comment('c1', OLD),
      comment('c2', NEW),
      entry('e1', OLD, { item: ISSUE }),
      entry('e2', OLD, { item: 'c1', workItem: ISSUE }),
      entry('e3', NEW, { item: ISSUE }),
      entry('e4', OLD, { item: TASK }),
      entry('e5', NEW, { item: TASK }),
    ];

    expect(movedWorkItemRecords([workItem(ISSUE, 'Issue', NEW), workItem(TASK, 'Task', NEW)], records)).toEqual([
      { itemId: 'c1', contentKeyId: NEW },
      { itemId: 'e1', contentKeyId: NEW },
      { itemId: 'e2', contentKeyId: NEW },
      { itemId: 'e4', contentKeyId: NEW },
    ]);
  });

  it('given records in the Trash, on their way to deletion, rejected on download, or of a work item not held, when listed, then they are left alone', () => {
    const records = [
      comment('c1', OLD, { trashedAt: new Date(1) }),
      comment('c2', OLD, { deleting: true }),
      comment('c3', OLD, { rejection: 'agent-comment' }),
      entry('e1', OLD, { item: crypto.randomUUID() }),
    ];

    expect(movedWorkItemRecords([workItem(ISSUE, 'Issue', NEW)], records)).toEqual([]);
    expect(movedWorkItemRecords([{ ...workItem(ISSUE, 'Issue', NEW), deleting: true }], [comment('c4', OLD)])).toEqual(
      [],
    );
  });
  it('given a milestone’s history entries under another key than the milestone’s, moved with its project, when listed, then each is named with its key (UC-65)', () => {
    const MILESTONE = 'f0000000-0000-4000-8000-000000000003';
    const milestone = item(
      MILESTONE,
      MILESTONE_KIND,
      NEW,
      writeMilestoneRecord(
        { project: crypto.randomUUID(), title: 'Beta', description: null, dueDate: null, closedAt: null, createdAt: 1 },
        1,
      ),
    );

    expect(
      movedWorkItemRecords([milestone], [entry('e1', OLD, { item: MILESTONE }), entry('e2', NEW, { item: MILESTONE })]),
    ).toEqual([{ itemId: 'e1', contentKeyId: NEW }]);
  });
});
