import {
  AgentKeyStore,
  BOARD_COLUMN_KIND,
  DeviceSessionStore,
  ISSUE_COUNTER_KIND,
  loadOrCreateDeviceKeys,
  PROJECT_KIND,
  SessionEndedError,
  VaultKeyStore,
  writeBoardColumnRecord,
  writeIssueCounterRecord,
  writeProjectRecord,
  type AccountDevice,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemorySecureStorage,
  MemoryVaultStore,
  PROJECT_A_KEY_ID,
  unlockedVault,
  type UnlockedVault,
} from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import {
  deviceHistory,
  formatDeviceHistory,
  formatHistoryUndone,
  formatItemHistory,
  itemHistory,
  undoHistory,
} from './history';
import { createIssue, editIssue, showIssue } from './issue';
import { addComment, deleteComment, listComments } from './issue-comment';
import { createMilestone, editMilestone } from './milestone';
import { openSync } from './sync';

// UC-69 in the CLI (FR-HI-02 to FR-HI-04, FR-CL-02, FR-CL-03): `mosaic history task|issue|milestone|project|view` lists
// an item's history, newest first, with each entry's id; `mosaic history device` a device's changes, each naming its
// item; `mosaic history undo <entry-id>` undoes one on a full device, refusing a field changed since unless --anyway
// (AF-01, exit 8), writing a deleted comment back (AF-02), and refusing an agent device, exit 8 (AF-04).

