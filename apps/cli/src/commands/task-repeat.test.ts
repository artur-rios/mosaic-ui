import {
  DeviceSessionStore,
  firstOccurrence,
  loadOrCreateDeviceKeys,
  localDate,
  RecurrenceDayOfMonthInvalidError,
  RecurrenceDaysInvalidError,
  RecurrenceIntervalInvalidError,
  RecurrenceWeekdayRequiredError,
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
import { createTask, formatTaskRepeated, formatTaskShown, repeatTask, showTask, type RepeatTaskOptions } from './task';

// UC-35 in the CLI (FR-CL-02): `mosaic task repeat <task>` makes a task repeat on days of the week (--weekdays), a day of
// the month (--day-of-month), every N days, weeks or months (--every with --unit) or N days after completion
// (--after-completion), or stops it (--stop), after one sync and then uploaded; a task without a due date gets the first
// one from the rule (step 3). Each refusal is a usage error (AF-01). `mosaic task show` says the rule. An agent device
// makes its projects' tasks repeat: it is not refused.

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

/** A full device with the Inbox, the project Home and the task Water the plants in it, given `due` or none. */
async function withTask(vault: UnlockedVault, { due }: { due?: string } = {}) {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  const created = await createTask(cli.services, quiet, {
    title: 'Water the plants',
    project: 'home',
    ...(due === undefined ? {} : { due }),
    input: true,
  });
  return { ...cli, id: created.task.id };
}

describe('mosaic task repeat (UC-35 main flow, FR-TK-13, FR-TK-14)', () => {
  it('given --weekdays in any case, and a task without a due date, when repeated, then it repeats and is due the first of them', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    const rule = { kind: 'Schedule', weekdays: ['mon', 'wed'] } as const;
    const due = firstOccurrence({ ...rule, weekdays: [...rule.weekdays] }, localDate(new Date()));

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id.slice(0, 8), weekdays: 'Wed, MON' });

    // Assert
    expect(report).toMatchObject({
      task: { title: 'Water the plants', dueDate: due, recurrence: rule },
      action: 'repeating',
      changed: true,
      dueDateSet: due,
      synced: true,
    });
    expect(formatTaskRepeated(report)).toBe(
      `Made the task repeat every week on Monday and Wednesday, and uploaded it. It is due ${due}.`,
    );
  });

  it('given full names of days, when repeated, then they are taken as days of the week', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-18' });

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id, weekdays: 'friday,Sunday' });

    // Assert
    expect(report.task.recurrence).toEqual({ kind: 'Schedule', weekdays: ['fri', 'sun'] });
  });

  it('given a task with a due date, when repeated on a day of the month, then it keeps its due date', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-18' });

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id, dayOfMonth: '31' });

    // Assert
    expect(report).toMatchObject({
      task: { dueDate: '2026-12-18', recurrence: { kind: 'Schedule', dayOfMonth: 31 } },
      dueDateSet: null,
    });
    expect(formatTaskRepeated(report)).toBe(
      'Made the task repeat monthly on day 31 (last day in shorter months), and uploaded it.',
    );
  });

  it.each(['days', 'weeks', 'months'] as const)(
    'given --every 2 --unit %s, when repeated, then it repeats every 2 of them',
    async (unit) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withTask(vault, { due: '2026-12-18' });

      // Act
      const report = await repeatTask(cli.services, quiet, { task: cli.id, every: '2', unit });

      // Assert
      // Every 2 months keeps the due date's day (UC-36).
      expect(report.task.recurrence).toEqual({
        kind: 'Schedule',
        interval: 2,
        intervalUnit: unit,
        ...(unit === 'months' ? { anchorDay: 18 } : {}),
      });
      expect(formatTaskRepeated(report)).toBe(`Made the task repeat every 2 ${unit}, and uploaded it.`);
    },
  );

  it('given --after-completion and no due date, when repeated, then it is due today', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);
    const today = localDate(new Date());

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id, afterCompletion: '3' });

    // Assert
    expect(report).toMatchObject({
      task: { dueDate: today, recurrence: { kind: 'AfterCompletion', daysAfterCompletion: 3 } },
      dueDateSet: today,
    });
  });

  it('given the rule the task has, when repeated again, then nothing changes, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-18' });
    await repeatTask(cli.services, quiet, { task: cli.id, every: '1', unit: 'weeks' });

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id, every: '1', unit: 'weeks' });

    // Assert
    expect(report.changed).toBe(false);
    expect(formatTaskRepeated(report)).toBe('The task repeats every week already.');
  });

  it('given a repeating task, when shown, then its rule is said and in its JSON', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-18' });
    await repeatTask(cli.services, quiet, { task: cli.id, afterCompletion: '1' });

    // Act
    const shown = await showTask(cli.services, quiet, { task: cli.id });

    // Assert
    expect(shown.task.recurrence).toEqual({ kind: 'AfterCompletion', daysAfterCompletion: 1 });
    expect(formatTaskShown(shown).split('\n')).toContain('Repeats 1 day after completion');
  });

  it('given a task that does not repeat, when shown, then no rule is said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const shown = await showTask(cli.services, quiet, { task: cli.id });

    // Assert
    expect(shown.task.recurrence).toBeNull();
    expect(formatTaskShown(shown)).not.toContain('Repeats');
  });

  it('given the server unreachable, when repeated, then it is changed here and a warning says it waits', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-18' });
    const warnings: string[] = [];
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await repeatTask(cli.services, (code) => warnings.push(code), { task: cli.id, dayOfMonth: '1' });

    // Assert
    expect(report.synced).toBe(false);
    expect(formatTaskRepeated(report)).toBe('Made the task repeat monthly on day 1.');
    expect(warnings).toEqual(['projects-out-of-date', 'sync-pending']);
  });
});

