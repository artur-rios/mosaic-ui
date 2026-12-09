import {
  AgentKeyStore,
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
import { createTask } from './task';
import { formatToday, today, type TodayReport } from './today';

// UC-38 AF-04 in the CLI: `mosaic today` prints the dashboard's lists after one sync, the same as the app's: the open
// tasks due today or overdue, the overdue marked; the recent notes; the pinned notes. Its JSON has a key per section,
// which later use cases add to. An agent device lists its projects' tasks, and no notes (§7).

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

  it('given an agent device, when run, then every key is there, its notes sections null', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });

    // Act
    const report = await today(agent.services, quiet);

    // Assert
    expect(report).toEqual({ date: TODAY, due: [], recentNotes: null, pinnedNotes: null });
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
    recentNotes: [{ itemId: 'n1', path: 'Work/Idea.md', title: 'Idea', changedAt: '2026-12-08T09:00:00.000Z' }],
    pinnedNotes: [{ itemId: 'n2', path: 'Plan.md', title: 'Plan' }],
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
        'Pinned notes:',
        '  Plan.md',
        '',
        'Recent notes:',
        '  Work/Idea.md',
      ].join('\n'),
    );
  });

  it('given nothing due and no notes, when printed, then it says the day is clear and the notes lists are empty', () => {
    // Act
    const text = formatToday({ ...REPORT, due: [], recentNotes: [], pinnedNotes: [] });

    // Assert
    expect(text).toBe(
      [
        'Today: Tuesday, December 8, 2026',
        '',
        'Due today and overdue:',
        '  Nothing is due: the day is clear.',
        '',
        'Pinned notes:',
        '  None.',
        '',
        'Recent notes:',
        '  None.',
      ].join('\n'),
    );
  });

  it('given an agent device’s report, when printed, then it says notes are not available there', () => {
    // Act
    const text = formatToday({ ...REPORT, recentNotes: null, pinnedNotes: null });

    // Assert
    expect(text.split('\n').slice(-2)).toEqual(['', 'Notes are not available on an agent device.']);
  });
});
