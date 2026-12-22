import { afterEach, describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { CalendarDateInvalidError, CalendarRangeInvalidError } from '../calendar/calendar';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { Notes } from '../notes/notes';
import { VaultInbox } from '../projects/inbox';
import { Projects } from '../projects/projects';
import { WorkItems } from '../projects/work-items';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { storedKeyRing } from '../sync/sync-sources';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault, type UnlockedVault } from '../testing/unlocked-vault';
import { VaultTrash } from '../trash/vault-trash';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import {
  focusPeriodOf,
  focusRange,
  focusTimeOf,
  formatFocusTime,
  isFocusPreset,
  stepFocusPeriod,
  type FocusPresetPeriod,
} from './focus-history';
import { POMODORO_SESSION_KIND, writeSessionRecord, type SessionRecord } from './session-records';
import { PomodoroSessions } from './sessions';

// UC-48 (FR-PO-10): the focus history. The User picks a period, today, this week (the default) or this month, each
// stepping back and forward, or a range of days (the owner's decision of 2026-12-10), and sees the completed focus sessions
// summed per day, per project and per work item, with their total (steps 1 and 2): never a stopped session nor a break,
// each on the local day it ended, its focus time the length its start kept (the owner's decision of 2026-12-12). A period
// with none says so (AF-01); a work item deleted permanently or purged is "deleted work item", and one in the Trash keeps
// its title and project, marked so (AF-02). An agent device is refused: Pomodoro is a full device's (§7).

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const MINUTE = 60_000;

/** An instant in UTC, written without its zone: `at('2026-12-09T10:00')`. */
const at = (local: string) => Date.parse(`${local}:00.000Z`);

interface Device {
  workItems: WorkItems;
  projects: Projects;
  trash: VaultTrash;
  sessions: PomodoroSessions;
  engine: SyncEngine;
  items: RecordStoreSyncItems;
}

async function device(
  vault: UnlockedVault,
  clock: FakeClock,
  { timeZone = 'UTC', agent = false }: { timeZone?: string; agent?: boolean } = {},
): Promise<Device> {
  const storage = new MemorySecureStorage();
  await new VaultKeyStore(storage).save(vault.keys);
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  vault.remote.addDevice({
    id,
    name: 'Laptop',
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: deviceKeys.encryptionPublicKey,
    signingPublicKey: deviceKeys.signingPublicKey,
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const folder = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault: folder, trash: new MemoryVaultStore(clock), clock });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve({ id, signingPrivateKey: deviceKeys.signingPrivateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
  });
  const notes = new Notes({
    vault: () => Promise.resolve(folder),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
  const sessions = new PomodoroSessions({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: agent
      ? { requireFullDevice: (refusal: string) => Promise.reject(new AgentDeviceRefusedError(refusal)) }
      : keys,
    workItems: () => workItems,
    deviceId: () => Promise.resolve(id),
    clock,
    timeZone,
  });
  if (!agent) {
    await new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }).ensure();
  }
  return { workItems, projects, trash: new VaultTrash({ notes, projects, workItems }), sessions, engine, items };
}

async function setUp(options: { timeZone?: string } = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-12T12:00:00.000Z'));
  const laptop = await device(vault, clock, options);
  await laptop.projects.create({ kind: 'Normal', name: 'Home', key: 'home' });
  await laptop.projects.create({ kind: 'Normal', name: 'Garden', key: 'garden' });
  const report = await laptop.workItems.createTask({ project: 'home', title: 'Write the report' });
  const roses = await laptop.workItems.createTask({ project: 'garden', title: 'Prune the roses' });
  return { vault, clock, laptop, report, roses };
}

/** A session of the vault, saved as a device that made it would have: a completed focus session of 25 minutes unless said. */
async function session(on: Device, ended: string, given: Partial<SessionRecord> = {}): Promise<string> {
  const endsAt = at(ended);
  const record: SessionRecord = {
    kind: 'focus',
    workItemId: null,
    startedAt: endsAt - 25 * MINUTE,
    endsAt,
    pausedAt: null,
    state: 'completed',
    deviceId: null,
    supersededBy: null,
    lengthMs: 25 * MINUTE,
    ...given,
  };
  const itemId = crypto.randomUUID();
  await on.engine.save({
    itemId,
    kind: POMODORO_SESSION_KIND,
    name: POMODORO_SESSION_KIND,
    body: writeSessionRecord(record, record.startedAt),
  });
  return itemId;
}

