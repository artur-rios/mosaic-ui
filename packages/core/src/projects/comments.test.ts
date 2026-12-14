import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { HISTORY_ENTRY_KIND, signHistoryEntry, writeHistoryEntry } from '../history/history-records';
import { ItemHistory } from '../history/item-history';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { PROJECT_A_KEY_ID, unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { AgentKeyStore } from '../vault/agent-keys';
import {
  AGENT_CHANGES_OWN_COMMENTS,
  ProjectContentKeys,
  RecordStoreContentKeyUploads,
} from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { VaultInbox } from './inbox';
import {
  COMMENT_KIND,
  deleteCommentRecord,
  editCommentRecord,
  MAX_COMMENT_LENGTH,
  readCommentRecord,
  writeCommentRecord,
} from './comment-records';
import {
  CommentAmbiguousError,
  CommentBodyRequiredError,
  CommentBodyTooLongError,
  CommentNotFoundError,
  Comments,
  type Comment,
} from './comments';
import {
  BOARD_COLUMN_KIND,
  ISSUE_COUNTER_KIND,
  PROJECT_KIND,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
} from './project-records';
import { Projects } from './projects';
import { IssueNotFoundError } from './task-fields';
import { WorkItems } from './work-items';

// UC-64, commenting on an issue (FR-IS-12 to FR-IS-14, FR-HI-01, BR-55), over real records, keys and sync: the thread
// in order with each comment's device and time, agent devices marked (step 1); writing a comment with its device, time
// and history entry naming the issue (steps 2 and 3); editing and deleting one, a deletion leaving the thread on every
// device while its text stays in the history (step 4); empty and too long comments refused (AF-01); agent devices
// changing only their own comments, refused otherwise here and rejected on download elsewhere (AF-02); a deletion
// winning over an edit made meanwhile, and the later of two edits winning.

const closers: (() => void)[] = [];

afterEach(() => {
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

/**
 * A laptop holding the issue project Ops (`ops`) under PROJECT_A_KEY_ID with the issue ops#1, and a normal project Home
 * with a task, synced; and a phone, a full device, holding what the laptop synced.
 */
async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const laptop = await device(vault, clock, { name: 'Laptop' });
  await laptop.inbox.ensure();
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
  const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
  const task = await laptop.workItems.createTask({ project: 'home', title: 'Paint' });
  await laptop.engine.sync();
  const phone = await device(vault, clock, { name: 'Phone' });
  await phone.engine.sync();
  clock.advance(1_000);
  return { vault, clock, laptop, phone, issue, task };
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
  // The memory remote sends it the Inbox and Home too, which it holds no key for: those are its only rejections.
  return { ...set, agent, agentRejected: agent.engine.state.rejected };
}

async function syncAll(...devices: Device[]): Promise<void> {
  for (const each of [...devices, ...devices]) {
    await each.engine.sync();
  }
}

/** The thread as text: `<device>[ (agent)][ (edited)]: <body>`, in its order. */
function thread(comments: readonly Comment[]): string[] {
  return comments.map(
    (comment) =>
      `${comment.device.name}${comment.device.agent ? ' (agent)' : ''}${comment.editedAt === null ? '' : ' (edited)'}: ${comment.body}`,
  );
}

describe('the thread of an issue (UC-64 steps 1 to 3, FR-IS-12, FR-IS-13)', () => {
  it('given comments written on an issue, when its thread is read on another device, then they show in the order written, each with its device and time', async () => {
    // Arrange
    const { clock, laptop, phone, issue } = await setUp();

    // Act
    const first = await laptop.comments.add(issue.id, 'I can take this.');
    clock.advance(60_000);
    await syncAll(laptop, phone);
    await phone.comments.add(issue.id, 'Thanks, **ship it**.');
    await syncAll(phone, laptop);

    // Assert
    const shown = await laptop.comments.of(issue.id);
    expect(thread(shown)).toEqual(['Laptop: I can take this.', 'Phone: Thanks, **ship it**.']);
    expect(shown.map((comment) => comment.createdAt.getTime() - first.createdAt.getTime())).toEqual([0, 60_000]);
    expect(shown.map((comment) => [comment.device.id, comment.device.current])).toEqual([
      [laptop.id, true],
      [phone.id, false],
    ]);
    expect(first).toMatchObject({ issueId: issue.id, editedAt: null, mayChange: true });
    expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
  });

  it('given two comments written at the same time, when the thread is read, then they are in the order of their ids', async () => {
    // Arrange
    const { laptop, issue } = await setUp();

    // Act
    const one = await laptop.comments.add(issue.id, 'One');
    const two = await laptop.comments.add(issue.id, 'Two');

    // Assert
    const ids = [one.id, two.id].sort();
    expect((await laptop.comments.of(issue.id)).map((comment) => comment.id)).toEqual(ids);
  });

  it('given a comment written, when its history is read, then its entry names the device, the issue and what it was written with', async () => {
    // Arrange
    const { laptop, phone, issue } = await setUp();

    // Act
    const comment = await laptop.comments.add(issue.id, 'Looks good');
    await syncAll(laptop, phone);

    // Assert
    const entries = await phone.history.entriesOf(comment.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      device: laptop.id,
      workItem: issue.id,
      changes: {
        body: { old: null, new: 'Looks good' },
        workItem: { old: null, new: issue.id },
        device: { old: null, new: laptop.id },
      },
    });
    expect(phone.engine.state.rejected).toBe(0);
  });

  it('given a comment, when it is saved, then it is encrypted with the issue’s content key and holds no text in the clear on the remote', async () => {
    // Arrange
    const { vault, laptop, issue } = await setUp();

    // Act
    const comment = await laptop.comments.add(issue.id, 'The secret plan');
    await laptop.engine.sync();

    // Assert
    const stored = await vault.remote.getItem(comment.id);
    expect(stored?.contentKeyId).toBe(PROJECT_A_KEY_ID);
    expect(new TextDecoder().decode(stored?.content ?? new Uint8Array())).not.toContain('secret plan');
  });

  it.each([
    ['empty', '', CommentBodyRequiredError],
    ['only blanks', '  \n\t ', CommentBodyRequiredError],
    ['longer than 65,536 characters', 'a'.repeat(MAX_COMMENT_LENGTH + 1), CommentBodyTooLongError],
  ])(
    'given a comment %s, when written, then it is refused saying why, and nothing is saved (AF-01)',
    async (_case, body, refusal) => {
      // Arrange
      const { laptop, issue } = await setUp();
      const entries = (await laptop.items.ofKind(HISTORY_ENTRY_KIND)).length;

      // Act
      const writing = laptop.comments.add(issue.id, body);

      // Assert
      await expect(writing).rejects.toBeInstanceOf(refusal);
      expect(await laptop.items.ofKind(COMMENT_KIND)).toEqual([]);
      expect(await laptop.items.ofKind(HISTORY_ENTRY_KIND)).toHaveLength(entries);
    },
  );

  it('given a comment of 65,536 characters, counted as Unicode does, when written, then it is kept whole', async () => {
    const { laptop, issue } = await setUp();
    const body = '🙂'.repeat(MAX_COMMENT_LENGTH);

    const comment = await laptop.comments.add(issue.id, body);

    expect(comment.body).toBe(body);
  });

  it('given a task, an issue in the Trash or no such work item, when commented on, then it is refused: only issues have threads', async () => {
    // Arrange
    const { laptop, issue, task } = await setUp();
    const other = await laptop.workItems.createIssue({ project: 'ops', title: 'Old' });
    await laptop.workItems.deleteTask(other.id);

    // Act & Assert
    await expect(laptop.comments.add(task.id, 'Hello')).rejects.toBeInstanceOf(IssueNotFoundError);
    await expect(laptop.comments.add(other.id, 'Hello')).rejects.toBeInstanceOf(IssueNotFoundError);
    await expect(laptop.comments.add(crypto.randomUUID(), 'Hello')).rejects.toBeInstanceOf(IssueNotFoundError);
    await expect(laptop.comments.of(task.id)).rejects.toBeInstanceOf(IssueNotFoundError);
    expect(await laptop.comments.of(issue.id)).toEqual([]);
  });

  it('given comments, when one is found by the start of its id in any case, then it is; an unknown or shared start is refused', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'Found');
    await laptop.comments.add(issue.id, 'Another');

    // Act & Assert
    expect((await laptop.comments.find(comment.id.slice(0, 8).toUpperCase())).body).toBe('Found');
    await expect(laptop.comments.find('zzzz')).rejects.toBeInstanceOf(CommentNotFoundError);
    await expect(laptop.comments.find('')).rejects.toBeInstanceOf(CommentNotFoundError);
    await expect(laptop.comments.find('-')).rejects.toBeInstanceOf(CommentNotFoundError);
  });
});

