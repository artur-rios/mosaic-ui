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
import {
  addIssueSubtask,
  closeIssue,
  createIssue,
  deleteIssue,
  formatIssueDeleted,
  formatIssues,
  listIssues,
  editIssue,
  formatIssueChanged,
  formatIssueCreated,
  formatIssueShown,
  formatIssueSubtaskChanged,
  setIssueSubtaskDone,
  showIssue,
  type CreateIssueOptions,
  type EditIssueOptions,
} from './issue';
import { createProject, deleteProject, makeInbox } from './project';
import { openSync } from './sync';
import { deleteTask, formatTasks, formatTaskShown, listTasks, showTask } from './task';
import { deleteFromTrash, formatTrash, formatTrashRestored, listTrash, restoreFromTrash } from './trash';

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

describe('mosaic issue list (FR-CL-02, UC-70)', () => {
  it('given open and closed issues in two issue projects and a task, when listed, then the open issues of every issue project come, each with its reference; --state picks closed or all; --project one project', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Web', key: 'web' });
    await createIssue(cli.services, quiet, issue({ title: 'Fix the login' }));
    await createIssue(cli.services, quiet, issue({ title: 'Add dark mode' }));
    await createIssue(cli.services, quiet, issue({ project: 'web', title: 'Speed up the page' }));
    await closeIssue(cli.services, quiet, { issue: 'app#2', notPlanned: false });

    // Act
    const open = await listIssues(cli.services, quiet, {});
    const closed = await listIssues(cli.services, quiet, { state: 'closed' });
    const all = await listIssues(cli.services, quiet, { project: 'app', state: 'all' });

    // Assert
    const references = (report: { issues: { reference: string | null }[] }) =>
      report.issues.map((each) => each.reference);
    expect(references(open)).toEqual(['app#1', 'web#1']);
    expect(references(closed)).toEqual(['app#2']);
    expect(references(all)).toEqual(['app#1', 'app#2']);
    expect(open.issues.every((each) => each.kind === 'Issue')).toBe(true);
    expect(formatIssues(open)).toMatch(/^app#1\s+To do\s+-\s+Fix the login\nweb#1 /u);
  });

  it.each([
    [{ state: 'shut' }, 'usage'],
    [{ project: 'home' }, 'issue-project-not-issue'],
    [{ project: 'nope' }, 'project-not-found'],
  ])('given %j, when listed, then it is refused (%s)', async (given, code) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);

    // Act
    const act = listIssues(cli.services, quiet, given);

    // Assert
    await expect(act).rejects.toMatchObject({ code });
  });

  it('given no issue, when listed as text, then it says how to create one', () => {
    // Act + Assert
    expect(formatIssues({ issues: [] })).toBe(
      'No issues: create one with `mosaic issue create <project> --title <title>`.',
    );
  });
});

describe('mosaic issue delete (UC-50, FR-CL-02, UC-70)', () => {
  it('given an issue, when deleted by its reference, then it goes to the Trash, is uploaded, and the list no longer has it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    await createIssue(cli.services, quiet, issue({ title: 'Fix the login' }));

    // Act
    const report = await deleteIssue(cli.services, quiet, { issue: 'app#1' });

    // Assert
    expect(report).toMatchObject({ issue: { reference: 'app#1', title: 'Fix the login' }, synced: true });
    expect(report.trashedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect((await listIssues(cli.services, quiet, { state: 'all' })).issues).toEqual([]);
    expect(formatIssueDeleted(report)).toBe('Moved issue app#1 to the Trash, and uploaded it.');
  });

  it('given a task, when deleted as an issue, then it is not found', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);

    // Act
    const act = deleteIssue(cli.services, quiet, { issue: 'home#1' });

    // Assert
    expect(await codeOf(act)).toEqual({ code: 'issue-not-found', exit: 2 });
  });

  it('given an agent device, when it deletes an issue, then it is refused naming the rule, exit 8', async () => {
    // Arrange
    const vault = await unlockedVault();
    await withProjects(vault);
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const act = deleteIssue(agent.services, quiet, { issue: 'app#1' });

    // Assert
    expect(await codeOf(act)).toEqual({ code: 'agent-device-refused', exit: 8 });
  });
});