const WEEK: FocusPresetPeriod = { kind: 'week', from: '2026-12-07', to: '2026-12-13' };

describe('the focus history’s periods (UC-48 step 1, the owner’s decision of 2026-12-10)', () => {
  it.each([
    ['day', '2026-12-09', '2026-12-09', '2026-12-09'],
    ['week', '2026-12-09', '2026-12-07', '2026-12-13'],
    ['week', '2026-12-13', '2026-12-07', '2026-12-13'],
    ['week', '2026-12-14', '2026-12-14', '2026-12-20'],
    ['week', '2027-01-01', '2026-12-28', '2027-01-03'],
    ['month', '2026-12-12', '2026-12-01', '2026-12-31'],
    ['month', '2028-02-29', '2028-02-01', '2028-02-29'],
  ] as const)('given the %s of %s, when its period is read, then it runs from %s to %s', (kind, date, from, to) => {
    expect(focusPeriodOf(kind, date)).toEqual({ kind, from, to });
  });

  it.each([
    [focusPeriodOf('day', '2026-12-31'), 1, { kind: 'day', from: '2027-01-01', to: '2027-01-01' }],
    [focusPeriodOf('day', '2026-12-01'), -1, { kind: 'day', from: '2026-11-30', to: '2026-11-30' }],
    [WEEK, 1, { kind: 'week', from: '2026-12-14', to: '2026-12-20' }],
    [WEEK, -1, { kind: 'week', from: '2026-11-30', to: '2026-12-06' }],
    [focusPeriodOf('month', '2026-12-12'), 1, { kind: 'month', from: '2027-01-01', to: '2027-01-31' }],
    [focusPeriodOf('month', '2026-03-31'), -1, { kind: 'month', from: '2026-02-01', to: '2026-02-28' }],
  ] as const)('given %j, when stepped %i, then it is %j', (period, step, stepped) => {
    expect(stepFocusPeriod(period, step)).toEqual(stepped);
  });

  it('given a range of days, when read, then it is that range, which does not step', () => {
    // Act
    const range = focusRange('2026-11-20', '2026-12-05');

    // Assert
    expect(range).toEqual({ kind: 'range', from: '2026-11-20', to: '2026-12-05' });
    expect(isFocusPreset(range)).toBe(false);
    expect(isFocusPreset(WEEK)).toBe(true);
  });

  it('given a range ending before it starts, or a day that is not one, when read, then it is refused', () => {
    expect(() => focusRange('2026-12-05', '2026-12-04')).toThrow(CalendarRangeInvalidError);
    expect(() => focusRange('2026-12-05', '5 December')).toThrow(CalendarDateInvalidError);
  });
});

describe('a focus time in words', () => {
  it.each([
    [0, '0 min'],
    [25 * MINUTE, '25 min'],
    [75 * MINUTE, '1 h 15 min'],
    [120 * MINUTE, '2 h'],
    [59.6 * MINUTE, '1 h'],
  ])('given %i ms, when said, then it is "%s"', (ms, said) => {
    expect(formatFocusTime(ms)).toBe(said);
  });
});

