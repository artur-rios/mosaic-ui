import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  BOARD_COLUMN_KIND,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  PROJECT_KIND,
  RemoteUnavailableError,
  SessionEndedError,
  VaultKeyStore,
  writeBoardColumnRecord,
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

import { exitCodeFor, UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { createProject, deleteProject, makeInbox } from './project';
import {
  addSubtask,
  createTask,
  deleteTask,
  editTask,
  formatSubtaskChanged,
  formatTaskChanged,
  formatTaskDeleted,
  formatTasks,
  formatTaskShown,
  listTasks,
  moveSubtask,
  removeSubtask,
  renameSubtask,
  setSubtaskDone,
  showTask,
  type TaskReport,
} from './task';
import { openSync } from './sync';
import { deleteFromTrash, formatTrash, formatTrashRestored, listTrash, restoreFromTrash } from './trash';

// UC-33 in the CLI (FR-CL-02): `mosaic task show`, `mosaic task edit`, `mosaic task subtask …` and `mosaic task delete`,
// a task given by its id or the start of it; and `mosaic trash` listing, restoring and deleting tasks (UC-51, UC-52).

const closers: (() => void)[] = [];

afterEach(() => {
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
    signedInAt: new Date('2026-12-08T10:00:00Z'),
    lastActiveAt: new Date('2026-12-08T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

/** A device of `vault`: a session, the vault's keys (or an agent's), its records, vault folder and Trash area. */
async function deviceOf(
  vault: UnlockedVault,
  { agent = false, terminal }: { agent?: boolean; terminal?: Terminal } = {},
) {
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
    const key = vault.keys.contentKeys.get(PROJECT_A_KEY_ID) ?? new Uint8Array(32);
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, key]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  vault.remote.addDevice(listed(id, keys.signingPublicKey, agent));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const folder = new MemoryVaultStore();
  const readFile = vi.fn((path: string) =>
    path === 'notes.md'
      ? Promise.resolve(new TextEncoder().encode('From a *file*'))
      : Promise.reject(new Error('no such file')),
  );
  const base = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: folder,
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  const services = {
    ...base,
    noteInput: { ...base.noteInput, readFile },
    ...(terminal === undefined ? {} : { terminal }),
  };
  return { storage, services, folder };
}

function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

const quiet = () => undefined;

/** A full device with the Inbox, the projects Home and Garden, and a task in Home with subtasks. */
async function withTask(vault: UnlockedVault, options: { terminal?: Terminal } = {}) {
  const cli = await deviceOf(vault, options);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Garden' });
  const { task } = await createTask(cli.services, quiet, {
    title: 'Paint the hall',
    project: 'home',
    due: '2026-12-12',
    dueTime: '18:30',
    tags: ['paint'],
    subtasks: ['Buy paint', 'Tape the edges'],
    input: true,
  });
  return { ...cli, task };
}

describe('mosaic task show (UC-33 step 1)', () => {
  it('given the start of a task id, when shown, then it is the task with every detail, its subtasks numbered', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const report = await showTask(cli.services, quiet, { task: cli.task.id.slice(0, 8) });

    // Assert
    expect(report.task).toMatchObject({ id: cli.task.id, title: 'Paint the hall', project: { key: 'home' } });
    expect(report.task.subtasks.map(({ text, done }) => ({ text, done }))).toEqual([
      { text: 'Buy paint', done: false },
      { text: 'Tape the edges', done: false },
    ]);
    expect(formatTaskShown(report)).toBe(
      [
        'Paint the hall',
        `Id ${cli.task.id}`,
        'Project Home (key home), column To do',
        'Due 2026-12-12 18:30',
        'Tags paint',
        'Subtasks',
        '  1. [ ] Buy paint',
        '  2. [ ] Tape the edges',
      ].join('\n'),
    );
  });

  it('given a task with every detail, done, when formatted, then each shows', () => {
    // Arrange
    const task: TaskReport = {
      id: 'a1',
      project: { id: 'p', key: 'home', name: 'Home' },
      column: { id: 'c', name: 'Done' },
      position: 0,
      title: 'Paint',
      description: 'Two **coats**\nthen dry',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: null,
      tags: ['diy', 'paint'],
      estimate: 1,
      done: true,
      links: [
        { noteId: 'n1', path: 'House/Plan.md' },
        { noteId: 'n2', path: null },
      ],
      subtasks: [{ id: 's', text: 'Sand', done: true }],
      recurrence: { kind: 'Schedule', dayOfMonth: 31 },
      plannedFor: '2026-12-07',
      kind: 'Task',
      number: null,
      reference: null,
      closeReason: null,
      milestone: null,
    };

    // Act & Assert
    expect(formatTaskShown({ task, focusSessions: null })).toBe(
      [
        'Paint (done)',
        'Id a1',
        'Project Home (key home), column Done',
        'Starts 2026-12-10',
        'Due 2026-12-12',
        'Repeats monthly on day 31 (last day in shorter months)',
        'Planned for 2026-12-07',
        'Tags diy, paint',
        'Estimate 1 session',
        'Linked notes House/Plan, a note not in the vault (n2)',
        'Subtasks',
        '  1. [x] Sand',
        '',
        'Two **coats**',
        'then dry',
      ].join('\n'),
    );
  });

  it('given an id no task has, when shown, then it is refused as a usage error', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const error: unknown = await showTask(cli.services, quiet, { task: 'zzz' }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ code: 'task-not-found' });
    expect(exitCodeFor('task-not-found')).toBe(2);
    expect(exitCodeFor('task-ambiguous')).toBe(2);
  });

  it('given tasks, when listed as text, then each line starts with the start of its id', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const report = await listTasks(cli.services, quiet, {});

    // Assert
    expect(formatTasks(report)).toBe(`${cli.task.id.slice(0, 8)}  home  To do  2026-12-12 18:30  Paint the hall`);
  });
});