describe('mosaic issue create and list on an agent device (UC-61 actors, §7, UC-70)', () => {
  it('given an agent device given an issue project, when it creates an issue there and lists them, then it is numbered, uploaded and listed', async () => {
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
    const onAgent = await listIssues(agent.services, quiet, { project: 'app' });

    // Assert
    expect(report).toMatchObject({ created: 'issue', synced: true, workItem: { reference: 'app#7' } });
    expect(onFull.tasks.map((each) => each.reference)).toEqual(['app#7']);
    expect(onAgent.issues.map((each) => each.reference)).toEqual(['app#7']);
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

function edit(options: Partial<EditIssueOptions> & { issue: string }): EditIssueOptions {
  return { input: false, ...options };
}

/** A full CLI of a vault holding the Inbox, Home, and the issue projects Mosaic app (`app`) and Mosaic web (`web`). */
async function withIssueProjects(vault: UnlockedVault) {
  const cli = await withProjects(vault);
  await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic web', key: 'web' });
  return cli;
}

describe('mosaic issue create --due-time (the owner’s decision of 2026-12-12, UC-62)', () => {
  it('given a due time, when an issue is created, then it keeps it; without a due date it is refused, exit 2', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);

    // Act
    const report = await createIssue(cli.services, quiet, issue({ due: '2026-12-20', dueTime: '18:00' }));
    const failed = await codeOf(createIssue(cli.services, quiet, issue({ dueTime: '18:00' })));

    // Assert
    expect(report.workItem).toMatchObject({ reference: 'app#1', dueDate: '2026-12-20', dueTime: '18:00' });
    expect(failed).toEqual({ code: 'task-due-date-required', exit: 2 });
  });
});

describe('mosaic issue show and edit (UC-62, FR-CL-02)', () => {
  it('given an issue, when it is edited by its reference, then only what is given changes, it is uploaded, and show prints it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    await createIssue(cli.services, quiet, issue({ labels: ['bug'], estimate: '2' }));

    // Act
    const report = await editIssue(
      cli.services,
      quiet,
      edit({ issue: 'app#1', title: 'Fix the login page', due: '2026-12-20', dueTime: '18:00', addLabels: ['ui'] }),
    );
    const shown = await showIssue(cli.services, quiet, { issue: 'app#1' });

    // Assert
    expect(report).toMatchObject({ movedFrom: null, synced: true });
    expect(report.issue).toMatchObject({
      reference: 'app#1',
      title: 'Fix the login page',
      dueDate: '2026-12-20',
      dueTime: '18:00',
      tags: ['bug', 'ui'],
      estimate: 2,
    });
    expect(formatIssueChanged(report)).toBe(
      'Changed issue app#1 in Mosaic app (key app), column To do, and uploaded it.',
    );
    expect(formatIssueShown(shown)).toContain('Fix the login page\nIssue app#1\n');
    expect(formatIssueShown(shown)).toContain('\nDue 2026-12-20 18:00\nLabels bug, ui\n');
  });

  it('given an issue, when it is moved to another issue project, then that sync numbers it there and the old reference is said, never given again', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssueProjects(vault);
    await createIssue(cli.services, quiet, issue());

    // Act
    const report = await editIssue(cli.services, quiet, edit({ issue: 'app#1', project: 'web' }));
    const next = await createIssue(cli.services, quiet, issue({ title: 'Add dark mode' }));
    const old = await codeOf(showIssue(cli.services, quiet, { issue: 'app#1' }));

    // Assert
    expect(report).toMatchObject({
      issue: { reference: 'web#1', project: { key: 'web' }, column: { name: 'To do' } },
      movedFrom: { key: 'app', reference: 'app#1' },
      synced: true,
    });
    expect(formatIssueChanged(report)).toBe(
      'Moved issue app#1 from Mosaic app (key app) to Mosaic web (key web), column To do: it is web#1 now, and uploaded it.',
    );
    expect(next.workItem.reference).toBe('app#2');
    expect(old).toEqual({ code: 'issue-not-found', exit: 2 });
  });

  it('given the server unreachable, when an issue is moved, then it is a draft there, said so, and numbered and uploaded at the next sync (NFR-14)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withIssueProjects(vault);
    const made = await createIssue(cli.services, quiet, issue());
    const other = await deviceOf(vault);
    await showIssue(other.services, quiet, { issue: 'app#1' });
    const unreachable = offline(vault);
    const warnings: string[] = [];

    // Act
    const report = await editIssue(
      cli.services,
      (code) => warnings.push(code),
      edit({ issue: 'app#1', project: 'web' }),
    );
    const elsewhere = await showIssue(other.services, quiet, { issue: 'app#1' });
    const draft = await showIssue(cli.services, quiet, { issue: made.workItem.id.slice(0, 8) });
    unreachable.mockRestore();
    const synced = await showIssue(cli.services, quiet, { issue: 'web#1' });

    // Assert
    expect(report).toMatchObject({
      issue: { reference: null, number: null, project: { key: 'web' } },
      movedFrom: { reference: 'app#1' },
      synced: false,
    });
    expect(warnings).toContain('sync-pending');
    expect(formatIssueChanged(report)).toBe(
      'Moved issue app#1 from Mosaic app (key app) to Mosaic web (key web), column To do: it is a draft there with no number yet, numbered and uploaded at the next sync (`mosaic sync`).',
    );
    expect(elsewhere.issue).toMatchObject({ reference: 'app#1', project: { key: 'app' } });
    expect(formatIssueShown(draft)).toContain('\nIssue Draft — no number yet\n');
    expect(synced.issue).toMatchObject({ id: made.workItem.id, reference: 'web#1' });
  });

  it("given a draft's id, when its subtasks are changed, then each change is said of the draft, and its sync numbers it", async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withProjects(vault);
    const unreachable = offline(vault);
    const made = await createIssue(cli.services, quiet, issue({ draft: true }));
    const id = made.workItem.id;

    // Act
    const added = await addIssueSubtask(cli.services, quiet, { issue: id, text: 'Reproduce' });
    unreachable.mockRestore();
    const checked = await setIssueSubtaskDone(cli.services, quiet, { issue: id, subtask: '1', done: true });

    // Assert
    expect(formatIssueSubtaskChanged(added)).toBe('Added subtask 1 to the issue (Draft — no number yet).');
    expect(checked).toMatchObject({ action: 'checked', issue: { reference: 'app#1' }, synced: true });
    expect(formatIssueSubtaskChanged(checked)).toBe('Ticked subtask 1 of issue app#1, and uploaded it.');
  });
});

