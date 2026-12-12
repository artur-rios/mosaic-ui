import {
  AgentKeyStore,
  BOARD_COLUMN_KIND,
  DeviceSessionStore,
  ISSUE_COUNTER_KIND,
  loadOrCreateDeviceKeys,
  PROJECT_KIND,
  RemoteUnavailableError,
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
  closeIssue,
  createIssue,
  formatIssueShown,
  formatIssueState,
  reopenIssue,
  showIssue,
  type CreateIssueOptions,
} from './issue';
import { createProject, makeInbox } from './project';
import { openSync } from './sync';
import { completeTask, createTask, formatTaskMoved, formatTasks, listTasks, moveTask, reopenTask } from './task';

// UC-63 in the CLI (FR-CL-02, FR-CL-03): `mosaic issue close <issue>` closes an issue as completed, or as not planned
// with --not-planned, to the end of its board's last column, and changes the reason of one closed already; `mosaic
// issue reopen <issue>` reopens it to the end of the first column (FR-IS-04, FR-IS-05). Each syncs once, then uploads.
// `mosaic task done`, `reopen` and `move` given an issue close it as completed and reopen it, as moves do (AF-01,
// AF-02), said of the issue. `issue show` and `task list` say its state and reason. An agent device closes and reopens
// its projects' issues.

const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: id,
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

/** A device of `vault`: a session, the vault's keys (or an agent's, of PROJECT_A_KEY_ID), its records and folders. */
async function deviceOf(vault: UnlockedVault, { agent = false }: { agent?: boolean } = {}) {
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
  vault.remote.addDevice(listed(id, keys.signingPublicKey, agent));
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

function issue(options: Partial<CreateIssueOptions> = {}): CreateIssueOptions {
  return { project: 'app', title: 'Fix the login', draft: false, input: false, ...options };
}

/** A full CLI of a vault holding the Inbox and the issue project Mosaic app (`app`), with app#1 Fix the login. */
async function withIssue(vault: UnlockedVault) {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });
  const made = await createIssue(cli.services, quiet, issue());
  return { ...cli, issueId: made.workItem.id };
}

async function codeOf(promise: Promise<unknown>): Promise<{ code: unknown; exit: number }> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  const code = (error as { code?: unknown }).code;
  return { code, exit: exitCodeFor(typeof code === 'string' ? code : '') };
}

describe('mosaic issue close (UC-63 steps 1 and 2, AF-01, FR-IS-04)', () => {
  it('given an open issue, when it is closed by its reference, then it is closed as completed at the end of the last column, uploaded, and said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);

    // Act
    const report = await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: false });

    // Assert
    expect(report).toMatchObject({
      issue: { reference: 'app#1', done: true, closeReason: 'Completed', column: { name: 'Closed' } },
      action: 'closed',
      changed: true,
      from: { column: { name: 'To do' }, closeReason: null },
      synced: true,
    });
    expect(formatIssueState(report)).toBe('Closed issue app#1 as completed, in Closed, and uploaded it.');
  });

  it('given an open issue, when it is closed with --not-planned, then it is closed as not planned', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);

    // Act
    const report = await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: true });

    // Assert
    expect(report.issue).toMatchObject({ done: true, closeReason: 'NotPlanned' });
    expect(formatIssueState(report)).toBe('Closed issue app#1 as not planned, in Closed, and uploaded it.');
  });

  it('given a closed issue, when it is closed with the other reason, then its reason changes in its place; with its own, nothing changes, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);
    const closed = await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: false });

    // Act
    const changed = await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: true });
    const same = await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: true });

    // Assert
    expect(changed).toMatchObject({
      issue: { closeReason: 'NotPlanned', column: { name: 'Closed' }, position: closed.issue.position },
      changed: true,
      from: { closeReason: 'Completed' },
    });
    expect(formatIssueState(changed)).toBe(
      'Issue app#1 is closed as not planned now, no longer as completed, and uploaded it.',
    );
    expect(same).toMatchObject({ changed: false, issue: { closeReason: 'NotPlanned' } });
    expect(formatIssueState(same)).toBe('Issue app#1 is closed as not planned already, in Closed.');
  });

  it('given a closed issue, when it is shown and listed, then each says its state and reason', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);
    await createIssue(cli.services, quiet, issue({ title: 'Add dark mode' }));
    await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: true });

    // Act
    const shown = await showIssue(cli.services, quiet, { issue: 'app#1' });
    const open = await showIssue(cli.services, quiet, { issue: 'app#2' });
    const list = await listTasks(cli.services, quiet, { project: 'app' });

    // Assert
    expect(formatIssueShown(shown)).toContain('Fix the login\nIssue app#1\nClosed — not planned\n');
    expect(formatIssueShown(open)).toContain('Add dark mode\nIssue app#2\nOpen\n');
    expect(list.tasks.map((each) => [each.reference, each.done, each.closeReason])).toEqual([
      ['app#2', false, null],
      ['app#1', true, 'NotPlanned'],
    ]);
    const lines = formatTasks(list).split('\n');
    expect(lines[0]).toMatch(/app#2 Add dark mode$/u);
    expect(lines[1]).toMatch(/app#1 Fix the login \(closed — not planned\)$/u);
  });

  it('given a task, when it is closed as an issue, then there is no such issue, exit 2', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);
    const task = await createTask(cli.services, quiet, { title: 'Paint the hall', input: false });

    // Act
    const failed = await codeOf(closeIssue(cli.services, quiet, { issue: task.task.id, notPlanned: false }));
    const missing = await codeOf(reopenIssue(cli.services, quiet, { issue: 'app#9' }));

    // Assert
    expect(failed).toEqual({ code: 'issue-not-found', exit: 2 });
    expect(missing).toEqual({ code: 'issue-not-found', exit: 2 });
  });

  it('given the server unreachable, when an issue is closed, then it is closed here and a warning says it waits', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);
    const unreachable = vi.spyOn(vault.remote, 'listChanges').mockRejectedValue(new RemoteUnavailableError());
    const warnings: string[] = [];

    // Act
    const report = await closeIssue(cli.services, (code) => warnings.push(code), { issue: 'app#1', notPlanned: false });
    unreachable.mockRestore();

    // Assert
    expect(report).toMatchObject({ issue: { done: true, closeReason: 'Completed' }, synced: false });
    expect(warnings).toContain('sync-pending');
    expect(formatIssueState(report)).toBe('Closed issue app#1 as completed, in Closed.');
  });
});