describe('PomodoroSessions.history (UC-48 main flow, FR-PO-10)', () => {
  it('given completed focus sessions on two days for two projects’ work items and on their own, when the week is read, then they are summed per day, per project and per work item, with their total', async () => {
    // Arrange
    const { laptop, report, roses } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: report.id });
    await session(laptop, '2026-12-08T11:00', { workItemId: report.id });
    await session(laptop, '2026-12-08T15:00', { workItemId: roses.id, lengthMs: 50 * MINUTE });
    await session(laptop, '2026-12-10T09:00', { workItemId: report.id });
    await session(laptop, '2026-12-10T10:00');

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    const home = { id: report.projectId, key: 'home', name: 'Home' };
    const garden = { id: roses.projectId, key: 'garden', name: 'Garden' };
    expect(history).toEqual({
      period: WEEK,
      total: { focusMs: 150 * MINUTE, sessions: 5 },
      days: [
        { date: '2026-12-08', focusMs: 100 * MINUTE, sessions: 3 },
        { date: '2026-12-10', focusMs: 50 * MINUTE, sessions: 2 },
      ],
      projects: [
        { project: home, focusMs: 75 * MINUTE, sessions: 3 },
        { project: garden, focusMs: 50 * MINUTE, sessions: 1 },
        { project: null, focusMs: 25 * MINUTE, sessions: 1 },
      ],
      workItems: [
        {
          workItem: { kind: 'task', id: report.id, title: 'Write the report', trashed: false, project: home },
          focusMs: 75 * MINUTE,
          sessions: 3,
        },
        {
          workItem: { kind: 'task', id: roses.id, title: 'Prune the roses', trashed: false, project: garden },
          focusMs: 50 * MINUTE,
          sessions: 1,
        },
        { workItem: { kind: 'none' }, focusMs: 25 * MINUTE, sessions: 1 },
      ],
    });
  });

  it('given the same focus time for two projects and two work items, when read, then they are in order of name and title', async () => {
    // Arrange
    const { laptop, report, roses } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: report.id });
    await session(laptop, '2026-12-08T11:00', { workItemId: roses.id });

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(history.projects.map(({ project }) => project?.name)).toEqual(['Garden', 'Home']);
    expect(history.workItems.map(({ workItem }) => (workItem.kind === 'task' ? workItem.title : null))).toEqual([
      'Prune the roses',
      'Write the report',
    ]);
  });

  it('given stopped, running and paused focus sessions and completed breaks, when read, then only the completed focus sessions count', async () => {
    // Arrange
    const { laptop, report } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: report.id });
    await session(laptop, '2026-12-08T11:00', { workItemId: report.id, state: 'stopped' });
    await session(laptop, '2026-12-08T12:00', { workItemId: report.id, state: 'running' });
    await session(laptop, '2026-12-08T13:00', { state: 'paused', pausedAt: at('2026-12-08T12:50') });
    await session(laptop, '2026-12-08T14:00', { kind: 'short-break', lengthMs: 5 * MINUTE });
    await session(laptop, '2026-12-08T15:00', { kind: 'long-break', lengthMs: 15 * MINUTE });

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(history.total).toEqual({ focusMs: 25 * MINUTE, sessions: 1 });
    expect(history.workItems).toEqual([expect.objectContaining({ focusMs: 25 * MINUTE, sessions: 1 })]);
  });

  it('given a session paused and resumed before it completed, when read, then its focus time is the length it started with, not its start to its end', async () => {
    // Arrange: 25 minutes from 09:00, paused 10 minutes on the way, so it ends at 09:35.
    const { laptop, clock, report } = await setUp();
    clock.set(new Date(at('2026-12-09T09:00')));
    await laptop.sessions.start({ workItemId: report.id });
    clock.advance(5 * MINUTE);
    await laptop.sessions.pause();
    clock.advance(10 * MINUTE);
    await laptop.sessions.resume();
    clock.set(new Date(at('2026-12-09T09:36')));
    const [completed] = await laptop.sessions.complete();

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(completed?.endsAt).toEqual(new Date(at('2026-12-09T09:35')));
    expect(history.total).toEqual({ focusMs: 25 * MINUTE, sessions: 1 });
  });

  it('given a record written before sessions kept their length, when read, then it counts from its start to its end', async () => {
    // Arrange
    const { laptop } = await setUp();
    await session(laptop, '2026-12-09T10:00', { startedAt: at('2026-12-09T09:30'), lengthMs: null });

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(history.total).toEqual({ focusMs: 30 * MINUTE, sessions: 1 });
    expect(focusTimeOf({ lengthMs: null, startedAt: 2_000, endsAt: 1_000 })).toBe(0);
  });

  it('given sessions in the weeks before and after, when this week is read, then only its own count, and stepping reads each', async () => {
    // Arrange
    const { laptop } = await setUp();
    await session(laptop, '2026-12-06T23:59');
    await session(laptop, '2026-12-07T00:00');
    await session(laptop, '2026-12-13T23:59');
    await session(laptop, '2026-12-14T00:00');
    await session(laptop, '2026-12-14T09:00');

    // Act
    const week = await laptop.sessions.history(WEEK);
    const before = await laptop.sessions.history(stepFocusPeriod(WEEK, -1));
    const after = await laptop.sessions.history(stepFocusPeriod(WEEK, 1));

    // Assert
    expect(week.days.map(({ date, sessions }) => [date, sessions])).toEqual([
      ['2026-12-07', 1],
      ['2026-12-13', 1],
    ]);
    expect(before.total.sessions).toBe(1);
    expect(after.days).toEqual([{ date: '2026-12-14', focusMs: 50 * MINUTE, sessions: 2 }]);
  });

  it('given sessions on several days, when today, this month and a range are read, then each sums its own days', async () => {
    // Arrange
    const { laptop } = await setUp();
    await session(laptop, '2026-11-30T10:00');
    await session(laptop, '2026-12-01T10:00');
    await session(laptop, '2026-12-12T10:00');
    await session(laptop, '2026-12-12T11:00');
    await session(laptop, '2026-12-31T10:00');
    await session(laptop, '2027-01-01T10:00');

    // Act
    const today = await laptop.sessions.history(focusPeriodOf('day', '2026-12-12'));
    const month = await laptop.sessions.history(focusPeriodOf('month', '2026-12-12'));
    const range = await laptop.sessions.history(focusRange('2026-11-30', '2026-12-01'));

    // Assert
    expect(today.total.sessions).toBe(2);
    expect(month.total.sessions).toBe(4);
    expect(month.days.map(({ date }) => date)).toEqual(['2026-12-01', '2026-12-12', '2026-12-31']);
    expect(range.days.map(({ date }) => date)).toEqual(['2026-11-30', '2026-12-01']);
  });

  it('given a session that started before midnight and ended after it, when read, then it counts on the day it ended', async () => {
    // Arrange
    const { laptop } = await setUp();
    await session(laptop, '2026-12-09T00:10');

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(history.days).toEqual([{ date: '2026-12-09', focusMs: 25 * MINUTE, sessions: 1 }]);
  });

  it.each([
    ['UTC', '2026-12-08'],
    ['America/Sao_Paulo', '2026-12-07'],
    ['Asia/Tokyo', '2026-12-08'],
  ])(
    'given a session ending at 01:30 UTC on the 8th, when read in %s, then it counts on %s, that zone’s day',
    async (timeZone, day) => {
      // Arrange
      const { laptop } = await setUp({ timeZone });
      await session(laptop, '2026-12-08T01:30');

      // Act
      const history = await laptop.sessions.history(WEEK);

      // Assert
      expect(history.days.map(({ date }) => date)).toEqual([day]);
    },
  );

  it('given a session ending on Sunday night in Tokyo, Sunday afternoon in UTC, when the week after is read in Tokyo, then it counts there', async () => {
    // Arrange: 2026-12-13T16:00 UTC is Monday the 14th at 01:00 in Tokyo.
    const { laptop } = await setUp({ timeZone: 'Asia/Tokyo' });
    await session(laptop, '2026-12-13T16:00');

    // Act
    const week = await laptop.sessions.history(WEEK);
    const after = await laptop.sessions.history(stepFocusPeriod(WEEK, 1));

    // Assert
    expect(week.total.sessions).toBe(0);
    expect(after.days.map(({ date }) => date)).toEqual(['2026-12-14']);
  });

  it('given an agent device, when the history is read, then it is refused: Pomodoro is a full device’s (§7)', async () => {
    // Arrange
    const vault = await unlockedVault();
    const agent = await device(vault, new FakeClock(new Date('2026-12-12T12:00:00.000Z')), { agent: true });

    // Act
    const refused = await agent.sessions.history(WEEK).catch((error: unknown) => error);

    // Assert
    expect(refused).toBeInstanceOf(AgentDeviceRefusedError);
    expect((refused as Error).message).toBe('An agent device cannot use Pomodoro. Use a full device.');
  });
});

