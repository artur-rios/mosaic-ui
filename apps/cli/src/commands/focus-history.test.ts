import {
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import { createFakeServices } from '../testing';
import { focus, focusHistory, focusPause, focusResume, focusStart, focusStop, formatFocusHistory } from './focus';
import { createProject, makeInbox } from './project';
import { createTask, deleteTask } from './task';
import { deleteFromTrash } from './trash';

// UC-48 in the CLI (FR-CL-02): `mosaic focus history` sums the completed focus sessions of this week, or of today, this
// month or the days --from and --to give, per day, per project and per task, with their total (steps 1 and 2), each
// counting the length it started with, never its pauses (the owner's decision of 2026-12-12). A period without any says
// so (AF-01); a task in the Trash keeps its title and project, marked so, and a task deleted permanently is "deleted
// work item" (AF-02, the owner's decision of 2026-12-10). --json answers its documented shape (FR-CL-03). Options that do
// not go together are refused, exit 2; an agent device is refused, exit 8 (§7).

const closers: (() => void)[] = [];

// Thursday, 10 December 2026, from midnight to midday on every computer’s clock from UTC−9 to UTC+12.
const NOW = new Date('2026-12-10T09:00:00.000Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  for (const close of closers.splice(0)) {
    close();
  }
});

const MINUTE = 60_000;

/** The clock moves on `minutes`, as if the computer waited. */
function wait(minutes: number) {
  vi.setSystemTime(Date.now() + minutes * MINUTE);
}