const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, name: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name,
    platform: 'Linux',
    client: 'Cli',
    kind: agent ? 'Agent' : 'Full',
    projects: agent ? [PROJECT_A_KEY_ID] : null,
    signedInAt: new Date('2026-12-12T10:00:00Z'),
    lastActiveAt: new Date('2026-12-12T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A CLI of `vault` named `name`: a session, the vault's keys (or an agent's, of PROJECT_A_KEY_ID), its records. */
async function cliOf(vault: UnlockedVault, name: string, { agent = false }: { agent?: boolean } = {}) {
  const id = crypto.randomUUID();
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (agent) {
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID);
    if (key === undefined) {
      throw new Error('no project key');
    }
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  vault.remote.addDevice(listed(id, name, keys.signingPublicKey, agent));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const services = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  return { id, services };
}

const quiet = () => undefined;

/** A laptop holding the issue project Mosaic app (`app`) under PROJECT_A_KEY_ID with app#1 Fix the login, uploaded. */
async function withIssue() {
  const vault = await unlockedVault();
  const laptop = await cliOf(vault, 'Laptop');
  const opened = await openSync(laptop.services, quiet);
  const project = await opened.engine.save({
    kind: PROJECT_KIND,
    name: PROJECT_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeProjectRecord(
      { kind: 'Issue', name: 'Mosaic app', key: 'app', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
      1,
    ),
  });
  for (const [position, name] of ['To do', 'Closed'].entries()) {
    await opened.engine.save({
      kind: BOARD_COLUMN_KIND,
      name: BOARD_COLUMN_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeBoardColumnRecord({ project: project.itemId, name, position }, 1),
    });
  }
  await opened.engine.save({
    kind: ISSUE_COUNTER_KIND,
    name: ISSUE_COUNTER_KIND,
    contentKeyId: PROJECT_A_KEY_ID,
    body: writeIssueCounterRecord({ project: project.itemId, nextNumber: 1 }, 1),
  });
  await opened.engine.sync();
  opened.close();
  await createIssue(laptop.services, quiet, { project: 'app', title: 'Fix the login', draft: false, input: false });
  return { vault, laptop };
}

async function codeOf(promise: Promise<unknown>): Promise<{ code: unknown; message: unknown; exit: number }> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  const { code, message } = error as { code?: unknown; message?: unknown };
  return { code, message, exit: exitCodeFor(typeof code === 'string' ? code : '') };
}

/** Lets the clock move on, so two changes in a row are told apart by their time. */
async function tick() {
  await new Promise((resolve) => setTimeout(resolve, 5));
}

describe('mosaic history (UC-69 step 1, FR-HI-02, FR-HI-03)', () => {
  it("given an issue edited and commented on, when its history is listed, then its entries and its comments' come newest first, with their ids", async () => {
    // Arrange
    const { laptop } = await withIssue();
    await tick();
    await editIssue(laptop.services, quiet, { issue: 'app#1', title: 'Fix the login page', input: false });
    await tick();
    const comment = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'It fails on Safari.' });

    // Act
    const report = await itemHistory(laptop.services, quiet, { subject: { kind: 'issue', task: 'app#1' } });

    // Assert
    expect(report.item).toMatchObject({ kind: 'issue', name: 'Fix the login page', reference: 'app#1', exists: true });
    expect(report.more).toBe(false);
    expect(report.entries.map((entry) => [entry.action, entry.comment?.id ?? null])).toEqual([
      ['created', comment.comment.id],
      ['changed', null],
      ['created', null],
    ]);
    const [, edit] = report.entries;
    expect(edit?.changes).toEqual([
      { field: 'title', label: 'Title', old: 'Fix the login', new: 'Fix the login page' },
    ]);
    expect(edit?.device).toEqual({ id: laptop.id, name: 'Laptop', agent: false, removed: false, current: true });
    const text = formatItemHistory(report);
    expect(text).toContain('The history of issue app#1 "Fix the login page", newest first:');
    expect(text).toContain(`${edit?.id.slice(0, 8) ?? ''}  `);
    expect(text).toContain('Laptop, this device: Changed');
    expect(text).toContain('    Title: Fix the login → Fix the login page');
    expect(text).toContain(`Created comment ${comment.comment.id.slice(0, 8)} "It fails on Safari."`);
  });

  it("given a milestone and the project's board view, when each one's history is listed, then it is addressed as its own commands address it", async () => {
    // Arrange
    const { laptop } = await withIssue();
    await createMilestone(laptop.services, quiet, { project: 'app', title: 'Beta' });
    await tick();
    await editMilestone(laptop.services, quiet, { project: 'app', milestone: 'beta', title: 'Beta 1' });

    // Act
    const milestone = await itemHistory(laptop.services, quiet, {
      subject: { kind: 'milestone', project: 'app', milestone: 'Beta 1' },
    });
    const project = await itemHistory(laptop.services, quiet, { subject: { kind: 'project', project: 'app' } });
    const limited = await itemHistory(laptop.services, quiet, {
      subject: { kind: 'milestone', project: 'app', milestone: 'Beta 1' },
      limit: '1',
    });

    // Assert
    expect(milestone.entries.map((entry) => entry.action)).toEqual(['changed', 'created']);
    expect(project.item).toMatchObject({ kind: 'project', name: 'Mosaic app' });
    expect(limited.entries).toHaveLength(1);
    expect(limited.more).toBe(true);
    expect(formatItemHistory(limited)).toContain('Older changes are kept: pass --limit 51 to see more.');
    expect(
      await codeOf(itemHistory(laptop.services, quiet, { subject: { kind: 'task', task: 'x' }, limit: '0' })),
    ).toMatchObject({ exit: 2 });
  });

  it("given an agent device's changes, when a full device lists that device's changes by name, then each names its item, marked as an agent's", async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const agent = await cliOf(vault, 'Build agent', { agent: true });
    await editIssue(agent.services, quiet, { issue: 'app#1', title: 'Fix the login now', input: false });

    // Act
    const report = await deviceHistory(laptop.services, quiet, { device: 'build AGENT' });
    const byId = await deviceHistory(laptop.services, quiet, { device: agent.id.slice(0, 8) });
    const unknown = await codeOf(deviceHistory(laptop.services, quiet, { device: 'Toaster' }));

    // Assert
    expect(report.device).toMatchObject({ id: agent.id, name: 'Build agent', agent: true });
    expect(report.entries.map((entry) => [entry.item.reference, entry.action])).toEqual([['app#1', 'changed']]);
    expect(byId.entries.map((entry) => entry.id)).toEqual(report.entries.map((entry) => entry.id));
    expect(formatDeviceHistory(report)).toContain(
      'Build agent (agent device): Changed issue app#1 "Fix the login now"',
    );
    expect(unknown).toMatchObject({ code: 'history-device-not-found', exit: 2 });
  });

  it("given an agent device, when it lists its projects' history, then it reads it", async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    await editIssue(laptop.services, quiet, { issue: 'app#1', title: 'Fix the login now', input: false });
    const agent = await cliOf(vault, 'Build agent', { agent: true });

    // Act
    const report = await itemHistory(agent.services, quiet, { subject: { kind: 'issue', task: 'app#1' } });

    // Assert
    expect(report.entries.map((entry) => [entry.action, entry.device.name])).toEqual([
      ['changed', 'Laptop'],
      ['created', 'Laptop'],
    ]);
  });
});

