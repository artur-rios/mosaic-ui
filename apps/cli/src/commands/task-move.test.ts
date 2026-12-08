import {
  ColumnNotFoundError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  RemoteUnavailableError,
  SessionEndedError,
  AgentKeyStore,
  TaskNotFoundError,
  VaultKeyStore,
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
import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import { createFakeServices } from '../testing';
import { createProject, makeInbox } from './project';
import {
  completeTask,
  createTask,
  formatTaskMoved,
  formatTasks,
  listTasks,
  moveTask,
  reopenTask,
  repeatTask,
  type TaskMovedReport,
} from './task';

// UC-34 in the CLI (FR-CL-02): `mosaic task move <task>` moves a task to a column of its board by name (--column) and a
// place in it (--to, 1 for the first; the end when absent), `mosaic task done` ticks it to the last column (AF-01) and
// `mosaic task reopen` unticks it to the first (AF-02), each after one sync and then uploaded; the last column makes it
// done and any other open (FR-TK-11, FR-TK-12). A repeating task made done reports its next occurrence (UC-36). An agent
// device moves its projects' tasks: it is not refused.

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
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });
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
  return { services };
}

const quiet = () => undefined;

/** A full device with the Inbox and the project Home, its board To do, Doing and Done, and the tasks `titles` in To do. */
async function withTasks(vault: UnlockedVault, ...titles: string[]) {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  const ids: string[] = [];
  for (const title of titles) {
    ids.push((await createTask(cli.services, quiet, { title, project: 'home', input: true })).task.id);
  }
  return { ...cli, ids };
}

/** The titles in each column of Home's board, as `mosaic task list` gives them; a done one marked ✓. */
async function columnsOf(cli: { services: ReturnType<typeof createFakeServices> }) {
  const { tasks } = await listTasks(cli.services, quiet, { project: 'home' });
  const columns: Record<string, string[]> = {};
  for (const task of tasks) {
    (columns[task.column.name] ??= []).push(`${task.title}${task.done ? ' ✓' : ''}`);
  }
  return columns;
}