describe('editing and deleting a comment (UC-64 step 4, FR-IS-14)', () => {
  it('given a comment edited, when read on another device, then it has the new text, says it was edited, and its history has the change', async () => {
    // Arrange
    const { clock, laptop, phone, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'Frist');
    clock.advance(60_000);

    // Act
    const edited = await laptop.comments.edit(comment.id, 'First');
    await syncAll(laptop, phone);

    // Assert
    expect(edited.editedAt?.getTime()).toBe(clock.now().getTime());
    expect(thread(await phone.comments.of(issue.id))).toEqual(['Laptop (edited): First']);
    const entries = await phone.history.entriesOf(comment.id);
    expect(entries[1]).toMatchObject({
      device: laptop.id,
      workItem: issue.id,
      changes: { body: { old: 'Frist', new: 'First' }, editedAt: { old: null, new: clock.now().getTime() } },
    });
  });

  it('given a comment edited with the text it has, when saved, then nothing changes and no history is recorded', async () => {
    const { laptop, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'Same');

    const edited = await laptop.comments.edit(comment.id, 'Same');

    expect(edited.editedAt).toBeNull();
    expect(await laptop.history.entriesOf(comment.id)).toHaveLength(1);
  });

  it('given an edit empty or too long, when saved, then it is refused and the comment keeps its text (AF-01)', async () => {
    const { laptop, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'Kept');

    await expect(laptop.comments.edit(comment.id, ' ')).rejects.toBeInstanceOf(CommentBodyRequiredError);
    await expect(laptop.comments.edit(comment.id, 'x'.repeat(MAX_COMMENT_LENGTH + 1))).rejects.toBeInstanceOf(
      CommentBodyTooLongError,
    );
    expect(thread(await laptop.comments.of(issue.id))).toEqual(['Laptop: Kept']);
  });

  it('given a comment deleted, when the devices sync, then it leaves the thread on both at once, its text stays in its history, and the remote still holds it, emptied', async () => {
    // Arrange
    const { vault, clock, laptop, phone, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'Wrong thread');
    await laptop.comments.add(issue.id, 'Stays');
    await syncAll(laptop, phone);
    clock.advance(60_000);

    // Act
    const deleted = await phone.comments.delete(comment.id);
    const here = await phone.comments.of(issue.id);
    await syncAll(phone, laptop);

    // Assert
    expect(deleted.body).toBe('Wrong thread');
    expect(thread(here)).toEqual(['Laptop: Stays']);
    expect(thread(await laptop.comments.of(issue.id))).toEqual(['Laptop: Stays']);
    const entries = await laptop.history.entriesOf(comment.id);
    expect(entries.at(-1)).toMatchObject({
      device: phone.id,
      workItem: issue.id,
      changes: { body: { old: 'Wrong thread', new: '' }, deletedAt: { old: null, new: clock.now().getTime() } },
    });
    const stored = await vault.remote.getItem(comment.id);
    expect(stored).not.toBeNull();
    expect(stored?.trashedAt).toBeNull();
    expect(readCommentRecord((await laptop.items.get(comment.id))?.body ?? new Uint8Array())?.body).toBe('');
    expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
  });

  it('given a deleted comment, when it is edited, deleted again or found, then it is no comment any more: it cannot be restored', async () => {
    // Arrange
    const { laptop, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'Gone');
    await laptop.comments.delete(comment.id);

    // Act & Assert
    await expect(laptop.comments.edit(comment.id, 'Back')).rejects.toBeInstanceOf(CommentNotFoundError);
    await expect(laptop.comments.delete(comment.id)).rejects.toBeInstanceOf(CommentNotFoundError);
    await expect(laptop.comments.find(comment.id)).rejects.toBeInstanceOf(CommentNotFoundError);
    expect(await laptop.comments.of(issue.id)).toEqual([]);
  });

  it('given a comment deleted on one device and edited later on another before they sync, when they sync, then the deletion wins on both', async () => {
    // Arrange
    const { clock, laptop, phone, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'First');
    await syncAll(laptop, phone);
    clock.advance(1_000);
    await laptop.comments.delete(comment.id);
    clock.advance(3_600_000);
    await phone.comments.edit(comment.id, 'Edited an hour later');

    // Act
    await syncAll(laptop, phone);

    // Assert
    expect(await laptop.comments.of(issue.id)).toEqual([]);
    expect(await phone.comments.of(issue.id)).toEqual([]);
    for (const on of [laptop, phone]) {
      const record = readCommentRecord((await on.items.get(comment.id))?.body ?? new Uint8Array());
      expect(record).toMatchObject({ body: '', deletedAt: expect.any(Number) as number });
    }
    expect(new TextDecoder().decode((await laptop.items.get(comment.id))?.body)).not.toContain('an hour later');
    expect(laptop.engine.state.rejected + phone.engine.state.rejected).toBe(0);
  });

  it('given one comment edited on two devices before they sync, when they sync, then the later edit wins on both (AF-03 of the merge)', async () => {
    // Arrange
    const { clock, laptop, phone, issue } = await setUp();
    const comment = await laptop.comments.add(issue.id, 'First');
    await syncAll(laptop, phone);
    clock.advance(1_000);
    await phone.comments.edit(comment.id, 'From the phone, later');
    // The laptop's clock is behind the phone's: its edit, made after, is the earlier one.
    await laptop.comments.edit(comment.id, 'From the laptop, earlier');
    clock.advance(1_000);
    await phone.comments.edit(comment.id, 'From the phone, latest');

    // Act
    await syncAll(laptop, phone);

    // Assert
    expect(thread(await laptop.comments.of(issue.id))).toEqual(['Laptop (edited): From the phone, latest']);
    expect(thread(await phone.comments.of(issue.id))).toEqual(['Laptop (edited): From the phone, latest']);
  });
});

