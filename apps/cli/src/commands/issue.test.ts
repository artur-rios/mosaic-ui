import {
  AgentKeyStore,
  BOARD_COLUMN_KIND,
  DeviceSessionStore,
  ISSUE_COUNTER_KIND,
  loadOrCreateDeviceKeys,
  PROJECT_KIND,
  readIssueCounterRecord,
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
import { createIssue, formatIssueCreated, type CreateIssueOptions } from './issue';
import { createProject, makeInbox } from './project';
import { openSync } from './sync';
import { formatTasks, formatTaskShown, listTasks, showTask } from './task';

// UC-61 in the CLI (FR-CL-08): `mosaic issue create <project-key> --title …` creates an issue in an issue project, then
// syncs, which numbers it, and reports it as `app#12`. Offline it fails and creates nothing (AF-05, exit 6), unless
// --draft, which keeps the draft, numbered at the next sync. A normal project gets a task instead, said so (AF-06).
// Refusals are usage errors (AF-01, AF-02). An agent device creates issues in its projects.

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

/** A full CLI of a vault holding the Inbox, a normal project Home (`home`) and an issue project Mosaic app (`app`). */
async function withProjects(vault: UnlockedVault) {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });
  return cli;
}

function issue(options: Partial<CreateIssueOptions> = {}): CreateIssueOptions {
  return { project: 'app', title: 'Fix the login', draft: false, input: false, ...options };
}

/** Fails every request to the remote as unreachable, until restored. */
function offline(vault: UnlockedVault) {
  return vi.spyOn(vault.remote, 'listChanges').mockRejectedValue(new RemoteUnavailableError());
}

async function codeOf(promise: Promise<unknown>): Promise<{ code: unknown; exit: number }> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  const code = (error as { code?: unknown }).code;
  return { code, exit: exitCodeFor(typeof code === 'string' ? code : '') };
}

