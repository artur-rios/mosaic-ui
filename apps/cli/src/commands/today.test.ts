import {
  AgentKeyStore,
  TaskAlreadyDueError,
  TaskAlreadyPlannedError,
  TaskDoneError,
  TaskNotFoundError,
  TaskNotPlannedError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  localDate,
  SessionEndedError,
  shiftDate,
  VaultKeyStore,
  VaultLockedError,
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

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { createNote, editNote, pinNote } from './note';
import { createProject, makeInbox } from './project';
import { completeTask, createTask, editTask, formatTaskShown, listTasks, showTask } from './task';
import {
  addToToday,
  formatToday,
  formatTodayChanged,
  removeFromToday,
  today,
  type TodayChangedReport,
  type TodayReport,
} from './today';

// UC-38 AF-04 in the CLI: `mosaic today` prints the dashboard's lists after one sync, the same as the app's: the open
// tasks due today or overdue, the overdue marked; the tasks planned for today or an earlier day, and the suggestions
// (UC-39); the recent notes; the pinned notes. Its JSON has a key per section, which later use cases add to. An agent
// device lists its projects' tasks, and no notes (§7). `mosaic today add` and `remove` plan a task for today (UC-39).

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
  const readFile = (path: string) =>
    path === 'changed.md' ? Promise.resolve(new TextEncoder().encode('changed')) : Promise.reject(new Error('none'));
  const services = {
    ...base,
    noteInput: { ...base.noteInput, readFile },
    ...(terminal === undefined ? {} : { terminal }),
  };
  return { storage, services, folder };
}

const quiet = () => undefined;

/** Today and the days around it on this computer's calendar, as `mosaic today` reads them. */
const TODAY = localDate(new Date());
const YESTERDAY = shiftDate(TODAY, -1);
const TOMORROW = shiftDate(TODAY, 1);

async function withHome(vault: UnlockedVault) {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  return cli;
}

describe('mosaic today (UC-38 AF-04)', () => {
  it('given tasks due today, overdue, later and never, when run, then it lists the due ones, overdue first and marked, with their projects', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const input = false;
    await createTask(cli.services, quiet, { title: 'Pay rent', due: TODAY, dueTime: '18:00', input });
    await createTask(cli.services, quiet, { title: 'Fix the tap', project: 'home', due: YESTERDAY, input });
    await createTask(cli.services, quiet, { title: 'Plan the trip', due: TOMORROW, input });
    await createTask(cli.services, quiet, { title: 'Someday', input });

    // Act
    const report = await today(cli.services, quiet);

    // Assert
    expect(report.date).toBe(TODAY);
    expect(report.due.map((task) => [task.title, task.project.key, task.dueDate, task.dueTime, task.overdue])).toEqual([
      ['Fix the tap', 'home', YESTERDAY, null, true],
      ['Pay rent', 'inbox', TODAY, '18:00', false],
    ]);
    expect(Object.keys(report.due[0] ?? {}).sort()).toEqual([
      'dueDate',
      'dueTime',
      'id',
      'overdue',
      'project',
      'title',
    ]);
    expect(Object.keys(report.due[0]?.project ?? {}).sort()).toEqual(['id', 'key', 'name']);
  });

  it('given notes, one pinned, when run, then the recent ones come newest first without the pinned one, which is listed apart', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    await createNote(cli.services, quiet, { name: 'Older' });
    await createNote(cli.services, quiet, { name: 'Plan' });
    await createNote(cli.services, quiet, { name: 'Newer' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await editNote(cli.services, quiet, { note: 'Newer', from: 'changed.md', input: false });
    await pinNote(cli.services, quiet, { note: 'Plan', pinned: true });

    // Act
    const report = await today(cli.services, quiet);

    // Assert
    expect(report.recentNotes?.map((note) => note.path)).toEqual(['Newer.md', 'Older.md']);
    expect(report.recentNotes?.[0]).toMatchObject({ title: 'Newer', path: 'Newer.md' });
    expect(Number.isNaN(Date.parse(report.recentNotes?.[0]?.changedAt ?? ''))).toBe(false);
    expect(report.pinnedNotes).toEqual([{ itemId: expect.any(String) as string, path: 'Plan.md', title: 'Plan' }]);
  });

  it('given an agent device, when run, then every key is there, its notes sections and focus null', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const report = await today(agent.services, quiet);

    // Assert
    expect(report).toEqual({
      date: TODAY,
      due: [],
      planned: [],
      suggestions: [],
      recentNotes: null,
      pinnedNotes: null,
      focus: null,
      milestones: [],
    });
    expect(formatToday(report)).toContain('Notes are not available on an agent device.');
  });

  it('given a device without the vault’s keys, when run, then it is refused as locked', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await new VaultKeyStore(cli.storage).clear();

    // Act
    const error: unknown = await today(cli.services, quiet).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(VaultLockedError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
  });
});