describe('mosaic task edit (UC-33 steps 1 to 3)', () => {
  it('given options for each field, when edited, then the task holds them, and it is uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    await cli.folder.write('House/Plan.md', new TextEncoder().encode('# Plan'));

    // Act
    const report = await editTask(cli.services, quiet, {
      task: cli.task.id,
      title: 'Paint the hall twice',
      descriptionFile: 'notes.md',
      start: '2026-12-10',
      due: '2026-12-13',
      dueTime: null,
      estimate: '2',
      addTags: ['Home'],
      removeTags: ['PAINT'],
      links: ['House/Plan'],
      input: true,
    });

    // Assert
    expect(report).toMatchObject({
      task: {
        title: 'Paint the hall twice',
        description: 'From a *file*',
        startDate: '2026-12-10',
        dueDate: '2026-12-13',
        dueTime: null,
        estimate: 2,
        tags: ['Home'],
        links: [{ path: 'House/Plan.md' }],
      },
      movedFrom: null,
      synced: true,
    });
    expect(formatTaskChanged(report)).toBe('Changed the task in Home (key home), column To do, and uploaded it.');
  });

  it('given --no-start, --no-due, --no-due-time and --no-estimate, when edited, then those are cleared', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    await editTask(cli.services, quiet, { task: cli.task.id, start: '2026-12-01', estimate: '3', input: true });

    // Act
    const report = await editTask(cli.services, quiet, {
      task: cli.task.id,
      start: null,
      due: null,
      dueTime: null,
      estimate: null,
      description: 'Plain',
      input: true,
    });

    // Assert
    expect(report.task).toMatchObject({
      startDate: null,
      dueDate: null,
      dueTime: null,
      estimate: null,
      description: 'Plain',
    });
  });

  it('given --project, when edited, then it moves to the end of that board first column, and says from where', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    const other = await deviceOf(vault);

    // Act
    const report = await editTask(cli.services, quiet, { task: cli.task.id, project: 'garden', input: true });
    const there = await listTasks(other.services, quiet, { project: 'garden' });

    // Assert
    expect(report.task).toMatchObject({ project: { key: 'garden' }, column: { name: 'To do' } });
    expect(report.movedFrom).toMatchObject({ key: 'home', name: 'Home' });
    expect(formatTaskChanged(report)).toBe(
      'Moved the task from Home (key home) to Garden (key garden), column To do, and uploaded it.',
    );
    expect(there.tasks.map((task) => task.title)).toEqual(['Paint the hall']);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no change at all', {}, 'usage'],
    ['--description and --description-file', { description: 'a', descriptionFile: 'notes.md' }, 'usage'],
    ['an empty title', { title: ' ' }, 'task-title-required'],
    ['the due date cleared under its time', { due: null }, 'task-due-date-required'],
    ['an estimate of 0', { estimate: '0' }, 'task-estimate-invalid'],
    ['an estimate that is no number', { estimate: 'two' }, 'task-estimate-invalid'],
    ['a link to remove the task does not have', { unlinks: ['Plan'] }, 'task-link-not-found'],
    ['a key no project has', { project: 'work' }, 'project-not-found'],
  ])('given %s, when edited, then it is refused as a usage error saying why (AF-01)', async (_case, options, code) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const error: unknown = await editTask(cli.services, quiet, { task: cli.task.id, input: true, ...options }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code });
    expect(exitCodeFor(code)).toBe(2);
  });

  it('given a link to a missing note at a terminal, when the person agrees, then the note is created and linked (UC-32 AF-04)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const { terminal, ask } = terminalAnswering('y');
    const cli = await withTask(vault, { terminal });

    // Act
    const report = await editTask(cli.services, quiet, { task: cli.task.id, links: ['Plumbers'], input: true });

    // Assert
    expect(ask).toHaveBeenCalledWith('There is no note Plumbers. Create it? [y/N] ');
    expect(report.task.links).toMatchObject([{ path: 'Plumbers.md' }]);
  });

  it('given a link to a missing note and nobody to ask, when edited, then it says how to create the note', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const editing = editTask(cli.services, quiet, { task: cli.task.id, links: ['Plumbers'], input: false });

    // Assert
    await expect(editing).rejects.toMatchObject({ code: 'linked-note-not-found' });
    await expect(editing).rejects.toThrow('create it with `mosaic note create`');
  });

  it('given a link, when it is removed with --unlink, then the task links to none', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    await cli.folder.write('Plan.md', new TextEncoder().encode('# Plan'));
    await editTask(cli.services, quiet, { task: cli.task.id, links: ['Plan'], input: true });

    // Act
    const report = await editTask(cli.services, quiet, { task: cli.task.id, unlinks: ['Plan.md'], input: true });

    // Assert
    expect(report.task.links).toEqual([]);
  });

  it('given the server unreachable, when edited, then it is changed here and a warning says it waits', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    const warnings: string[] = [];
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await editTask(cli.services, (code) => warnings.push(code), {
      task: cli.task.id,
      title: 'Paint',
      input: true,
    });

    // Assert
    expect(report.synced).toBe(false);
    expect(formatTaskChanged(report)).toBe('Changed the task in Home (key home), column To do.');
    expect(warnings).toEqual(['projects-out-of-date', 'sync-pending']);
  });
});

