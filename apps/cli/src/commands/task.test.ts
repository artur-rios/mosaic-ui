import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  ProjectNotFoundError,
  SessionEndedError,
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
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { createProject, makeInbox } from './project';
import { createTask, formatTaskCreated, formatTasks, listTasks, type TaskReport } from './task';

// UC-32 in the CLI (FR-CL-02): `mosaic task create <title>` creates a task with any details in a normal project or the
// Inbox, at the end of its board's first column, then syncs once; `mosaic task list` lists the tasks after one sync.
// Each refusal says why (AF-01 to AF-05); a missing note is offered for creation at a terminal (AF-04); an agent device
// creates tasks in its projects only.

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
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });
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

async function withHome(vault: UnlockedVault, options: { terminal?: Terminal } = {}) {
  const cli = await deviceOf(vault, options);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  return cli;
}

describe('mosaic task create (UC-32)', () => {
  it('given every option, when a task is created, then it is at the end of the first column with its details, and uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    await cli.folder.write('House/Paint.md', new TextEncoder().encode('# Paint'));
    const warnings: string[] = [];

    // Act
    const report = await createTask(cli.services, (code) => warnings.push(code), {
      title: 'Paint the hall',
      project: 'home',
      description: 'Two **coats**',
      start: '2026-12-10',
      due: '2026-12-12',
      dueTime: '18:30',
      tags: ['paint', 'Home'],
      estimate: '4',
      links: ['House/Paint'],
      subtasks: ['Buy paint', 'Tape the edges'],
      input: true,
    });

    // Assert
    expect(report.synced).toBe(true);
    expect(warnings).toEqual([]);
    expect(report.task).toMatchObject({
      project: { key: 'home', name: 'Home' },
      column: { name: 'To do' },
      title: 'Paint the hall',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: ['Home', 'paint'],
      estimate: 4,
      done: false,
      links: [{ path: 'House/Paint.md' }],
      subtasks: [
        { text: 'Buy paint', done: false },
        { text: 'Tape the edges', done: false },
      ],
    });
    expect(formatTaskCreated(report)).toBe('Created the task in Home (key home), column To do, and uploaded it.');
  });

  it('given no project, when a task is created, then it goes to the Inbox; another device lists it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const phone = await deviceOf(vault);

    // Act
    const report = await createTask(cli.services, quiet, { title: 'Call the bank', input: true });
    const listedOnPhone = await listTasks(phone.services, quiet, {});

    // Assert
    expect(report.task.project.key).toBe('inbox');
    expect(listedOnPhone.tasks.map((task) => `${task.project.key}/${task.column.name}/${task.title}`)).toEqual([
      'inbox/To do/Call the bank',
    ]);
  });

  it('given --description-file, when a task is created, then its description is the file', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await createTask(cli.services, quiet, { title: 'Call', descriptionFile: 'notes.md', input: true });

    // Assert
    expect(report.task.description).toBe('From a *file*');
  });

  it('given --description and --description-file, when a task is created, then it is a usage error', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act & Assert
    await expect(
      createTask(cli.services, quiet, { title: 'Call', description: 'a', descriptionFile: 'notes.md', input: true }),
    ).rejects.toBeInstanceOf(UsageError);
  });

  it.each([
    ['an empty title (AF-01)', { title: ' ' }, 'task-title-required'],
    ['a title of 201 characters (AF-01)', { title: 'a'.repeat(201) }, 'task-title-too-long'],
    ['a time without a date (AF-02)', { title: 'Call', dueTime: '09:00' }, 'task-due-date-required'],
    ['an estimate of 0 (AF-03)', { title: 'Call', estimate: '0' }, 'task-estimate-invalid'],
    ['an estimate that is no number (AF-03)', { title: 'Call', estimate: 'two' }, 'task-estimate-invalid'],
    [
      'a start after the due date (AF-05)',
      { title: 'Call', start: '2026-12-13', due: '2026-12-12' },
      'task-start-after-due',
    ],
    ['a date not written YYYY-MM-DD', { title: 'Call', due: '12/12/2026' }, 'task-date-invalid'],
  ])(
    'given %s, when a task is created, then it is a usage error saying why, and nothing is created',
    async (_case, options, code) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withHome(vault);

      // Act
      const creating = createTask(cli.services, quiet, { project: 'home', input: true, ...options });

      // Assert
      const error: unknown = await creating.catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code });
      expect(exitCodeFor((error as { code: string }).code)).toBe(2);
      expect((await listTasks(cli.services, quiet, {})).tasks).toEqual([]);
    },
  );

  it('given an issue project, when a task is created in it, then it is refused: it holds issues', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });

    // Act
    const error: unknown = await createTask(cli.services, quiet, { title: 'Fix', project: 'app', input: true }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'task-project-not-normal' });
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it('given a link to a missing note and nobody to ask, when a task is created, then it says how to create the note (AF-04)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const error: unknown = await createTask(cli.services, quiet, {
      title: 'Call',
      links: ['House/Plumbers'],
      input: true,
    }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({
      code: 'linked-note-not-found',
      message:
        'There is no note House/Plumbers: create it with `mosaic note create`, or run this at a terminal to be asked.',
    });
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it('given a link to a missing note at a terminal, when the person agrees, then the note is created and linked (AF-04)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const yes = terminalAnswering('y');
    const cli = await withHome(vault, { terminal: yes.terminal });

    // Act
    const report = await createTask(cli.services, quiet, { title: 'Call', links: ['House/Plumbers'], input: true });

    // Assert
    expect(yes.ask).toHaveBeenCalledExactlyOnceWith('There is no note House/Plumbers. Create it? [y/N] ');
    expect(report.task.links).toEqual([{ noteId: expect.any(String) as string, path: 'House/Plumbers.md' }]);
    expect(await cli.folder.stat('House/Plumbers.md')).not.toBeNull();
  });

  it('given a link to a missing note at a terminal, when the person declines, then nothing is created', async () => {
    // Arrange
    const vault = await unlockedVault();
    const no = terminalAnswering('n');
    const cli = await withHome(vault, { terminal: no.terminal });

    // Act
    const creating = createTask(cli.services, quiet, { title: 'Call', links: ['Plumbers'], input: true });

    // Assert
    await expect(creating).rejects.toMatchObject({ code: 'task-creation-cancelled', message: 'Nothing was created.' });
    expect((await listTasks(cli.services, quiet, {})).tasks).toEqual([]);
    expect(await cli.folder.stat('Plumbers.md')).toBeNull();
  });

  it.each([
    ['without a project, the Inbox not being one of its projects', {}],
    ['linking a note', { project: 'work', links: ['Plan'] }],
  ])('given an agent device %s, when it creates a task, then it is refused as an agent', async (_case, options) => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const error: unknown = await createTask(agent.services, quiet, { title: 'Triage', input: true, ...options }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(AgentDeviceRefusedError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
  });
});