describe('mosaic issue create (UC-61, FR-CL-08)', () => {
  it('given every option, when an issue is created, then it is synced, numbered and reported as app#1', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    const warnings: string[] = [];

    // Act
    const report = await createIssue(
      cli.services,
      (code) => warnings.push(code),
      issue({
        description: 'Since **12.3**',
        start: '2026-12-12',
        due: '2026-12-20',
        labels: ['bug', 'Auth', 'BUG'],
        estimate: '3',
        subtasks: ['Reproduce', 'Fix'],
      }),
    );

    // Assert
    expect(warnings).toEqual([]);
    expect(report).toMatchObject({ created: 'issue', draft: false, synced: true });
    expect(report.workItem).toMatchObject({
      kind: 'Issue',
      number: 1,
      reference: 'app#1',
      project: { key: 'app', name: 'Mosaic app' },
      column: { name: 'To do' },
      title: 'Fix the login',
      description: 'Since **12.3**',
      startDate: '2026-12-12',
      dueDate: '2026-12-20',
      dueTime: null,
      tags: ['Auth', 'bug'],
      estimate: 3,
      subtasks: [
        { text: 'Reproduce', done: false },
        { text: 'Fix', done: false },
      ],
    });
    expect(formatIssueCreated(report)).toBe('Created issue app#1 in Mosaic app, column To do, and uploaded it.');
  });

  it('given issues created on two CLIs, when each is created, then each takes the next number of the project', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    const other = await deviceOf(vault);

    // Act
    const first = await createIssue(cli.services, quiet, issue());
    const second = await createIssue(other.services, quiet, issue({ title: 'Add dark mode' }));
    const listed = await listTasks(cli.services, quiet, { project: 'app' });

    // Assert
    expect([first.workItem.reference, second.workItem.reference]).toEqual(['app#1', 'app#2']);
    expect(formatTasks(listed)).toContain('app#2 Add dark mode');
  });

  it('given the server unreachable, when an issue is created, then it fails as offline, exit 6, and creates nothing (AF-05)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    const unreachable = offline(vault);

    // Act
    const failed = await codeOf(createIssue(cli.services, quiet, issue()));

    // Assert
    expect(failed).toEqual({ code: 'remote-unavailable', exit: 6 });
    unreachable.mockRestore();
    expect((await listTasks(cli.services, quiet, { project: 'app' })).tasks).toEqual([]);
  });

  it('given the server unreachable and --draft, when an issue is created, then it is a draft with no number yet, numbered at the next sync (AF-05)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    const unreachable = offline(vault);
    const warnings: string[] = [];

    // Act
    const report = await createIssue(cli.services, (code) => warnings.push(code), issue({ draft: true }));
    const shownOffline = await showTask(cli.services, quiet, { task: report.workItem.id });
    unreachable.mockRestore();
    const shown = await showTask(cli.services, quiet, { task: report.workItem.id });

    // Assert
    expect(report).toMatchObject({ created: 'issue', draft: true, synced: false });
    expect(report.workItem).toMatchObject({ kind: 'Issue', number: null, reference: null });
    expect(warnings).toEqual(['projects-out-of-date', 'issue-draft']);
    expect(formatIssueCreated(report)).toBe(
      'Created the issue in Mosaic app (key app), column To do: Draft — no number yet.',
    );
    expect(formatTaskShown(shownOffline)).toContain('\nIssue Draft — no number yet\n');
    expect(shown.task.reference).toBe('app#1');
    expect(formatTaskShown(shown)).toContain('\nIssue app#1\n');
  });

  it('given the counter not readable on the server, when an issue is created without --draft, then it is not kept, exit 8; with --draft it is kept', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    const opened = await openSync(cli.services, quiet);
    const counters = await opened.items.ofKind(ISSUE_COUNTER_KIND);
    opened.close();
    const counterIds = new Set(counters.map((item) => item.itemId));
    const getItem = vault.remote.getItem.bind(vault.remote);
    vi.spyOn(vault.remote, 'getItem').mockImplementation((itemId) =>
      counterIds.has(itemId) ? Promise.resolve(null) : getItem(itemId),
    );

    // Act
    const failed = await codeOf(createIssue(cli.services, quiet, issue()));
    const kept = await createIssue(cli.services, quiet, issue({ title: 'Add dark mode', draft: true }));

    // Assert
    expect(failed).toEqual({ code: 'issue-not-numbered', exit: 8 });
    expect(kept).toMatchObject({ draft: true, workItem: { reference: null } });
    expect((await listTasks(cli.services, quiet, { project: 'app' })).tasks.map((each) => each.title)).toEqual([
      'Add dark mode',
    ]);
  });

  it('given a normal project, when an issue is created in it, then a task is created instead, and it says so (AF-06)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);

    // Act
    const report = await createIssue(cli.services, quiet, issue({ project: 'home', title: 'Paint the hall' }));

    // Assert
    expect(report).toMatchObject({ created: 'task', draft: false, synced: true });
    expect(report.workItem).toMatchObject({ kind: 'Task', number: null, reference: null, title: 'Paint the hall' });
    expect(formatIssueCreated(report)).toBe(
      'Home (key home) is a normal project, which holds tasks: created a task in column To do instead, and uploaded it.',
    );
  });

  it.each([
    ['an empty title (AF-01)', { title: ' ' }, 'task-title-required'],
    ['a title of 201 characters (AF-01)', { title: 'a'.repeat(201) }, 'task-title-too-long'],
    ['a start after the due date (AF-02)', { start: '2026-12-21', due: '2026-12-20' }, 'task-start-after-due'],
    ['a project not there', { project: 'web' }, 'project-not-found'],
  ])(
    'given %s, when an issue is created, then it is a usage error, exit 2, and nothing is created',
    async (_case, options, code) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withProjects(vault);

      // Act
      const failed = await codeOf(createIssue(cli.services, quiet, issue(options)));

      // Assert
      expect(failed).toEqual({ code, exit: 2 });
      expect((await listTasks(cli.services, quiet, { project: 'app' })).tasks).toEqual([]);
    },
  );

  it("given the project's counter taken past 1, when the counter is read again, then it holds the number after the issue's", async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);

    // Act
    await createIssue(cli.services, quiet, issue());
    await createIssue(cli.services, quiet, issue({ title: 'Add dark mode' }));
    const opened = await openSync(cli.services, quiet);
    const [counter] = await opened.items.ofKind(ISSUE_COUNTER_KIND);
    opened.close();

    // Assert
    expect(readIssueCounterRecord(counter?.body ?? new Uint8Array())?.nextNumber).toBe(3);
  });
});

describe('mosaic issue create on an agent device (UC-61 actors, §7)', () => {
  it('given an agent device given an issue project, when it creates an issue there, then it is numbered and uploaded', async () => {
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
      body: writeIssueCounterRecord({ project: project.itemId, nextNumber: 7 }, 1),
    });
    await opened.engine.sync();
    opened.close();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const report = await createIssue(agent.services, quiet, issue({ labels: ['ops'] }));
    const onFull = await listTasks(full.services, quiet, { project: 'app' });

    // Assert
    expect(report).toMatchObject({ created: 'issue', synced: true, workItem: { reference: 'app#7' } });
    expect(onFull.tasks.map((each) => each.reference)).toEqual(['app#7']);
  });

  it('given an agent device, when it links a note to an issue, then it is refused as an agent, exit 8', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const failed = await codeOf(createIssue(agent.services, quiet, issue({ notes: ['Plan'] })));

    // Assert
    expect(failed).toEqual({ code: 'agent-device-refused', exit: 8 });
  });
});