describe('mosaic task subtask (UC-33 step 1, FR-TK-07)', () => {
  it('given a task, when subtasks are added, ticked, renamed, moved and removed, then its checklist holds the result', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    const task = cli.task.id.slice(0, 8);

    // Act
    const added = await addSubtask(cli.services, quiet, { task, text: 'Move the sofa', at: '1' });
    const checked = await setSubtaskDone(cli.services, quiet, { task, subtask: '2', done: true });
    const renamed = await renameSubtask(cli.services, quiet, { task, subtask: '3', text: 'Tape' });
    const moved = await moveSubtask(cli.services, quiet, { task, subtask: '3', to: '1' });
    const unchecked = await setSubtaskDone(cli.services, quiet, { task, subtask: '3', done: false });
    const removed = await removeSubtask(cli.services, quiet, { task, subtask: added.subtask.id.toUpperCase() });

    // Assert
    expect(removed.task.subtasks.map(({ text, done }) => `${text}:${String(done)}`)).toEqual([
      'Tape:false',
      'Buy paint:false',
    ]);
    expect([added, checked, renamed, moved, unchecked, removed].map(formatSubtaskChanged)).toEqual([
      'Added subtask 1 to the task, and uploaded it.',
      'Ticked subtask 2 of the task, and uploaded it.',
      'Renamed subtask 3 of the task, and uploaded it.',
      'Moved subtask 3 of the task to 1, and uploaded it.',
      'Unticked subtask 3 of the task, and uploaded it.',
      'Removed subtask 2 from the task, and uploaded it.',
    ]);
  });

  it('given a subtask added without --at, when added, then it is the last one', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const added = await addSubtask(cli.services, quiet, { task: cli.task.id, text: 'Clean up' });

    // Assert
    expect(added.subtask.number).toBe(3);
    expect(added.task.subtasks.at(-1)?.text).toBe('Clean up');
  });

  it.each<[string, () => Parameters<typeof setSubtaskDone>[2] | Parameters<typeof moveSubtask>[2], string]>([
    ['a number past the last', () => ({ task: '', subtask: '3', done: true }), 'subtask-not-found'],
    ['an id no subtask has', () => ({ task: '', subtask: 'zz', done: true }), 'subtask-not-found'],
    ['a position of 0', () => ({ task: '', subtask: '1', to: '0' }), 'usage'],
    ['a position past the last', () => ({ task: '', subtask: '1', to: '3' }), 'usage'],
  ])('given %s, when a subtask is changed, then it is refused as a usage error', async (_case, options, code) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    const given = { ...options(), task: cli.task.id };

    // Act
    const error: unknown = await (
      'to' in given ? moveSubtask(cli.services, quiet, given) : setSubtaskDone(cli.services, quiet, given)
    ).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ code });
    expect(exitCodeFor(code)).toBe(2);
  });

  it('given --at past the end, when a subtask is added, then it is refused as a usage error', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act & Assert
    await expect(addSubtask(cli.services, quiet, { task: cli.task.id, text: 'Sand', at: '4' })).rejects.toBeInstanceOf(
      UsageError,
    );
    await expect(addSubtask(cli.services, quiet, { task: cli.task.id, text: ' ' })).rejects.toMatchObject({
      code: 'subtask-text-required',
    });
  });
});

