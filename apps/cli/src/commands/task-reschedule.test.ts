import {
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  RemoteUnavailableError,
  SessionEndedError,
  TaskDateInvalidError,
  TaskNotDueError,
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

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import { createProject, makeInbox } from './project';
import { createTask, formatTaskRescheduled, repeatTask, rescheduleTask } from './task';

// UC-42 in the CLI (FR-CL-02, FR-CA-07): `mosaic task reschedule <task> <date>` moves a task to another day, as a drag on
// the calendar does: its due date that day, its due time kept, its start date moved as far; a repeating task's occurrence
// alone, its rule unchanged (AF-02). After one sync, then uploaded. Each refusal is a usage error. An agent device moves
// its projects' tasks, as it edits them: it is not refused.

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

/** A full device with the Inbox, the project Home and the task Pay rent in it, created with `fields`. */
async function withTask(
  vault: UnlockedVault,
  fields: { due?: string; dueTime?: string; start?: string } = {},
): Promise<Awaited<ReturnType<typeof deviceOf>> & { id: string }> {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  const created = await createTask(cli.services, quiet, { title: 'Pay rent', project: 'home', ...fields, input: true });
  return { ...cli, id: created.task.id };
}

describe('mosaic task reschedule (UC-42 main flow, FR-CA-07)', () => {
  it('given a task due at a time, when moved to another day, then it is due that day at the same time, said and uploaded', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-09', dueTime: '18:30' });

    // Act
    const report = await rescheduleTask(cli.services, quiet, { task: cli.id.slice(0, 8), date: '2026-12-10' });

    // Assert
    expect(report).toMatchObject({
      task: { title: 'Pay rent', dueDate: '2026-12-10', dueTime: '18:30', startDate: null },
      from: '2026-12-09',
      changed: true,
      synced: true,
    });
    expect(formatTaskRescheduled(report)).toBe('Moved the task to 2026-12-10 at 18:30, and uploaded it.');
  });

  it('given a start date, when moved, then the start moves by as many days', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { start: '2026-12-07', due: '2026-12-09' });

    // Act
    const report = await rescheduleTask(cli.services, quiet, { task: cli.id, date: '2026-12-14' });

    // Assert
    expect(report.task).toMatchObject({ startDate: '2026-12-12', dueDate: '2026-12-14' });
    expect(formatTaskRescheduled(report)).toBe(
      'Moved the task to 2026-12-14, and uploaded it. Its start date moved with it, to 2026-12-12.',
    );
  });

  it('given a repeating task, when an occurrence is moved, then only it moves and its rule is unchanged, said (AF-02)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-07' });
    await repeatTask(cli.services, quiet, { task: cli.id, weekdays: 'mon' });

    // Act
    const report = await rescheduleTask(cli.services, quiet, { task: cli.id, date: '2026-12-09' });

    // Assert
    expect(report.task).toMatchObject({ dueDate: '2026-12-09', recurrence: { kind: 'Schedule', weekdays: ['mon'] } });
    expect(formatTaskRescheduled(report)).toBe(
      'Moved the task to 2026-12-09, and uploaded it. Only this occurrence moved: the task still repeats every week on Monday.',
    );
  });

  it('given the day it is due, when moved there, then nothing changes, said', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-09' });

    // Act
    const report = await rescheduleTask(cli.services, quiet, { task: cli.id, date: '2026-12-09' });

    // Assert
    expect(report).toMatchObject({ changed: false, from: '2026-12-09' });
    expect(formatTaskRescheduled(report)).toBe('The task is due 2026-12-09 already.');
  });

  it('given the server unreachable, when moved, then it is moved here and a warning says it waits', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-09' });
    const warnings: string[] = [];
    vault.remote.failNext('listChanges', new RemoteUnavailableError());
    vault.remote.failNext('putItem', new RemoteUnavailableError());

    // Act
    const report = await rescheduleTask(cli.services, (code) => warnings.push(code), {
      task: cli.id,
      date: '2026-12-10',
    });

    // Assert
    expect(report.synced).toBe(false);
    expect(formatTaskRescheduled(report)).toBe('Moved the task to 2026-12-10.');
    expect(warnings).toEqual(['projects-out-of-date', 'sync-pending']);
  });
});

describe('mosaic task reschedule refused', () => {
  it('given a task without a due date, a day that is not one, or no such task, when moved, then each is refused with the usage status', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withTask(vault, { due: '2026-12-09' });
    const undated = await createTask(cli.services, quiet, { title: 'Someday', project: 'home', input: true });

    // Act
    const errors: unknown[] = [
      await rescheduleTask(cli.services, quiet, { task: undated.task.id, date: '2026-12-10' }).catch((e: unknown) => e),
      await rescheduleTask(cli.services, quiet, { task: cli.id, date: '10/12/2026' }).catch((e: unknown) => e),
      await rescheduleTask(cli.services, quiet, { task: 'ffffffff', date: '2026-12-10' }).catch((e: unknown) => e),
    ];

    // Assert
    expect(errors[0]).toBeInstanceOf(TaskNotDueError);
    expect(errors[1]).toBeInstanceOf(TaskDateInvalidError);
    expect(errors[2]).toBeInstanceOf(TaskNotFoundError);
    for (const error of errors) {
      expect(exitCodeFor((error as { code: string }).code)).toBe(2);
    }
  });
});

describe('rescheduling tasks on an agent device (UC-33 AF-03, §7)', () => {
  it('given an agent device, when it moves a task, then it is not refused as an agent: it looks for the task', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const error: unknown = await rescheduleTask(agent.services, quiet, { task: 'abc', date: '2026-12-10' }).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(TaskNotFoundError);
  });
});