describe('a period with no focus (UC-48 AF-01)', () => {
  it('given no completed focus session in the period, when read, then it has no sessions and nothing to list', async () => {
    // Arrange
    const { laptop } = await setUp();
    await session(laptop, '2026-11-30T10:00');
    await session(laptop, '2026-12-08T10:00', { state: 'stopped' });

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(history).toEqual({
      period: WEEK,
      total: { focusMs: 0, sessions: 0 },
      days: [],
      projects: [],
      workItems: [],
    });
  });
});

describe('a session’s work item deleted (UC-48 AF-02, the owner’s decision of 2026-12-10)', () => {
  it('given a work item in the Trash, when read, then it keeps its title and project, marked in the Trash', async () => {
    // Arrange
    const { laptop, report } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: report.id });
    await laptop.workItems.deleteTask(report.id);

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    const home = { id: report.projectId, key: 'home', name: 'Home' };
    expect(history.workItems).toEqual([
      {
        workItem: { kind: 'task', id: report.id, title: 'Write the report', trashed: true, project: home },
        focusMs: 25 * MINUTE,
        sessions: 1,
      },
    ]);
    expect(history.projects).toEqual([{ project: home, focusMs: 25 * MINUTE, sessions: 1 }]);
  });

  it('given a work item deleted to the Trash with its project, when read, then it keeps its title and its project’s name, in the Trash', async () => {
    // Arrange
    const { laptop, roses } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: roses.id });
    await laptop.projects.delete('garden', { workItems: 'trash' });

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(history.workItems[0]?.workItem).toEqual({
      kind: 'task',
      id: roses.id,
      title: 'Prune the roses',
      trashed: true,
      project: { id: roses.projectId, key: 'garden', name: 'Garden' },
    });
  });

  it('given work items deleted permanently, one being deleted and one gone, when read, then their time shows under one "deleted work item", with no project', async () => {
    // Arrange
    const { laptop, report, roses } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: report.id });
    await session(laptop, '2026-12-08T11:00', { workItemId: roses.id });
    await session(laptop, '2026-12-08T12:00', { workItemId: roses.id });
    await laptop.engine.sync();
    await laptop.workItems.deleteTask(report.id);
    await laptop.workItems.deleteTask(roses.id);
    await laptop.engine.sync();
    await laptop.trash.deletePermanently(roses.id);
    await laptop.engine.sync();
    await laptop.trash.deletePermanently(report.id);

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(await laptop.items.get(roses.id)).toBeNull();
    expect((await laptop.items.get(report.id))?.deleting).toBe(true);
    expect(history.workItems).toEqual([{ workItem: { kind: 'deleted' }, focusMs: 75 * MINUTE, sessions: 3 }]);
    expect(history.projects).toEqual([{ project: null, focusMs: 75 * MINUTE, sessions: 3 }]);
  });

  it('given a deleted work item, one in the Trash, one held and sessions on their own, when read, then the work items come first, then "deleted work item", then "No work item"', async () => {
    // Arrange
    const { laptop, report, roses } = await setUp();
    const gone = await laptop.workItems.createTask({ project: 'home', title: 'Call the bank' });
    await session(laptop, '2026-12-08T09:00');
    await session(laptop, '2026-12-08T09:30');
    await session(laptop, '2026-12-08T10:00', { workItemId: gone.id });
    await session(laptop, '2026-12-08T11:00', { workItemId: roses.id });
    await session(laptop, '2026-12-08T12:00', { workItemId: report.id, lengthMs: 10 * MINUTE });
    await laptop.workItems.deleteTask(roses.id);
    await laptop.engine.sync();
    await laptop.workItems.deleteTask(gone.id);
    await laptop.engine.sync();
    await laptop.trash.deletePermanently(gone.id);
    await laptop.engine.sync();

    // Act
    const history = await laptop.sessions.history(WEEK);

    // Assert
    expect(
      history.workItems.map(({ workItem }) => [workItem.kind, 'title' in workItem ? workItem.title : null]),
    ).toEqual([
      ['task', 'Prune the roses'],
      ['task', 'Write the report'],
      ['deleted', null],
      ['none', null],
    ]);
  });

  it('given work items without their own lookup for the history, when read, then a held one is named by its task, with no project', async () => {
    // Arrange
    const { laptop, report } = await setUp();
    await session(laptop, '2026-12-08T10:00', { workItemId: report.id });
    await session(laptop, '2026-12-08T11:00', { workItemId: 'gone' });
    const sessions = new PomodoroSessions({
      items: () => Promise.resolve(laptop.items),
      sync: laptop.engine,
      keys: { requireFullDevice: () => Promise.resolve() },
      workItems: () => ({ task: (id) => laptop.workItems.task(id) }),
      deviceId: () => Promise.resolve(null),
      timeZone: 'UTC',
    });

    // Act
    const history = await sessions.history(WEEK);

    // Assert
    expect(history.workItems.map(({ workItem }) => workItem)).toEqual([
      { kind: 'task', id: report.id, title: 'Write the report', trashed: false, project: null },
      { kind: 'deleted' },
    ]);
  });
});