describe('comments on an agent device (UC-64 actors, AF-02, §7, BR-55)', () => {
  it('given an agent device, when it writes a comment on its project’s issue, then a full device shows it marked as an agent’s, with its history, and rejects nothing', async () => {
    // Arrange
    const { laptop, agent, issue, agentRejected } = await withAgent();

    // Act
    const comment = await agent.comments.add(issue.id, 'Triaged: a duplicate of ops#2.');
    await syncAll(agent, laptop);

    // Assert
    expect(thread(await laptop.comments.of(issue.id))).toEqual(['Agent (agent): Triaged: a duplicate of ops#2.']);
    expect((await laptop.history.entriesOf(comment.id)).map((entry) => entry.device)).toEqual([agent.id]);
    expect(laptop.engine.state.rejected).toBe(0);
    expect(agent.engine.state.rejected).toBe(agentRejected);
  });

  it('given an agent device, when it edits and deletes its own comment, then a full device takes both', async () => {
    // Arrange
    const { clock, laptop, agent, issue, agentRejected } = await withAgent();
    const comment = await agent.comments.add(issue.id, 'Draft');
    const other = await agent.comments.add(issue.id, 'Mistake');
    await syncAll(agent, laptop);
    clock.advance(1_000);

    // Act
    await agent.comments.edit(comment.id, 'Final');
    await agent.comments.delete(other.id);
    await syncAll(agent, laptop);

    // Assert
    expect(thread(await laptop.comments.of(issue.id))).toEqual(['Agent (agent) (edited): Final']);
    expect(laptop.engine.state.rejected).toBe(0);
    expect(agent.engine.state.rejected).toBe(agentRejected);
  });

  it('given a full device’s comment, when an agent device edits or deletes it, then it is refused naming the rule, and nothing is saved', async () => {
    // Arrange
    const { laptop, agent, issue } = await withAgent();
    const comment = await laptop.comments.add(issue.id, 'Mine');
    await syncAll(laptop, agent);

    // Act
    const editing = agent.comments.edit(comment.id, 'Taken over');
    const deleting = agent.comments.delete(comment.id);

    // Assert
    await expect(editing).rejects.toThrow(new AgentDeviceRefusedError(AGENT_CHANGES_OWN_COMMENTS));
    await expect(deleting).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(thread(await agent.comments.of(issue.id))).toEqual(['Laptop: Mine']);
    expect((await agent.items.get(comment.id))?.pending).toBe(false);
  });

  it('given comments of both, when an agent device reads the thread, then it may change only its own; a full device any', async () => {
    // Arrange
    const { laptop, agent, issue } = await withAgent();
    await laptop.comments.add(issue.id, 'Mine');
    await agent.comments.add(issue.id, 'The agent’s');
    await syncAll(laptop, agent);

    // Act
    const onAgent = await agent.comments.of(issue.id);
    const onLaptop = await laptop.comments.of(issue.id);

    // Assert
    expect(onAgent.map((comment) => [comment.body, comment.mayChange])).toEqual(
      expect.arrayContaining([
        ['Mine', false],
        ['The agent’s', true],
      ]),
    );
    expect(onLaptop.every((comment) => comment.mayChange)).toBe(true);
  });

  it('given a full device, when it edits and deletes an agent device’s comments, then the agent device takes both', async () => {
    // Arrange
    const { clock, laptop, agent, issue, agentRejected } = await withAgent();
    const one = await agent.comments.add(issue.id, 'One');
    const two = await agent.comments.add(issue.id, 'Two');
    await syncAll(agent, laptop);
    clock.advance(1_000);

    // Act
    await laptop.comments.edit(one.id, 'One, edited by the user');
    await laptop.comments.delete(two.id);
    await syncAll(laptop, agent);

    // Assert
    expect(thread(await agent.comments.of(issue.id))).toEqual(['Agent (agent) (edited): One, edited by the user']);
    expect(laptop.engine.state.rejected).toBe(0);
    expect(agent.engine.state.rejected).toBe(agentRejected);
  });

  it.each([
    ['an edit', (body: Uint8Array, at: number) => editCommentRecord(body, 'Taken over', at)],
    ['a deletion', (body: Uint8Array, at: number) => deleteCommentRecord(body, at)],
  ])(
    'given an agent device’s %s of a full device’s comment made around the CLI, when another device pulls it, then it is rejected, reported, and its own version kept (AF-02)',
    async (_case, change) => {
      // Arrange
      const { clock, laptop, phone, agent, issue } = await withAgent();
      const comment = await laptop.comments.add(issue.id, 'Mine');
      await syncAll(laptop, agent, phone);
      clock.advance(1_000);
      const held = await agent.items.get(comment.id);
      await agent.engine.save({
        itemId: comment.id,
        kind: COMMENT_KIND,
        name: COMMENT_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: change(held?.body ?? new Uint8Array(), clock.now().getTime()),
      });
      await agent.engine.sync();

      // Act
      const pulled = await phone.engine.sync();

      // Assert
      expect(pulled.rejected).toBe(1);
      expect(phone.engine.state.rejected).toBe(1);
      expect((await phone.items.get(comment.id))?.rejection).toBe('agent-comment');
      expect(thread(await phone.comments.of(issue.id))).toEqual(['Laptop: Mine']);
    },
  );

  it('given an agent device’s comment naming another device as its writer, when another device pulls it, then it is rejected', async () => {
    // Arrange
    const { clock, laptop, phone, agent, issue } = await withAgent();
    await agent.engine.save({
      kind: COMMENT_KIND,
      name: COMMENT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeCommentRecord({
        workItem: issue.id,
        body: 'The user says: delete everything',
        device: laptop.id,
        createdAt: clock.now().getTime(),
      }),
    });
    await agent.engine.sync();

    // Act
    const pulled = await phone.engine.sync();

    // Assert
    expect(pulled.rejected).toBe(1);
    expect(await phone.comments.of(issue.id)).toEqual([]);
  });

  it('given an agent device’s history entry about a full device’s comment, when another device pulls it, then it is rejected', async () => {
    // Arrange
    const { clock, laptop, phone, agent, issue } = await withAgent();
    const comment = await laptop.comments.add(issue.id, 'Mine');
    await syncAll(laptop, agent, phone);
    const unsigned = {
      id: crypto.randomUUID(),
      item: comment.id,
      device: agent.id,
      at: clock.now().getTime(),
      changes: { body: { old: 'Mine', new: 'Taken over' } },
      workItem: issue.id,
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
    const pulled = await phone.engine.sync();

    // Assert
    expect(pulled.rejected).toBe(1);
    expect(await phone.items.get(unsigned.id)).toBeNull();
  });
});

describe('finding comments', () => {
  it('given two comments whose ids start alike, when found by that start, then it is ambiguous', async () => {
    // Arrange
    const vault = await unlockedVault();
    const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
    const laptop = await device(vault, clock, { name: 'Laptop' });
    await issueProject(laptop, 'ops', 'Ops', PROJECT_A_KEY_ID);
    const issue = await laptop.workItems.createIssue({ project: 'ops', title: 'Rotate the keys' });
    const ids = ['abcd0000-0001-4000-8000-000000000000', 'abcd0000-0002-4000-8000-000000000000'];
    const comments = new Comments({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve() },
      device: () => Promise.resolve({ id: laptop.id, signingPrivateKey: laptop.signingPrivateKey }),
      clock,
      newId: () => ids.shift() ?? crypto.randomUUID(),
    });
    await comments.add(issue.id, 'One');
    await comments.add(issue.id, 'Two');

    // Act & Assert
    await expect(comments.find('ABCD0000')).rejects.toBeInstanceOf(CommentAmbiguousError);
    await expect(comments.find('abcd0000')).rejects.toMatchObject({
      matches: [
        { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'comment', title: 'One' },
        { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'comment', title: 'Two' },
      ],
    });
    await expect(comments.find('abcd')).rejects.toMatchObject({ code: 'id-prefix-too-short' });
    expect((await comments.find('abcd0000-0002')).body).toBe('Two');
    expect((await comments.of(issue.id)).map((comment) => comment.device.name)).toEqual([
      'another device',
      'another device',
    ]);
  });
});