describe('mosaic issue edit on an agent device (UC-62 AF-04, §7, FR-CL-12)', () => {
  it('given an agent device, when it edits an issue of its project, then it is uploaded; moved to a project it was not given, it is refused naming the rule, exit 8', async () => {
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
    await createProject(full.services, quiet, { kind: 'issue', name: 'Mosaic web', key: 'web' });
    await createIssue(full.services, quiet, issue());
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const edited = await editIssue(agent.services, quiet, edit({ issue: 'app#1', addLabels: ['ops'] }));
    const error: unknown = await editIssue(agent.services, quiet, edit({ issue: 'app#1', project: 'web' })).catch(
      (caught: unknown) => caught,
    );
    const linking = await codeOf(editIssue(agent.services, quiet, edit({ issue: 'app#1', links: ['Plan'] })));
    const onFull = await showIssue(full.services, quiet, { issue: 'app#1' });

    // Assert
    expect(edited).toMatchObject({ issue: { tags: ['ops'] }, synced: true });
    expect(error).toMatchObject({ code: 'agent-device-refused' });
    expect((error as Error).message).toContain('An agent device moves issues between its own projects only');
    expect(exitCodeFor('agent-device-refused')).toBe(8);
    expect(linking).toEqual({ code: 'agent-device-refused', exit: 8 });
    expect(onFull.issue).toMatchObject({ project: { key: 'app' }, tags: ['ops'] });
  });
});