describe('mosaic issue reopen (UC-63 step 3, FR-IS-05)', () => {
  it('given a closed issue, when it is reopened, then it is at the end of the first column, open, without a reason, its reference kept; reopened again, nothing changes', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);
    await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: true });

    // Act
    const report = await reopenIssue(cli.services, quiet, { issue: 'app#1' });
    const again = await reopenIssue(cli.services, quiet, { issue: 'app#1' });

    // Assert
    expect(report).toMatchObject({
      issue: { reference: 'app#1', done: false, closeReason: null, column: { name: 'To do' } },
      action: 'reopened',
      changed: true,
      from: { column: { name: 'Closed' }, closeReason: 'NotPlanned' },
      synced: true,
    });
    expect(formatIssueState(report)).toBe('Reopened issue app#1, in To do, and uploaded it.');
    expect(again.changed).toBe(false);
    expect(formatIssueState(again)).toBe('Issue app#1 is open already, in To do.');
  });
});

describe('mosaic task done, reopen and move given an issue (UC-63 AF-01, AF-02, UC-34)', () => {
  it('given an open issue, when it is marked done as a task, then it is closed as completed, said of the issue; reopened, it is open again', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);

    // Act
    const done = await completeTask(cli.services, quiet, { task: cli.issueId });
    const reopened = await reopenTask(cli.services, quiet, { task: cli.issueId });

    // Assert
    expect(done.task).toMatchObject({ reference: 'app#1', done: true, closeReason: 'Completed' });
    expect(formatTaskMoved(done)).toBe('Closed issue app#1 as completed, in Closed, and uploaded it.');
    expect(reopened.task).toMatchObject({ done: false, closeReason: null });
    expect(formatTaskMoved(reopened)).toBe('Reopened issue app#1, in To do, and uploaded it.');
  });

  it('given an open issue, when it is moved into the last column and out, then it closes as completed and reopens where it lands, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);

    // Act
    const closed = await moveTask(cli.services, quiet, { task: cli.issueId, column: 'closed' });
    const out = await moveTask(cli.services, quiet, { task: cli.issueId, column: 'Doing' });

    // Assert
    expect(closed.task).toMatchObject({ done: true, closeReason: 'Completed' });
    expect(formatTaskMoved(closed)).toBe(
      'Moved issue app#1 to Closed, place 1 of 1: it is closed as completed, and uploaded it.',
    );
    expect(out.task).toMatchObject({ done: false, closeReason: null, column: { name: 'Doing' } });
    expect(formatTaskMoved(out)).toBe('Moved issue app#1 to Doing, place 1 of 1: it is open again, and uploaded it.');
  });

  it('given an issue closed as not planned, when it is marked done as a task, then it stays closed as not planned, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssue(vault);
    await closeIssue(cli.services, quiet, { issue: 'app#1', notPlanned: true });

    // Act
    const done = await completeTask(cli.services, quiet, { task: cli.issueId });

    // Assert
    expect(done).toMatchObject({ changed: false, task: { closeReason: 'NotPlanned' } });
    expect(formatTaskMoved(done)).toBe('Issue app#1 is closed already, as not planned, in Closed.');
  });
});

describe('mosaic issue close and reopen on an agent device (UC-63 actors, §7)', () => {
  it('given an agent device, when it closes an issue of its project as not planned and reopens it, then each is uploaded and the full device shows it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const full = await deviceOf(vault);
    const opened = await openSync(full.services, quiet);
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
    await createIssue(full.services, quiet, issue());
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const closed = await closeIssue(agent.services, quiet, { issue: 'app#1', notPlanned: true });
    const onFull = await showIssue(full.services, quiet, { issue: 'app#1' });
    const reopened = await reopenIssue(agent.services, quiet, { issue: 'app#1' });
    const reopenedOnFull = await showIssue(full.services, quiet, { issue: 'app#1' });

    // Assert
    expect(closed).toMatchObject({ issue: { closeReason: 'NotPlanned' }, synced: true });
    expect(onFull.issue).toMatchObject({ done: true, closeReason: 'NotPlanned', column: { name: 'Closed' } });
    expect(reopened).toMatchObject({ issue: { done: false, closeReason: null }, synced: true });
    expect(reopenedOnFull.issue).toMatchObject({ done: false, closeReason: null, column: { name: 'To do' } });
  });
});
