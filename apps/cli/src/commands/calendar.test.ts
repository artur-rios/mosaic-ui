import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  CalendarDateInvalidError,
  CalendarFeedError,
  CalendarRangeInvalidError,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  localDate,
  RecordStoreCalendarFeeds,
  RemoteUnavailableError,
  SessionEndedError,
  shiftDate,
  VaultKeyStore,
  VaultLockedError,
  type AccountDevice,
  type CalendarFeedSource,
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
import { calendar, formatCalendar, type CalendarReport } from './calendar';
import { subscribe } from './calendar-subscriptions';
import { closeIssue, createIssue } from './issue';
import { createProject, makeInbox } from './project';
import { completeTask, createTask, deleteTask } from './task';

// UC-40 in the CLI: `mosaic calendar` prints the calendar's entries day by day after one sync, from today through the
// next 7 days unless --from and --to say otherwise: the work items with a due date, from every project, the Inbox
// included, done ones marked (FR-CA-06). Its JSON gives each entry its kind, so Mosaic's events (UC-41) and the subscribed
// calendars' (UC-43) are added beside the work items. An agent device is refused: the calendar is a full device's (§7).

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
  { agent = false, terminal, source }: { agent?: boolean; terminal?: Terminal; source?: CalendarFeedSource } = {},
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
    ...(source === undefined ? {} : { feedSource: () => source }),
  };
  return { storage, services, folder };
}

const quiet = () => undefined;

/** Today and the days around it on this computer's calendar, as `mosaic calendar` reads them. */
const TODAY = localDate(new Date());
const YESTERDAY = shiftDate(TODAY, -1);
const TOMORROW = shiftDate(TODAY, 1);

async function withHome(vault: UnlockedVault) {
  const cli = await deviceOf(vault);
  await makeInbox(cli.services, quiet);
  await createProject(cli.services, quiet, { kind: 'normal', name: 'Home' });
  return cli;
}