describe('mosaic trash restore of an issue whose project is in the Trash or gone (UC-51 AF-04, AF-05, FR-TR-03)', () => {
  /**
   * A CLI with the issue projects Mosaic app and Mosaic web, and app#1, Fix the login, deleted to the Trash, then Mosaic
   * app deleted too; `gone`, deleted permanently.
   */
  async function issueInTrash(vault: UnlockedVault, gone: boolean) {
    const cli = await withProjects(vault);
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic web', key: 'web' });
    const created = await createIssue(cli.services, quiet, issue());
    await deleteTask(cli.services, quiet, { task: created.workItem.id });
    await deleteProject(cli.services, quiet, { project: 'app', yes: true, input: false });
    if (gone) {
      await deleteFromTrash(cli.services, quiet, { entry: 'Mosaic app', yes: true, input: false });
    }
    return { ...cli, issueId: created.workItem.id };
  }

  it('given an issue whose project is in the Trash, when restored, then its project comes back with it and it is app#1 again, said (AF-04)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await issueInTrash(vault, false);
    const listed = await listTrash(cli.services, quiet, { timeZone: 'UTC' });

    // Act
    const report = await restoreFromTrash(cli.services, quiet, { entry: cli.issueId });

    // Assert
    expect(listed.entries.find((entry) => entry.id === cli.issueId)?.task).toMatchObject({
      issue: true,
      inbox: false,
      withProject: true,
      needsProject: false,
    });
    expect(formatTrash(listed, 'UTC')).toContain(
      'Fix the login (issue in Mosaic app, key app, restored with its project)',
    );
    expect(report.task).toEqual({
      project: { id: expect.any(String) as string, key: 'app', name: 'Mosaic app' },
      column: 'To do',
      inbox: false,
      issue: true,
      projectRestored: true,
      moved: false,
      reference: 'app#1',
    });
    expect(formatTrashRestored(report)).toBe(
      'Restored the issue Fix the login, app#1, to Mosaic app (key app), column To do, with its project from the Trash, and uploaded the change.',
    );
    expect((await showIssue(cli.services, quiet, { issue: 'app#1' })).issue).toMatchObject({ title: 'Fix the login' });
  });

  it('given an issue whose project is gone for good, when restored without --project, then it fails naming the option, exit 2, and stays in the Trash (AF-05, FR-CL-10)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await issueInTrash(vault, true);
    const listed = await listTrash(cli.services, quiet, { timeZone: 'UTC' });

    // Act
    const error: unknown = await restoreFromTrash(cli.services, quiet, { entry: cli.issueId }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(formatTrash(listed, 'UTC')).toContain(
      'Fix the login (issue, its issue project gone: restore it with --project <issue-project-key>)',
    );
    expect(error).toMatchObject({ code: 'issue-project-needed' });
    expect((error as Error).message).toContain('--project <issue-project-key>');
    expect(exitCodeFor('issue-project-needed')).toBe(2);
    expect((await listTrash(cli.services, quiet, {})).entries.map((entry) => entry.id)).toEqual([cli.issueId]);
  });

  it('given an issue whose project is gone for good, when restored with --project web, then it is numbered there as web#1, said (AF-05)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await issueInTrash(vault, true);

    // Act
    const report = await restoreFromTrash(cli.services, quiet, { entry: cli.issueId, project: 'web' });

    // Assert
    expect(report.task).toMatchObject({
      project: { key: 'web', name: 'Mosaic web' },
      column: 'To do',
      issue: true,
      projectRestored: false,
      moved: true,
      reference: 'web#1',
    });
    expect(formatTrashRestored(report)).toBe(
      'Restored the issue Fix the login to Mosaic web (key web), column To do, as its issue project is gone: it is web#1 there now, and uploaded the change.',
    );
    expect((await showIssue(cli.services, quiet, { issue: 'web#1' })).issue).toMatchObject({ title: 'Fix the login' });
  });

  it.each([
    ['--project for an issue that goes back to its project', false, 'web', 'trash-project-not-needed'],
    ['a normal project', true, 'home', 'issue-project-not-issue'],
    ['a project not there', true, 'nope', 'project-not-found'],
  ])('given %s, when restored, then it is refused, exit 2', async (_case, gone, project, code) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await issueInTrash(vault, gone);

    // Act
    const failed = await codeOf(restoreFromTrash(cli.services, quiet, { entry: cli.issueId, project }));

    // Assert
    expect(failed).toEqual({ code, exit: 2 });
  });

  it('given an issue whose project is gone for good and no issue project left, when restored, then it says so, exit 2, and restores nothing (AF-05)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await issueInTrash(vault, true);
    await deleteProject(cli.services, quiet, { project: 'web', yes: true, input: false });
    await deleteFromTrash(cli.services, quiet, { entry: 'Mosaic web', yes: true, input: false });

    // Act
    const failed = await codeOf(restoreFromTrash(cli.services, quiet, { entry: cli.issueId }));

    // Assert
    expect(failed).toEqual({ code: 'no-issue-project', exit: 2 });
    expect((await listTrash(cli.services, quiet, {})).entries.map((entry) => entry.id)).toEqual([cli.issueId]);
  });
});