describe('mosaic task delete and the Trash (UC-33 with UC-50 to UC-52)', () => {
  it('given a task, when deleted, then it is in the Trash on its own, listed under its title, and uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const report = await deleteTask(cli.services, quiet, { task: cli.task.id });
    const trash = await listTrash(cli.services, quiet, { now: () => new Date(report.trashedAt), timeZone: 'UTC' });

    // Assert
    expect(report).toMatchObject({ task: { id: cli.task.id, title: 'Paint the hall' }, synced: true });
    expect(formatTaskDeleted(report)).toBe(
      `Deleted the task to the Trash, and uploaded it. Restore it with \`mosaic trash restore ${cli.task.id}\`.`,
    );
    expect((await listTasks(cli.services, quiet, {})).tasks).toEqual([]);
    expect(trash.entries).toMatchObject([
      { id: cli.task.id, kind: 'work-item', path: 'Paint the hall', task: { project: { key: 'home' }, inbox: false } },
    ]);
    expect(formatTrash(trash, 'UTC')).toContain(
      `Paint the hall (task in Home, key home), deleted ${report.trashedAt.slice(0, 10)}, 30 days left. Id ${cli.task.id}`,
    );
    expect(await vault.remote.getItem(cli.task.id)).toMatchObject({ trashedAt: new Date(report.trashedAt) });
  });

  it('given a task in the Trash, when restored, then it is back in its column, and the report says where', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    await deleteTask(cli.services, quiet, { task: cli.task.id });

    // Act
    const report = await restoreFromTrash(cli.services, quiet, { entry: 'Paint the hall' });

    // Assert
    expect(report).toMatchObject({
      id: cli.task.id,
      kind: 'work-item',
      task: { project: { key: 'home', name: 'Home' }, column: 'To do', inbox: false },
      synced: true,
    });
    expect(formatTrashRestored(report)).toBe(
      'Restored the task Paint the hall to Home (key home), column To do, and uploaded the change.',
    );
    expect((await listTasks(cli.services, quiet, {})).tasks.map((task) => task.title)).toEqual(['Paint the hall']);
  });

  it('given a task whose project is in the Trash, when restored, then it goes to the Inbox, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    await deleteTask(cli.services, quiet, { task: cli.task.id });
    await deleteProject(cli.services, quiet, { project: 'home', yes: true, input: false });
    const listedTrash = await listTrash(cli.services, quiet, { timeZone: 'UTC' });

    // Act
    const report = await restoreFromTrash(cli.services, quiet, { entry: cli.task.id });

    // Assert
    expect(formatTrash(listedTrash, 'UTC')).toContain('Paint the hall (task in Home, key home, restored to the Inbox)');
    expect(formatTrashRestored(report)).toBe(
      'Restored the task Paint the hall to the Inbox (key inbox), column To do, and uploaded the change: its project is gone.',
    );
  });

  it('given a task in the Trash, when deleted permanently with --yes, then it is gone everywhere', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    await deleteTask(cli.services, quiet, { task: cli.task.id });

    // Act
    const report = await deleteFromTrash(cli.services, quiet, { entry: cli.task.id, yes: true, input: false });

    // Assert
    expect(report).toMatchObject({ id: cli.task.id, kind: 'work-item', path: 'Paint the hall', synced: true });
    expect((await listTrash(cli.services, quiet, {})).entries).toEqual([]);
  });

  it('given a task in the Trash at a terminal, when deleting it permanently, then it asks naming it a task', async () => {
    // Arrange
    const vault = await unlockedVault();
    const { terminal, ask } = terminalAnswering('n');
    const cli = await withTask(vault, { terminal });
    await deleteTask(cli.services, quiet, { task: cli.task.id });

    // Act
    const deleting = deleteFromTrash(cli.services, quiet, { entry: cli.task.id, input: true });

    // Assert
    await expect(deleting).rejects.toMatchObject({ code: 'trash-deletion-cancelled' });
    expect(ask).toHaveBeenCalledWith(
      'Delete the task Paint the hall permanently? It is deleted from every device, and cannot be restored. [y/N] ',
    );
  });
});