describe('mosaic task repeat --stop (UC-35 AF-02, FR-TK-16)', () => {
  it('given a repeating task, when stopped, then it does not repeat and keeps its due date', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-18' });
    await repeatTask(cli.services, quiet, { task: cli.id, weekdays: 'fri' });

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id, stop: true });

    // Assert
    expect(report).toMatchObject({
      task: { dueDate: '2026-12-18', recurrence: null },
      action: 'stopped',
      changed: true,
      dueDateSet: null,
    });
    expect(formatTaskRepeated(report)).toBe('Stopped the task repeating, and uploaded it. The task itself stays.');
  });

  it('given a task that does not repeat, when stopped, then nothing changes, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const report = await repeatTask(cli.services, quiet, { task: cli.id, stop: true });

    // Assert
    expect(report).toMatchObject({ action: 'stopped', changed: false });
    expect(formatTaskRepeated(report)).toBe('The task does not repeat.');
  });
});

describe('mosaic task repeat refused (UC-35 AF-01)', () => {
  it.each<[Omit<RepeatTaskOptions, 'task'>, string]>([
    [
      {},
      'Say how the task repeats: give --weekdays, --day-of-month, --every with --unit, --after-completion, or --stop.',
    ],
    [
      { weekdays: 'mon', dayOfMonth: '3' },
      'Give one of --weekdays, --day-of-month, --every, --after-completion and --stop, not more.',
    ],
    [
      { every: '2', stop: true },
      'Give one of --weekdays, --day-of-month, --every, --after-completion and --stop, not more.',
    ],
    [{ every: '2' }, '--every needs --unit: days, weeks or months.'],
    [{ unit: 'days' }, '--unit goes with --every.'],
    [{ dayOfMonth: '3', unit: 'days' }, '--unit goes with --every.'],
    [{ every: '2', unit: 'years' }, '--unit is days, weeks or months.'],
    [{ weekdays: 'mon,funday' }, 'Days of the week are mon, tue, wed, thu, fri, sat and sun, separated by commas.'],
  ])('given %j, when repeated, then it is refused as a usage error', async (options, message) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const repeating = repeatTask(cli.services, quiet, { task: cli.id, ...options });

    // Assert
    await expect(repeating).rejects.toBeInstanceOf(UsageError);
    await expect(repeating).rejects.toThrow(message);
  });

  it.each<[Omit<RepeatTaskOptions, 'task'>, new () => Error]>([
    [{ weekdays: ' , ' }, RecurrenceWeekdayRequiredError],
    [{ dayOfMonth: '32' }, RecurrenceDayOfMonthInvalidError],
    [{ dayOfMonth: 'last' }, RecurrenceDayOfMonthInvalidError],
    [{ every: '0', unit: 'weeks' }, RecurrenceIntervalInvalidError],
    [{ every: 'two', unit: 'weeks' }, RecurrenceIntervalInvalidError],
    [{ afterCompletion: '-1' }, RecurrenceDaysInvalidError],
  ])(
    'given %j, when repeated, then the rule is refused, saying why, with the usage status',
    async (options, refused) => {
      // Arrange
      const vault = await unlockedVault();
      const cli = await withTask(vault);

      // Act
      const error: unknown = await repeatTask(cli.services, quiet, { task: cli.id, ...options }).catch(
        (caught: unknown) => caught,
      );

      // Assert
      expect(error).toBeInstanceOf(refused);
      expect(exitCodeFor((error as { code: string }).code)).toBe(2);
      const shown = await showTask(cli.services, quiet, { task: cli.id });
      expect(shown.task).toMatchObject({ recurrence: null, dueDate: null });
    },
  );

  it('given a task that is not there, when repeated, then it is refused as not found, with the usage status', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault);

    // Act
    const error: unknown = await repeatTask(cli.services, quiet, { task: 'ffffffff', stop: true }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(TaskNotFoundError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });
});

describe('repeating tasks on an agent device (UC-33 AF-03, §7)', () => {
  it('given an agent device, when it makes a task repeat, then it is not refused as an agent: it looks for the task', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const error: unknown = await repeatTask(agent.services, quiet, { task: 'abc', weekdays: 'mon' }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(TaskNotFoundError);
  });
});