describe('mosaic task move (UC-34 main flow, FR-TK-10 to FR-TK-12)', () => {
  it('given --column in other letter case and --to, when moved, then it is at that place there, open, and uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint', 'Sand', 'Tape');
    await moveTask(cli.services, quiet, { task: cli.ids[1] ?? '', column: 'Doing' });

    // Act
    const report = await moveTask(cli.services, quiet, {
      task: (cli.ids[2] ?? '').slice(0, 8),
      column: 'DOING',
      to: '1',
    });

    // Assert
    expect(report).toMatchObject({
      task: { title: 'Tape', column: { name: 'Doing' }, done: false },
      action: 'moved',
      changed: true,
      from: { column: { name: 'To do' }, place: 2 },
      place: 1,
      of: 2,
      synced: true,
    });
    expect(formatTaskMoved(report)).toBe('Moved the task to Doing, place 1 of 2, and uploaded it.');
    expect(await columnsOf(cli)).toEqual({ 'To do': ['Paint'], Doing: ['Tape', 'Sand'] });
  });

  it('given the last column, when moved there, then it is done; moved out, it is open again (FR-TK-11, FR-TK-12)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint');

    // Act
    const finished = await moveTask(cli.services, quiet, { task: cli.ids[0] ?? '', column: 'done' });
    const listedDone = await listTasks(cli.services, quiet, { project: 'home' });
    const reopened = await moveTask(cli.services, quiet, { task: cli.ids[0] ?? '', column: 'Doing' });

    // Assert
    expect(finished.task.done).toBe(true);
    expect(formatTaskMoved(finished)).toBe('Moved the task to Done, place 1 of 1: it is done, and uploaded it.');
    expect(formatTasks(listedDone)).toContain('Paint (done)');
    expect(reopened.task.done).toBe(false);
    expect(formatTaskMoved(reopened)).toBe('Moved the task to Doing, place 1 of 1: it is open again, and uploaded it.');
  });

  it('given only --to, when moved, then it changes place in its own column', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint', 'Sand', 'Tape');

    // Act
    const report = await moveTask(cli.services, quiet, { task: cli.ids[0] ?? '', to: '3' });

    // Assert
    expect(report).toMatchObject({ from: { column: { name: 'To do' }, place: 1 }, place: 3, of: 3 });
    expect(await columnsOf(cli)).toEqual({ 'To do': ['Sand', 'Tape', 'Paint'] });
  });

  it('given its own place, when moved, then nothing changes, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint', 'Sand');

    // Act
    const report = await moveTask(cli.services, quiet, { task: cli.ids[1] ?? '', column: 'To do' });

    // Assert
    expect(report).toMatchObject({ changed: false, place: 2, of: 2 });
    expect(formatTaskMoved(report)).toBe('The task is in To do, place 2 of 2, already.');
  });

  it.each([
    [{}, 'Nothing to move: give --column, --to, or both.'],
    [{ to: '0' }, '--to is a place in the column: 1 for the first, up to 2.'],
    [{ to: '3' }, '--to is a place in the column: 1 for the first, up to 2.'],
    [{ column: 'Doing', to: '2' }, '--to is a place in the column: 1 for the first, up to 1.'],
    [{ to: 'last' }, '--to is a place in the column: 1 for the first, up to 2.'],
  ])('given %j, when moved, then it is refused as a usage error', async (options, message) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint', 'Sand');

    // Act
    const moving = moveTask(cli.services, quiet, { task: cli.ids[0] ?? '', ...options });

    // Assert
    await expect(moving).rejects.toBeInstanceOf(UsageError);
    await expect(moving).rejects.toThrow(message);
  });

  it('given a column its board does not have, when moved, then it is refused as a usage error', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint');

    // Act
    const error: unknown = await moveTask(cli.services, quiet, { task: cli.ids[0] ?? '', column: 'Review' }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(ColumnNotFoundError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it('given the server unreachable, when moved, then it is moved here and a warning says it waits', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint');
    const warnings: string[] = [];
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await moveTask(cli.services, (code) => warnings.push(code), {
      task: cli.ids[0] ?? '',
      column: 'Doing',
    });

    // Assert
    expect(report.synced).toBe(false);
    expect(formatTaskMoved(report)).toBe('Moved the task to Doing, place 1 of 1.');
    expect(warnings).toEqual(['projects-out-of-date', 'sync-pending']);
  });
});

describe('mosaic task done and reopen (UC-34 AF-01, AF-02)', () => {
  it('given an open task, when done, then it is at the end of the last column, done; done again, nothing changes', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint', 'Sand');
    await completeTask(cli.services, quiet, { task: cli.ids[1] ?? '' });

    // Act
    const report = await completeTask(cli.services, quiet, { task: cli.ids[0] ?? '' });
    const again = await completeTask(cli.services, quiet, { task: cli.ids[0] ?? '' });

    // Assert
    expect(report).toMatchObject({ action: 'done', changed: true, task: { done: true }, place: 2, of: 2 });
    expect(formatTaskMoved(report)).toBe('Marked the task done, in Done, and uploaded it.');
    expect(formatTaskMoved(again)).toBe('The task is done already, in Done.');
    expect(await columnsOf(cli)).toEqual({ Done: ['Sand ✓', 'Paint ✓'] });
  });

  it('given a done task, when reopened, then it is at the end of the first column, open; an open one stays', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint', 'Sand');
    await completeTask(cli.services, quiet, { task: cli.ids[0] ?? '' });

    // Act
    const report = await reopenTask(cli.services, quiet, { task: cli.ids[0] ?? '' });
    const open = await reopenTask(cli.services, quiet, { task: cli.ids[1] ?? '' });

    // Assert
    expect(report).toMatchObject({ action: 'reopened', changed: true, task: { done: false }, place: 2, of: 2 });
    expect(formatTaskMoved(report)).toBe('Reopened the task, in To do, and uploaded it.');
    expect(formatTaskMoved(open)).toBe('The task is open already, in To do.');
    expect(await columnsOf(cli)).toEqual({ 'To do': ['Sand', 'Paint'] });
  });
});