describe('editing tasks on an agent device (UC-33 actors, §7)', () => {
  it.each<[string, (services: Awaited<ReturnType<typeof deviceOf>>['services']) => Promise<unknown>]>([
    ['linking a note', (services) => editTask(services, quiet, { task: 'abc', links: ['Plan'], input: false })],
    ['deleting a task', (services) => deleteTask(services, quiet, { task: 'abc' })],
  ])('given an agent device %s, when run, then it is refused as an agent', async (_case, run) => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const error: unknown = await run(agent.services).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(AgentDeviceRefusedError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
  });

  it('given an agent device, when it moves a task of its project to one it was not given, then it is refused naming the rule, exit 8 (FR-CL-12)', async () => {
    // Arrange: a full CLI with Ops, the agent's project, holding a task, and Home, which the agent is not given.
    const vault = await unlockedVault();
    const full = await deviceOf(vault);
    const opened = await openSync(full.services, quiet);
    const ops = await opened.engine.save({
      kind: PROJECT_KIND,
      name: PROJECT_KIND,
      contentKeyId: PROJECT_A_KEY_ID,
      body: writeProjectRecord(
        { kind: 'Normal', name: 'Ops', key: 'ops', contentKeyId: PROJECT_A_KEY_ID, inbox: false, createdAt: 1 },
        1,
      ),
    });
    for (const [position, name] of ['To do', 'Done'].entries()) {
      await opened.engine.save({
        kind: BOARD_COLUMN_KIND,
        name: BOARD_COLUMN_KIND,
        contentKeyId: PROJECT_A_KEY_ID,
        body: writeBoardColumnRecord({ project: ops.itemId, name, position }, 1),
      });
    }
    await opened.engine.sync();
    opened.close();
    await createProject(full.services, quiet, { kind: 'normal', name: 'Home' });
    const { task } = await createTask(full.services, quiet, { title: 'Rotate the keys', project: 'ops', input: false });
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const error: unknown = await editTask(agent.services, quiet, {
      task: task.id,
      project: 'home',
      input: false,
    }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(AgentDeviceRefusedError);
    expect((error as Error).message).toBe(
      'An agent device moves tasks between its own projects only: it was not given that one. Pick one of its projects.',
    );
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
    expect((await showTask(full.services, quiet, { task: task.id })).task.project).toMatchObject({ key: 'ops' });
  });
});