describe('mosaic today with planned tasks and suggestions (UC-39)', () => {
  it('given tasks planned and due, one planned that became due, when run, then the planned come apart by title, the one due among the due only', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const input = false;
    for (const [title, project, due] of [
      ['Sort the post', 'home', undefined],
      ['Pay rent', undefined, TOMORROW],
      ['Call mum', undefined, undefined],
    ] as const) {
      const { task } = await createTask(cli.services, quiet, {
        title,
        ...(project === undefined ? {} : { project }),
        ...(due === undefined ? {} : { due }),
        input,
      });
      await addToToday(cli.services, quiet, { task: task.id });
      if (due !== undefined) {
        await editTask(cli.services, quiet, { task: task.id, due: TODAY, input });
      }
    }
    await createTask(cli.services, quiet, { title: 'Fix the tap', due: TODAY, input });

    // Act
    const report = await today(cli.services, quiet);

    // Assert
    expect(report.due.map((task) => task.title)).toEqual(['Fix the tap', 'Pay rent']);
    expect(report.planned.map((task) => [task.title, task.project.key, task.plannedFor, task.earlier])).toEqual([
      ['Call mum', 'inbox', TODAY, false],
      ['Sort the post', 'home', TODAY, false],
    ]);
    expect(Object.keys(report.planned[0] ?? {}).sort()).toEqual(['earlier', 'id', 'plannedFor', 'project', 'title']);
  });

  it('given tasks started and due soon, when run, then the suggestions say why, the planned and due left out', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const input = false;
    await createTask(cli.services, quiet, { title: 'Paint', project: 'home', start: YESTERDAY, input });
    await createTask(cli.services, quiet, { title: 'Book flights', due: TOMORROW, input });
    await createTask(cli.services, quiet, { title: 'Due today', start: YESTERDAY, due: TODAY, input });
    const { task: planned } = await createTask(cli.services, quiet, { title: 'Planned', start: YESTERDAY, input });
    await addToToday(cli.services, quiet, { task: planned.id });

    // Act
    const report = await today(cli.services, quiet);

    // Assert
    expect(report.suggestions.map((task) => [task.title, task.project.key, task.reason, task.date])).toEqual([
      ['Paint', 'home', 'started', YESTERDAY],
      ['Book flights', 'inbox', 'due', TOMORROW],
    ]);
    expect(Object.keys(report.suggestions[0] ?? {}).sort()).toEqual(['date', 'id', 'project', 'reason', 'title']);
  });
});