describe('mosaic calendar (UC-40)', () => {
  it('given tasks due in the next days, done or not, with and without a time, and others outside, when run without a range, then it lists those from today through the next 7 days by day, each with its kind, project, time and done state', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const input = false;
    await createTask(cli.services, quiet, { title: 'Pay rent', due: TODAY, dueTime: '18:00', input });
    const { task: tap } = await createTask(cli.services, quiet, {
      title: 'Fix the tap',
      project: 'home',
      due: TOMORROW,
      input,
    });
    await completeTask(cli.services, quiet, { task: tap.id });
    await createTask(cli.services, quiet, { title: 'Last of the week', due: shiftDate(TODAY, 7), input });
    await createTask(cli.services, quiet, { title: 'Too late', due: shiftDate(TODAY, 8), input });
    await createTask(cli.services, quiet, { title: 'Yesterday', due: YESTERDAY, input });
    await createTask(cli.services, quiet, { title: 'Someday', input });

    // Act
    const report = await calendar(cli.services, quiet, {});

    // Assert
    expect(report.from).toBe(TODAY);
    expect(report.to).toBe(shiftDate(TODAY, 7));
    const workItems = report.entries.filter((entry) => entry.kind === 'work-item');
    expect(
      workItems.map((entry) => [entry.kind, entry.title, entry.project.key, entry.date, entry.time, entry.done]),
    ).toEqual([
      ['work-item', 'Pay rent', 'inbox', TODAY, '18:00', false],
      ['work-item', 'Fix the tap', 'home', TOMORROW, null, true],
      ['work-item', 'Last of the week', 'inbox', shiftDate(TODAY, 7), null, false],
    ]);
    expect(Object.keys(report).sort()).toEqual(['entries', 'from', 'to']);
    expect(Object.keys(report.entries[0] ?? {}).sort()).toEqual([
      'closeReason',
      'date',
      'done',
      'id',
      'kind',
      'project',
      'time',
      'title',
    ]);
    expect(Object.keys(workItems[0]?.project ?? {}).sort()).toEqual(['id', 'key', 'name']);
    expect(report.entries[1]?.id).toBe(tap.id);
  });

  it('given issues due, open, closed as completed and closed as not planned, when run, then each is closed with its reason, or open, and printed so, never done (UC-63)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await makeInbox(cli.services, quiet);
    await createProject(cli.services, quiet, { kind: 'issue', name: 'Mosaic app', key: 'app' });
    const issue = { project: 'app', due: '2026-12-08', draft: false, input: false };
    await createIssue(cli.services, quiet, { ...issue, title: 'Fix the login' });
    await createIssue(cli.services, quiet, { ...issue, title: 'Add dark mode' });
    await createIssue(cli.services, quiet, { ...issue, title: 'Sync conflicts' });
    await closeIssue(cli.services, quiet, { issue: 'app#2', notPlanned: false });
    await closeIssue(cli.services, quiet, { issue: 'app#3', notPlanned: true });
    const { task } = await createTask(cli.services, quiet, { title: 'Pay rent', due: '2026-12-08', input: false });
    await completeTask(cli.services, quiet, { task: task.id });

    // Act
    const report = await calendar(cli.services, quiet, { from: '2026-12-08', to: '2026-12-08' });

    // Assert
    const workItems = report.entries.filter((entry) => entry.kind === 'work-item');
    expect(workItems.map((entry) => [entry.title, entry.done, entry.closeReason])).toEqual([
      ['Add dark mode', true, 'Completed'],
      ['Fix the login', false, null],
      ['Pay rent', true, null],
      ['Sync conflicts', true, 'NotPlanned'],
    ]);
    const rows = formatCalendar(report).split('\n').slice(3);
    expect(rows.map((row) => row.replace(/^ {2}\S+ {2}/u, '').replace(/ +/gu, ' '))).toEqual([
      'all day closed — completed app Add dark mode',
      'all day app Fix the login',
      'all day done inbox Pay rent',
      'all day closed — not planned app Sync conflicts',
    ]);
  });

  it('given --from and --to, when run, then it lists the entries of those days, both included', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const input = false;
    for (const [title, due] of [
      ['Before', '2026-11-30'],
      ['First', '2026-12-01'],
      ['Last', '2026-12-31'],
      ['After', '2027-01-01'],
    ] as const) {
      await createTask(cli.services, quiet, { title, due, input });
    }

    // Act
    const report = await calendar(cli.services, quiet, { from: '2026-12-01', to: '2026-12-31' });

    // Assert
    expect(report).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
    expect(report.entries.map((entry) => entry.title)).toEqual(['First', 'Last']);
  });

  it('given only --from, when run, then the range runs through the 7 days after it', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await calendar(cli.services, quiet, { from: '2026-12-28' });

    // Assert
    expect(report).toMatchObject({ from: '2026-12-28', to: '2027-01-04' });
  });

  it('given only --to, when run, then the range starts today', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const report = await calendar(cli.services, quiet, { to: shiftDate(TODAY, 2) });

    // Assert
    expect(report).toMatchObject({ from: TODAY, to: shiftDate(TODAY, 2) });
  });

  it('given a task of a project deleted to the Trash, when run, then it is not listed', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    const { task } = await createTask(cli.services, quiet, {
      title: 'Deleted',
      project: 'home',
      due: TODAY,
      input: false,
    });
    await deleteTask(cli.services, quiet, { task: task.id });

    // Act
    const report = await calendar(cli.services, quiet, {});

    // Assert
    expect(report.entries).toEqual([]);
  });

  it.each([
    [{ from: '2026-02-30' }, CalendarDateInvalidError],
    [{ to: '12/09/2026' }, CalendarDateInvalidError],
    [{ from: '2026-12-09', to: '2026-12-08' }, CalendarRangeInvalidError],
  ])('given the range %j, when run, then it is refused, saying why, exit 2', async (range, refusal) => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);

    // Act
    const error: unknown = await calendar(cli.services, quiet, range).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(refusal);
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it('given the server unreachable, when run, then it lists the entries as this device last synced them, a warning saying so', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await withHome(vault);
    await createTask(cli.services, quiet, { title: 'Pay rent', due: TODAY, input: false });
    const warnings: string[] = [];
    vault.remote.failNext('listChanges', new RemoteUnavailableError());

    // Act
    const report = await calendar(cli.services, (code) => warnings.push(code), {});

    // Assert
    expect(report.entries.map((entry) => entry.title)).toEqual(['Pay rent']);
    expect(warnings).toEqual(['projects-out-of-date']);
  });

  it('given an agent device, when run, then it is refused before it syncs, saying to use a full device, exit 8 (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await deviceOf(vault, { agent: true });
    const warnings: string[] = [];
    vault.remote.failNext('listChanges', new RemoteUnavailableError());

    // Act
    const error: unknown = await calendar(agent.services, (code) => warnings.push(code), {}).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toBeInstanceOf(AgentDeviceRefusedError);
    expect((error as Error).message).toBe('An agent device cannot browse the calendar. Use a full device.');
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
    expect(warnings).toEqual([]);
  });

  it('given a device without the vault’s keys, when run, then it is refused as locked', async () => {
    // Arrange
    const vault = await unlockedVault();
    const cli = await deviceOf(vault);
    await new VaultKeyStore(cli.storage).clear();

    // Act
    const error: unknown = await calendar(cli.services, quiet, {}).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(VaultLockedError);
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
  });
});