describe('a repeating task made done (UC-36 step 3, AF-01, AF-02)', () => {
  /** Home with the task Water, due 2098-01-05, repeating every week. */
  async function withRepeating(vault: UnlockedVault) {
    const cli = await withTasks(vault);
    const { task } = await createTask(cli.services, quiet, {
      title: 'Water',
      project: 'home',
      due: '2098-01-05',
      input: true,
    });
    await repeatTask(cli.services, quiet, { task: task.id, every: '1', unit: 'weeks' });
    return { ...cli, id: task.id };
  }

  it('given a repeating task, when done, then the report names its next occurrence, open in the first column, and says when', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withRepeating(vault);

    // Act
    const report = await completeTask(cli.services, quiet, { task: cli.id });

    // Assert
    expect(report.next).toMatchObject({
      dueDate: '2098-01-12',
      task: { title: 'Water', column: { name: 'To do' }, done: false, dueDate: '2098-01-12' },
    });
    expect(report.next?.task.id).not.toBe(cli.id);
    expect(formatTaskMoved(report)).toBe('Marked the task done, in Done, and uploaded it. Next on 2098-01-12.');
    expect(await columnsOf(cli)).toEqual({ 'To do': ['Water'], Done: ['Water ✓'] });
  });

  it('given a repeating task, when moved into the last column, then the report names its next occurrence', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withRepeating(vault);

    // Act
    const report = await moveTask(cli.services, quiet, { task: cli.id, column: 'Done' });

    // Assert
    expect(report.next?.dueDate).toBe('2098-01-12');
    expect(formatTaskMoved(report)).toBe(
      'Moved the task to Done, place 1 of 1: it is done, and uploaded it. Next on 2098-01-12.',
    );
  });

  it('given a done occurrence reopened, when done again, then no second occurrence is made and the report names the one there', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withRepeating(vault);
    const first = await completeTask(cli.services, quiet, { task: cli.id });

    // Act
    const reopened = await reopenTask(cli.services, quiet, { task: cli.id });
    const again = await completeTask(cli.services, quiet, { task: cli.id });

    // Assert
    expect(reopened.next).toBeNull();
    expect(await columnsOf(cli)).toEqual({ 'To do': ['Water'], Done: ['Water ✓'] });
    expect(again.next?.task.id).toBe(first.next?.task.id);
  });

  it('given a task that does not repeat, or one done already, when done, then the report names no next occurrence', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTasks(vault, 'Paint');

    // Act
    const report = await completeTask(cli.services, quiet, { task: cli.ids[0] ?? '' });
    const again = await completeTask(cli.services, quiet, { task: cli.ids[0] ?? '' });

    // Assert
    expect(report.next).toBeNull();
    expect(again.next).toBeNull();
  });
});

describe('moving tasks on an agent device (UC-34 actors, §7)', () => {
  it.each<[string, (services: ReturnType<typeof createFakeServices>) => Promise<TaskMovedReport>]>([
    ['moves', (services) => moveTask(services, quiet, { task: 'abc', column: 'Done' })],
    ['ticks', (services) => completeTask(services, quiet, { task: 'abc' })],
    ['unticks', (services) => reopenTask(services, quiet, { task: 'abc' })],
  ])(
    'given an agent device, when it %s a task, then it is not refused as an agent: it looks for the task',
    async (_case, run) => {
      // Arrange
      const vault = await unlockedVault();
      const agent = await deviceOf(vault, { agent: true });

      // Act
      const error: unknown = await run(agent.services).catch((caught: unknown) => caught);

      // Assert
      expect(error).toBeInstanceOf(TaskNotFoundError);
    },
  );
});