describe('mosaic today add and remove (UC-39)', () => {
  it('given an open task, when added to today by the start of its id, then it is planned for today, shown so, and uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const { task } = await createTask(cli.services, quiet, { title: 'Sort the post', project: 'home', input: false });

    // Act
    const report = await addToToday(cli.services, quiet, { task: task.id.slice(0, 8) });

    // Assert
    expect(report).toMatchObject({ action: 'added', synced: true, task: { id: task.id, plannedFor: TODAY } });
    expect(formatTodayChanged(report)).toBe('Added the task to today, and uploaded it.');
    const shown = await showTask(cli.services, quiet, { task: task.id });
    expect(shown.task.plannedFor).toBe(TODAY);
    expect(formatTaskShown(shown)).toContain(`Planned for ${TODAY}`);
    expect((await listTasks(cli.services, quiet, {})).tasks[0]?.plannedFor).toBe(TODAY);
  });

  it('given a planned task, when removed from today, then its plan is gone', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const { task } = await createTask(cli.services, quiet, { title: 'Sort the post', input: false });
    await addToToday(cli.services, quiet, { task: task.id });

    // Act
    const report = await removeFromToday(cli.services, quiet, { task: task.id });

    // Assert
    expect(report).toMatchObject({ action: 'removed', synced: true, task: { plannedFor: null } });
    expect(formatTodayChanged(report)).toBe('Removed the task from today, and uploaded it.');
    expect((await today(cli.services, quiet)).planned).toEqual([]);
    expect(formatTaskShown(await showTask(cli.services, quiet, { task: task.id }))).not.toContain('Planned');
  });

  it('given a done task, one due today, one overdue and one planned, when added, then each is refused, saying why, exit 2', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const input = false;
    const { task: done } = await createTask(cli.services, quiet, { title: 'Done', input });
    await completeTask(cli.services, quiet, { task: done.id });
    const { task: due } = await createTask(cli.services, quiet, { title: 'Due', due: TODAY, input });
    const { task: overdue } = await createTask(cli.services, quiet, { title: 'Overdue', due: YESTERDAY, input });
    const { task: planned } = await createTask(cli.services, quiet, { title: 'Planned', input });
    await addToToday(cli.services, quiet, { task: planned.id });

    // Act
    const errors: unknown[] = [];
    for (const task of [done, due, overdue, planned]) {
      errors.push(await addToToday(cli.services, quiet, { task: task.id }).catch((caught: unknown) => caught));
    }

    // Assert
    expect(errors[0]).toBeInstanceOf(TaskDoneError);
    expect(errors[1]).toBeInstanceOf(TaskAlreadyDueError);
    expect(errors[2]).toBeInstanceOf(TaskAlreadyDueError);
    expect(errors[3]).toBeInstanceOf(TaskAlreadyPlannedError);
    for (const error of errors) {
      expect(exitCodeFor((error as { code: string }).code)).toBe(2);
    }
  });

  it('given a task not planned, when removed from today, then it is refused, saying so, exit 2', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const { task } = await createTask(cli.services, quiet, { title: 'Sort the post', input: false });

    // Act
    const error: unknown = await removeFromToday(cli.services, quiet, { task: task.id }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(TaskNotPlannedError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it.each([
    ['adds', addToToday],
    ['removes', removeFromToday],
  ])(
    'given an agent device, when it %s a task, then it is not refused as an agent: it looks for the task (§7)',
    async (_case, run) => {
      // Arrange
      const vault = await unlockedVault();
      const agent = await deviceOf(vault, { agent: true });

      // Act
      const error: unknown = await run(agent.services, quiet, { task: 'abc' }).catch((caught: unknown) => caught);

      // Assert
      expect(error).toBeInstanceOf(TaskNotFoundError);
    },
  );
});

describe('formatTodayChanged (UC-39)', () => {
  it('given a change that waits for the next sync, when printed, then it says it was made', () => {
    // Arrange
    const report = { action: 'added', synced: false } as TodayChangedReport;

    // Act & Assert
    expect(formatTodayChanged(report)).toBe('Added the task to today.');
    expect(formatTodayChanged({ ...report, action: 'removed' })).toBe('Removed the task from today.');
  });
});

describe('formatToday (UC-38 AF-04)', () => {
  const REPORT: TodayReport = {
    date: '2026-12-08',
    due: [
      {
        id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        title: 'Fix the tap',
        project: { id: 'p2', key: 'home', name: 'Home' },
        dueDate: '2026-12-01',
        dueTime: '18:00',
        overdue: true,
      },
      {
        id: '1b2c3d4e-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        title: 'Pay rent',
        project: { id: 'p1', key: 'inbox', name: 'Inbox' },
        dueDate: '2026-12-08',
        dueTime: null,
        overdue: false,
      },
    ],
    planned: [
      {
        id: '2c3d4e5f-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        title: 'Sort the post',
        project: { id: 'p2', key: 'home', name: 'Home' },
        plannedFor: '2026-12-07',
        earlier: true,
      },
      {
        id: '3d4e5f60-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        title: 'Call mum',
        project: { id: 'p1', key: 'inbox', name: 'Inbox' },
        plannedFor: '2026-12-08',
        earlier: false,
      },
    ],
    suggestions: [
      {
        id: '4e5f6071-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        title: 'Paint the hall',
        project: { id: 'p2', key: 'home', name: 'Home' },
        reason: 'started',
        date: '2026-12-01',
      },
      {
        id: '5f607182-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
        title: 'Book flights',
        project: { id: 'p1', key: 'inbox', name: 'Inbox' },
        reason: 'due',
        date: '2026-12-10',
      },
    ],
    recentNotes: [{ itemId: 'n1', path: 'Work/Idea.md', title: 'Idea', changedAt: '2026-12-08T09:00:00.000Z' }],
    pinnedNotes: [{ itemId: 'n2', path: 'Plan.md', title: 'Plan' }],
    focus: null,
    milestones: [],
  };

  it('given every section, when printed, then each is headed, the overdue marked in words', () => {
    // Act
    const text = formatToday(REPORT);

    // Assert
    expect(text).toBe(
      [
        'Today: Tuesday, December 8, 2026',
        '',
        'Due today and overdue:',
        '  0a1b2c3d  overdue  2026-12-01 18:00  home   Fix the tap',
        '  1b2c3d4e           2026-12-08        inbox  Pay rent',
        '',
        'Planned for today:',
        '  2c3d4e5f  planned 2026-12-07  home   Sort the post',
        '  3d4e5f60                      inbox  Call mum',
        '',
        'Suggestions (add one with `mosaic today add <task>`):',
        '  4e5f6071  started 2026-12-01  home   Paint the hall',
        '  5f607182  due 2026-12-10      inbox  Book flights',
        '',
        'Pinned notes:',
        '  Plan.md',
        '',
        'Recent notes:',
        '  Work/Idea.md',
      ].join('\n'),
    );
  });

  it('given milestones due today and overdue, when printed, then each follows the suggestions with its project, due date, progress and open issues, the overdue marked (UC-65)', () => {
    // Act
    const text = formatToday({
      ...REPORT,
      milestones: [
        {
          id: 'm1',
          title: 'Beta',
          project: { id: 'p3', key: 'app', name: 'Mosaic app' },
          dueDate: '2026-12-01',
          overdue: true,
          progress: { closed: 1, total: 3 },
          issues: [
            { id: 'i1', title: 'Fix the login', reference: 'app#1' },
            { id: '6a7b8c9d-0000-4000-8000-000000000001', title: 'Dark mode', reference: null },
          ],
        },
        {
          id: 'm2',
          title: 'Launch',
          project: { id: 'p3', key: 'app', name: 'Mosaic app' },
          dueDate: '2026-12-08',
          overdue: false,
          progress: { closed: 0, total: 1 },
          issues: [{ id: 'i3', title: 'Write the notes', reference: 'app#3' }],
        },
      ],
    });

    // Assert
    const lines = text.split('\n');
    const at = lines.indexOf('Milestones due today and overdue:');
    expect(lines[at - 2]).toBe('  5f607182  due 2026-12-10      inbox  Book flights');
    expect(lines.slice(at - 1, at + 8)).toEqual([
      '',
      'Milestones due today and overdue:',
      '  Beta (app, overdue, due 2026-12-01, 1 of 3 issues closed)',
      '    app#1  Fix the login',
      '    6a7b8c9d  Dark mode',
      '  Launch (app, due 2026-12-08, 0 of 1 issue closed)',
      '    app#3  Write the notes',
      '',
      'Pinned notes:',
    ]);
  });

  it('given nothing due or planned, nothing to suggest and no notes, when printed, then it says the day is clear and the notes lists are empty', () => {
    // Act
    const text = formatToday({ ...REPORT, due: [], planned: [], suggestions: [], recentNotes: [], pinnedNotes: [] });

    // Assert
    expect(text).toBe(
      [
        'Today: Tuesday, December 8, 2026',
        '',
        'Due today and overdue:',
        '  Nothing is due or planned: the day is clear.',
        '',
        'Pinned notes:',
        '  None.',
        '',
        'Recent notes:',
        '  None.',
      ].join('\n'),
    );
  });

  it('given nothing due but tasks planned, when printed, then the due part says only that nothing is due', () => {
    // Act
    const text = formatToday({ ...REPORT, due: [], suggestions: [] });

    // Assert
    expect(text.split('\n').slice(2, 8)).toEqual([
      'Due today and overdue:',
      '  Nothing is due.',
      '',
      'Planned for today:',
      '  2c3d4e5f  planned 2026-12-07  home   Sort the post',
      '  3d4e5f60                      inbox  Call mum',
    ]);
  });

  it('given a clear day with suggestions, when printed, then the clear day is said and the suggestions follow', () => {
    // Act
    const text = formatToday({ ...REPORT, due: [], planned: [] });

    // Assert
    expect(text.split('\n').slice(2, 9)).toEqual([
      'Due today and overdue:',
      '  Nothing is due or planned: the day is clear.',
      '',
      'Suggestions (add one with `mosaic today add <task>`):',
      '  4e5f6071  started 2026-12-01  home   Paint the hall',
      '  5f607182  due 2026-12-10      inbox  Book flights',
      '',
    ]);
  });

  it('given an agent device’s report, when printed, then it says notes are not available there', () => {
    // Act
    const text = formatToday({ ...REPORT, recentNotes: null, pinnedNotes: null });

    // Assert
    expect(text.split('\n').slice(-2)).toEqual(['', 'Notes are not available on an agent device.']);
  });
});