describe('mosaic calendar with subscribed calendars (UC-43, FR-CA-09)', () => {
  const ADDRESS = 'https://calendar.example/team.ics';
  const day = (date: string) => date.replaceAll('-', '');

  function teamFeed(title: string): string {
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Example//EN',
      'BEGIN:VEVENT',
      'UID:review@example',
      'DTSTAMP:20261201T000000Z',
      `DTSTART:${day(TOMORROW)}T150000`,
      `DTEND:${day(TOMORROW)}T163000`,
      `SUMMARY:${title}`,
      'LOCATION:Room 4',
      'DESCRIPTION:Bring <b>notes</b>',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
  }

  function provider() {
    const state = { text: teamFeed('Review'), failure: null as Error | null, fetched: 0 };
    const source: CalendarFeedSource = {
      throughServer: false,
      fetch: () => {
        state.fetched += 1;
        return state.failure === null ? Promise.resolve(state.text) : Promise.reject(state.failure);
      },
    };
    return { state, source };
  }

  it('given a subscribed calendar, when run, then its events are entries of their own kind with their calendar, read without fetching again while fresh', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const cli = await deviceOf(vault, { source: feeds.source });
    const { subscription } = await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS });

    // Act
    const report = await calendar(cli.services, quiet, {});

    // Assert
    expect(feeds.state.fetched).toBe(1);
    expect(report.entries).toEqual([
      {
        kind: 'subscribed-event',
        id: 'review@example',
        title: 'Review',
        date: TOMORROW,
        time: '15:00',
        start: expect.stringMatching(new RegExp(`^${TOMORROW}T15:00[+-]\\d{2}:\\d{2}$`, 'u')) as unknown,
        end: expect.stringMatching(new RegExp(`^${TOMORROW}T16:30[+-]\\d{2}:\\d{2}$`, 'u')) as unknown,
        allDay: false,
        place: 'Room 4',
        description: 'Bring <b>notes</b>',
        subscription: { id: subscription.id, name: 'Team' },
      },
    ]);
    expect(formatCalendar(report)).toMatch(/15:00–16:30\s+Team\s+Review \(Room 4\)$/u);
  });

  it('given a subscription fetched long ago whose refresh fails, when run, then its events show as fetched, a warning saying they may be out of date', async () => {
    // Arrange
    const vault = await unlockedVault();
    const feeds = provider();
    const cli = await deviceOf(vault, { source: feeds.source });
    const { subscription } = await subscribe(cli.services, quiet, { name: 'Team', address: ADDRESS });
    const { store } = await cli.services.openDataFolder();
    await new RecordStoreCalendarFeeds(store).fetched(subscription.id, teamFeed('Review'), Date.now() - 3_600_000);
    feeds.state.failure = new CalendarFeedError('unreachable');
    const warnings: string[] = [];

    // Act
    const report = await calendar(cli.services, (code) => warnings.push(code), {});

    // Assert
    expect(feeds.state.fetched).toBe(2);
    expect(report.entries.map(({ title }) => title)).toEqual(['Review']);
    expect(warnings).toEqual(['calendar-subscription-out-of-date']);
  });
});

describe('formatCalendar (UC-40)', () => {
  const PROJECT = { id: 'p1', key: 'inbox', name: 'Inbox' };
  const HOME = { id: 'p2', key: 'home', name: 'Home' };

  it('given entries on two days, when printed, then each day is a heading and its entries rows of id, time, done state, project and title, the days without any left out', () => {
    // Arrange
    const report: CalendarReport = {
      from: '2026-12-07',
      to: '2026-12-14',
      entries: [
        {
          kind: 'work-item',
          id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          title: 'Pay rent',
          project: PROJECT,
          date: '2026-12-08',
          time: null,
          done: true,
          closeReason: null,
        },
        {
          kind: 'work-item',
          id: '1b2c3d4e-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          title: 'Call the bank',
          project: HOME,
          date: '2026-12-08',
          time: '18:00',
          done: false,
          closeReason: null,
        },
        {
          kind: 'work-item',
          id: '2c3d4e5f-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          title: 'Fix the tap',
          project: HOME,
          date: '2026-12-11',
          time: '09:30',
          done: false,
          closeReason: null,
        },
      ],
    };

    // Act
    const text = formatCalendar(report);

    // Assert
    expect(text).toBe(
      [
        'Calendar from Monday, December 7, 2026 to Monday, December 14, 2026',
        '',
        'Tuesday, December 8, 2026',
        '  0a1b2c3d  all day  done  inbox  Pay rent',
        '  1b2c3d4e  18:00          home   Call the bank',
        '',
        'Friday, December 11, 2026',
        '  2c3d4e5f  09:30          home   Fix the tap',
      ].join('\n'),
    );
  });

  it('given no entries, when printed, then it says nothing is on the calendar then', () => {
    // Arrange
    const report: CalendarReport = { from: '2026-12-08', to: '2026-12-08', entries: [] };

    // Act
    const text = formatCalendar(report);

    // Assert
    expect(text).toBe(
      [
        'Calendar from Tuesday, December 8, 2026 to Tuesday, December 8, 2026',
        '',
        'Nothing is on the calendar then.',
      ].join('\n'),
    );
  });
});