function listed(id: string, signingPublicKey: Uint8Array, agent: boolean): AccountDevice {
  return {
    id,
    name: 'Laptop',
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
  return { id, services };
}

const quiet = () => undefined;

/** A computer of the vault with "Write the report" in the project Home and "Call the bank" in the Inbox. */
async function withTasks() {
  const vault = await unlockedVault();
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  const { project } = await createProject(cli.services, quiet, { kind: 'normal', name: 'Home', key: 'home' });
  const report = await createTask(cli.services, quiet, { title: 'Write the report', project: 'home', input: false });
  const call = await createTask(cli.services, quiet, { title: 'Call the bank', input: false });
  return { vault, cli, home: project, report: report.task, call: call.task };
}

/** A focus session that runs to its end, `task` given, completed by the next command. */
async function focused(services: Parameters<typeof focus>[0], task?: string) {
  await focusStart(services, quiet, { ...(task === undefined ? {} : { task }), input: false });
  wait(26);
  await focus(services, quiet);
}

describe('mosaic focus history (UC-48 main flow, FR-PO-10)', () => {
  it('given focus sessions completed this week for a task, the Inbox and on their own, when run, then it sums this week per day, project and task, with the total', async () => {
    // Arrange: two sessions for the report today, one paused for 10 minutes on the way; one for the call; one alone.
    const { cli, home, report, call } = await withTasks();
    await focused(cli.services, report.id);
    await focusStart(cli.services, quiet, { task: report.id, input: false });
    wait(5);
    await focusPause(cli.services, quiet);
    wait(10);
    await focusResume(cli.services, quiet);
    wait(21);
    await focused(cli.services, call.id);
    await focused(cli.services);
    await focusStart(cli.services, quiet, { input: false, yes: true });
    await focusStop(cli.services, quiet);

    // Act
    const history = await focusHistory(cli.services, quiet, {});

    // Assert
    const inbox = history.projects.find(({ project }) => project?.name === 'Inbox')?.project;
    expect(history).toEqual({
      period: { kind: 'week', from: '2026-12-07', to: '2026-12-13' },
      totalSeconds: 100 * 60,
      sessions: 4,
      days: [{ date: '2026-12-10', focusSeconds: 100 * 60, sessions: 4 }],
      projects: [
        { project: { id: home.id, key: 'home', name: 'Home' }, focusSeconds: 50 * 60, sessions: 2 },
        { project: inbox, focusSeconds: 25 * 60, sessions: 1 },
        { project: null, focusSeconds: 25 * 60, sessions: 1 },
      ],
      workItems: [
        {
          kind: 'task',
          id: report.id,
          title: 'Write the report',
          inTrash: false,
          project: { id: home.id, key: 'home', name: 'Home' },
          focusSeconds: 50 * 60,
          sessions: 2,
        },
        {
          kind: 'task',
          id: call.id,
          title: 'Call the bank',
          inTrash: false,
          project: inbox,
          focusSeconds: 25 * 60,
          sessions: 1,
        },
        { kind: 'none', id: null, title: null, inTrash: false, project: null, focusSeconds: 25 * 60, sessions: 1 },
      ],
    });
    expect(inbox).toMatchObject({ name: 'Inbox' });
    expect(formatFocusHistory(history)).toBe(
      [
        'Focus from Monday, December 7, 2026 to Sunday, December 13, 2026: 1 h 40 min in 4 sessions.',
        '',
        'By day:',
        '  Thu, Dec 10: 1 h 40 min, 4 sessions',
        '',
        'By project:',
        '  Home: 50 min, 2 sessions',
        '  Inbox: 25 min, 1 session',
        '  No project: 25 min, 1 session',
        '',
        'By work item:',
        '  “Write the report” (Home): 50 min, 2 sessions',
        '  “Call the bank” (Inbox): 25 min, 1 session',
        '  No work item: 25 min, 1 session',
      ].join('\n'),
    );
  });

  it('given sessions completed today, last week and last month, when run with --today, --month and --from --to, then each sums its own days', async () => {
    // Arrange: one session ended on 30 November, one on 3 December, one today.
    const { cli } = await withTasks();
    vi.setSystemTime(new Date('2026-11-30T09:00:00.000Z'));
    await focused(cli.services);
    vi.setSystemTime(new Date('2026-12-03T09:00:00.000Z'));
    await focused(cli.services);
    vi.setSystemTime(NOW);
    await focused(cli.services);

    // Act
    const today = await focusHistory(cli.services, quiet, { today: true });
    const month = await focusHistory(cli.services, quiet, { month: true });
    const week = await focusHistory(cli.services, quiet, { week: true });
    const range = await focusHistory(cli.services, quiet, { from: '2026-11-30', to: '2026-12-03' });

    // Assert
    expect(today).toMatchObject({ period: { kind: 'day', from: '2026-12-10', to: '2026-12-10' }, sessions: 1 });
    expect(month).toMatchObject({ period: { kind: 'month', from: '2026-12-01', to: '2026-12-31' }, sessions: 2 });
    expect(week).toMatchObject({ period: { kind: 'week' }, sessions: 1 });
    expect(range.period).toEqual({ kind: 'range', from: '2026-11-30', to: '2026-12-03' });
    expect(range.days.map(({ date }) => date)).toEqual(['2026-11-30', '2026-12-03']);
    expect(formatFocusHistory(today)).toMatch(/^Focus on Thursday, December 10, 2026: 25 min in 1 session\.\n/u);
  });
});

describe('mosaic focus history with nothing to sum (UC-48 AF-01)', () => {
  it('given no focus session completed this week, a stopped one only, when run, then it says so', async () => {
    // Arrange
    const { cli } = await withTasks();
    await focusStart(cli.services, quiet, { input: false });
    await focusStop(cli.services, quiet);

    // Act
    const history = await focusHistory(cli.services, quiet, {});
    const month = await focusHistory(cli.services, quiet, { from: '2026-11-01', to: '2026-11-30' });

    // Assert
    expect(history).toMatchObject({ totalSeconds: 0, sessions: 0, days: [], projects: [], workItems: [] });
    expect(formatFocusHistory(history)).toBe(
      'No completed focus sessions from Monday, December 7, 2026 to Sunday, December 13, 2026.',
    );
    expect(formatFocusHistory(month)).toBe(
      'No completed focus sessions from Sunday, November 1, 2026 to Monday, November 30, 2026.',
    );
  });
});

describe('mosaic focus history with a task deleted (UC-48 AF-02)', () => {
  it('given one task in the Trash and one deleted permanently, when run, then the first keeps its title and project, in the Trash, and the second is a deleted work item', async () => {
    // Arrange
    const { cli, report, call } = await withTasks();
    await focused(cli.services, report.id);
    await focused(cli.services, call.id);
    await deleteTask(cli.services, quiet, { task: report.id });
    await deleteTask(cli.services, quiet, { task: call.id });
    await deleteFromTrash(cli.services, quiet, { entry: call.id, yes: true, input: false });

    // Act
    const history = await focusHistory(cli.services, quiet, {});

    // Assert
    expect(history.workItems).toEqual([
      {
        kind: 'task',
        id: report.id,
        title: 'Write the report',
        inTrash: true,
        project: expect.objectContaining({ name: 'Home' }) as unknown,
        focusSeconds: 25 * 60,
        sessions: 1,
      },
      { kind: 'deleted', id: null, title: null, inTrash: false, project: null, focusSeconds: 25 * 60, sessions: 1 },
    ]);
    const text = formatFocusHistory(history);
    expect(text).toContain('  “Write the report” (Home, in the Trash): 25 min, 1 session\n');
    expect(text).toContain('  Deleted work item: 25 min, 1 session');
  });
});

describe('mosaic focus history refused', () => {
  it.each([
    [{ today: true, week: true }, 'Pass one of --today, --week, --month, or --from with --to.'],
    [
      { month: true, from: '2026-12-01', to: '2026-12-02' },
      'Pass one of --today, --week, --month, or --from with --to.',
    ],
    [{ from: '2026-12-01' }, 'Pass --to with --from: the last day of the range.'],
    [{ to: '2026-12-01' }, 'Pass --from with --to: the first day of the range.'],
  ])('given %j, when run, then it is refused, exit 2, before anything is read', async (options, message) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const refused = await focusHistory(cli.services, quiet, options).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(UsageError);
    expect((refused as Error).message).toBe(message);
  });

  it.each([
    [{ from: '2026-12-05', to: '2026-12-04' }, 'calendar-range-invalid'],
    [{ from: '5 December', to: '2026-12-04' }, 'calendar-date-invalid'],
  ])('given the range %j, when run, then it is refused, exit 2', async (options, code) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);

    // Act
    const refused = await focusHistory(cli.services, quiet, options).catch((error: unknown) => error);

    // Assert
    expect(refused).toMatchObject({ code });
    expect(exitCodeFor(code)).toBe(2);
  });

  it('given an agent device, when run, then it is refused, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const refused = await focusHistory(agent.services, quiet, {}).catch((error: unknown) => error);

    // Assert
    expect(refused).toMatchObject({
      code: 'agent-device-refused',
      message: 'An agent device cannot use Pomodoro. Use a full device.',
    });
    expect(exitCodeFor('agent-device-refused')).toBe(8);
  });
});