describe('mosaic history undo (UC-69 steps 2 and 3, FR-HI-04)', () => {
  it('given an edit, when it is undone by the start of its id, then the issue is as before on every device, and the undo names it', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const phone = await cliOf(vault, 'Phone');
    await tick();
    await editIssue(laptop.services, quiet, { issue: 'app#1', title: 'Fix the login page', input: false });
    const [edit] = (await itemHistory(laptop.services, quiet, { subject: { kind: 'issue', task: 'app#1' } })).entries;

    // Act
    const report = await undoHistory(laptop.services, quiet, { entry: edit?.id.slice(0, 8) ?? '', input: false });

    // Assert
    expect(report.synced).toBe(true);
    expect(report.undone.id).toBe(edit?.id);
    expect(report.undone.undoneBy?.device.name).toBe('Laptop');
    expect(formatHistoryUndone(report)).toBe(
      `Undid change ${edit?.id.slice(0, 8) ?? ''} of issue app#1 "Fix the login" (change ${report.undone.undoneBy?.id.slice(0, 8) ?? ''}), and uploaded it.`,
    );
    expect((await showIssue(phone.services, quiet, { issue: 'app#1' })).issue.title).toBe('Fix the login');
    const [undo] = (await itemHistory(phone.services, quiet, { subject: { kind: 'issue', task: 'app#1' } })).entries;
    expect(undo?.undoes).toBe(edit?.id);
  });

  it('given a field changed since, when the change is undone, then it is refused naming the field, exit 8, and --anyway restores it (AF-01)', async () => {
    // Arrange
    const { laptop } = await withIssue();
    await tick();
    await editIssue(laptop.services, quiet, { issue: 'app#1', title: 'Fix the login page', input: false });
    const [edit] = (await itemHistory(laptop.services, quiet, { subject: { kind: 'issue', task: 'app#1' } })).entries;
    await tick();
    await editIssue(laptop.services, quiet, { issue: 'app#1', title: 'Fix the whole login', input: false });

    // Act
    const refused = await codeOf(undoHistory(laptop.services, quiet, { entry: edit?.id ?? '', input: false }));
    const title = (await showIssue(laptop.services, quiet, { issue: 'app#1' })).issue.title;
    await undoHistory(laptop.services, quiet, { entry: edit?.id ?? '', anyway: true, input: false });

    // Assert
    expect(refused).toEqual({
      code: 'history-changed-since',
      message:
        'Changed since this change: Title (now "Fix the whole login", restored "Fix the login"). Pass --anyway to restore it too.',
      exit: 8,
    });
    expect(title).toBe('Fix the whole login');
    expect((await showIssue(laptop.services, quiet, { issue: 'app#1' })).issue.title).toBe('Fix the login');
  });

  it('given an agent device, when it undoes a change, then it is refused naming the rule, exit 8, and nothing changes (AF-04)', async () => {
    // Arrange
    const { vault, laptop } = await withIssue();
    const agent = await cliOf(vault, 'Build agent', { agent: true });
    await editIssue(agent.services, quiet, { issue: 'app#1', title: 'Fix the login now', input: false });
    const [edit] = (await itemHistory(agent.services, quiet, { subject: { kind: 'issue', task: 'app#1' } })).entries;

    // Act
    const refused = await codeOf(undoHistory(agent.services, quiet, { entry: edit?.id ?? '', input: false }));

    // Assert
    expect(refused).toEqual({
      code: 'agent-device-refused',
      message: 'An agent device cannot undo changes from the history. Use a full device.',
      exit: 8,
    });
    expect((await showIssue(laptop.services, quiet, { issue: 'app#1' })).issue.title).toBe('Fix the login now');
  });

  it("given an issue's creation, when it is undone, then it asks to confirm, --yes deletes it to the Trash, and undoing that restores it", async () => {
    // Arrange
    const { laptop } = await withIssue();
    const [created] = (await itemHistory(laptop.services, quiet, { subject: { kind: 'issue', task: 'app#1' } }))
      .entries;

    // Act
    const unconfirmed = await codeOf(undoHistory(laptop.services, quiet, { entry: created?.id ?? '', input: false }));
    const deleted = await undoHistory(laptop.services, quiet, { entry: created?.id ?? '', yes: true, input: false });
    const gone = await codeOf(showIssue(laptop.services, quiet, { issue: 'app#1' }));
    const deletion = deleted.undone.undoneBy?.id ?? '';
    await tick();
    await undoHistory(laptop.services, quiet, { entry: deletion, input: false });

    // Assert
    expect(unconfirmed).toMatchObject({ code: 'usage', exit: 2 });
    expect(created?.undoing).toBe('deletes');
    expect(gone).toMatchObject({ exit: 2 });
    expect((await showIssue(laptop.services, quiet, { issue: 'app#1' })).issue.title).toBe('Fix the login');
  });

  it('given a deleted comment, when its deletion is undone, then it is back in the thread (AF-02)', async () => {
    // Arrange
    const { laptop } = await withIssue();
    const comment = await addComment(laptop.services, quiet, { issue: 'app#1', body: 'It fails on Safari.' });
    await tick();
    await deleteComment(laptop.services, quiet, { comment: comment.comment.id, yes: true, input: false });
    const [deletion] = (await itemHistory(laptop.services, quiet, { subject: { kind: 'issue', task: 'app#1' } }))
      .entries;

    // Act
    await undoHistory(laptop.services, quiet, { entry: deletion?.id ?? '', input: false });

    // Assert
    expect(deletion).toMatchObject({ action: 'deleted', undoing: 'restores', comment: { id: comment.comment.id } });
    expect((await listComments(laptop.services, quiet, { issue: 'app#1' })).comments.map((each) => each.body)).toEqual([
      'It fails on Safari.',
    ]);
  });

  it('given an id no entry has, or one several start with, when it is undone, then it is a usage error', async () => {
    // Arrange
    const { laptop } = await withIssue();

    // Act
    const none = await codeOf(undoHistory(laptop.services, quiet, { entry: 'zzzzzzzz', input: false }));
    const many = await codeOf(undoHistory(laptop.services, quiet, { entry: '', input: false }));

    // Assert
    expect(none).toMatchObject({ code: 'history-entry-not-found', exit: 2 });
    expect(many).toMatchObject({ code: 'history-entry-not-found', exit: 2 });
  });
});