describe('mosaic task list (UC-32)', () => {
  it("given tasks in several projects, when a project's are listed, then only its are, in board order", async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    await createTask(cli.services, quiet, { title: 'Call the bank', input: true });
    await createTask(cli.services, quiet, { title: 'Paint', project: 'home', due: '2026-12-12', input: true });
    await createTask(cli.services, quiet, { title: 'Call the plumber', project: 'home', input: true });

    // Act
    const home = await listTasks(cli.services, quiet, { project: 'home' });
    const all = await listTasks(cli.services, quiet, {});

    // Assert
    expect(home.tasks.map((task) => task.title)).toEqual(['Paint', 'Call the plumber']);
    expect(all.tasks.map((task) => task.title)).toEqual(['Call the bank', 'Paint', 'Call the plumber']);
    expect(formatTasks(all)).toBe(
      [
        `${all.tasks[0]?.id.slice(0, 8) ?? ''}  inbox  To do  -           Call the bank`,
        `${all.tasks[1]?.id.slice(0, 8) ?? ''}  home   To do  2026-12-12  Paint`,
        `${all.tasks[2]?.id.slice(0, 8) ?? ''}  home   To do  -           Call the plumber`,
      ].join('\n'),
    );
  });

  it('given no tasks, when listed, then it says how to create one', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await listTasks(cli.services, quiet, {});

    // Assert
    expect(formatTasks(report)).toBe('No tasks: create one with `mosaic task create <title>`.');
  });

  it('given a key no project has, when its tasks are listed, then it is refused', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act & Assert
    await expect(listTasks(cli.services, quiet, { project: 'work' })).rejects.toBeInstanceOf(ProjectNotFoundError);
  });

  it('given a done task with a due time, when formatted, then it shows the time and that it is done', () => {
    // Arrange
    const task: TaskReport = {
      id: 't',
      project: { id: 'p', key: 'home', name: 'Home' },
      column: { id: 'c', name: 'Done' },
      position: 0,
      title: 'Paint',
      description: null,
      startDate: null,
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: [],
      estimate: null,
      done: true,
      links: [],
      subtasks: [],
      recurrence: null,
      plannedFor: null,
      kind: 'Task',
      number: null,
      reference: null,
      closeReason: null,
      milestone: null,
    };

    // Act & Assert
    expect(formatTasks({ tasks: [task] })).toBe('t  home  Done  2026-12-12 18:30  Paint (done)');
  });
});
