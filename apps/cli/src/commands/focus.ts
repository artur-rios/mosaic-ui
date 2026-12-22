import {
  checkPomodoroSettings,
  DeviceSessionStore,
  LocalDeviceStore,
  focusPeriodOf,
  focusRange,
  formatFocusTime,
  localDate,
  MosaicError,
  PomodoroSessions,
  RecordStorePomodoroNotices,
  remainingMs,
  SessionRunningError,
  type FocusHistory,
  type FocusPeriod,
  type FocusProject,
  type PomodoroSession,
  type PomodoroSettingField,
  type PomodoroSettings,
  type SessionKind,
  type SessionOffer,
  type SessionState,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { requireVault, uploaded } from './note';
import { pulled, vaultProjectsOver } from './project';
import { openSync, type OpenedSync } from './sync';

type Warn = (code: string, message: string) => void;

/**
 * A Pomodoro session in `mosaic focus --json`, `mosaic focus start --json` and `mosaic today --json` (UC-45): kept within
 * a major version (NFR-24).
 */
export interface FocusSessionReport {
  id: string;
  /** `focus`, `short-break` or `long-break` (UC-47). */
  kind: SessionKind;
  /** The task it is for, its title null when this computer does not hold it; null for a session on its own. */
  workItem: { id: string; title: string | null } | null;
  /** `running` or `paused` while on; `stopped` once stopped; `completed` once run to its end (UC-47). */
  state: SessionState;
  /** ISO 8601 in UTC. */
  startedAt: string;
  /** When it ends, ISO 8601 in UTC: the time left is counted from it. */
  endsAt: string;
  /** When it was paused (UC-46), ISO 8601; null while it is not. */
  pausedAt: string | null;
  /** The time left when the command answered, in whole seconds, rounded up; 0 once its end has passed. */
  remainingSeconds: number;
  /** Whether this computer started it. */
  startedHere: boolean;
}

/** What comes next after the session completed last (UC-47 step 4), in `mosaic focus --json`. */
export interface FocusOfferReport {
  /** `short-break` or `long-break` after a focus session, `focus` after a break (AF-02). */
  next: SessionKind;
  /** How long it would run, in minutes, by the Pomodoro settings. */
  minutes: number;
  /** After a focus session, the focus sessions completed today since the last long break, that one included; else 0. */
  focusSessions: number;
  /** The session completed that it follows. */
  after: FocusSessionReport;
  /**
   * After a focus session for a task, the task's completed focus sessions and its estimate, null without one (step 3,
   * AF-03); null otherwise.
   */
  count: { done: number; estimate: number | null } | null;
}

/** `mosaic focus --json`'s shape (UC-45, UC-47): kept within a major version (NFR-24). */
export interface FocusReport {
  /** The session on, or the last one started, its end passed, waiting to be completed; null when none. */
  session: FocusSessionReport | null;
  /** The sessions this command marked completed, their end passed (UC-47 step 2, AF-01); empty when none. */
  completed: FocusSessionReport[];
  /** What comes next, with no session on, after the session completed last; null when nothing is offered. */
  offer: FocusOfferReport | null;
}

/** `mosaic focus start --json`'s shape (UC-45): kept within a major version (NFR-24). */
export interface FocusStartedReport {
  /** The session started, running. */
  session: FocusSessionReport;
  /** The session that was on and was stopped first, with --yes or a yes at the terminal (AF-01); empty when none. */
  stopped: FocusSessionReport[];
  /** Whether it was uploaded; false when it waits on this computer for the next sync (AF-02). */
  synced: boolean;
}

export interface FocusStartOptions {
  /** The task it is for: its id, or the start of it; a session on its own when absent. */
  task?: string;
  /** Stop the session on without asking (AF-01, FR-CL-10). */
  yes?: boolean;
  /** False with --no-input: nobody is asked, so --yes is needed. */
  input: boolean;
}

/** The person asked answered no: the session on keeps running, nothing started (AF-01). */
export class FocusStartCancelledError extends MosaicError {
  constructor() {
    super('focus-start-cancelled', 'Nothing changed: the session on keeps running.');
  }
}

/** The time left at `now` as minutes and seconds, `m:ss`. */
function clockOf(seconds: number): string {
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

export function focusSessionReport(session: PomodoroSession, now = new Date()): FocusSessionReport {
  return {
    id: session.id,
    kind: session.kind,
    workItem: session.workItem,
    state: session.state,
    startedAt: session.startedAt.toISOString(),
    endsAt: session.endsAt.toISOString(),
    pausedAt: session.pausedAt?.toISOString() ?? null,
    remainingSeconds: Math.ceil(remainingMs(session, now) / 1000),
    startedHere: session.startedHere,
  };
}

/** The vault's Pomodoro sessions over a command's sync, its tasks named by the vault's work items. */
export function pomodoroOver(opened: OpenedSync): PomodoroSessions {
  const { workItems } = vaultProjectsOver(opened);
  return new PomodoroSessions({
    items: () => Promise.resolve(opened.items),
    sync: opened.engine,
    keys: opened.contentKeys,
    workItems: () => workItems,
    // This computer's identifier: its session's, or, keeping the vault on itself, its own (UC-54).
    deviceId: async () =>
      (await new DeviceSessionStore(opened.storage).load())?.deviceId ??
      (await new LocalDeviceStore(opened.storage).load()),
    deviceName: (deviceId) => opened.engine.deviceName(deviceId),
    notices: () => Promise.resolve(new RecordStorePomodoroNotices(opened.folder.store)),
  });
}

/**
 * Settles the sessions a sync brought together (the owner's decision of 2026-12-10), marks completed those whose end has
 * passed (UC-47 step 2, AF-01), uploading both, and says once why a session this computer started was stopped by a later
 * one: what every command reading the sessions does after its sync. Answers the sessions it completed.
 */
export async function settledSessions(
  opened: OpenedSync,
  sessions: PomodoroSessions,
  warn: Warn,
): Promise<PomodoroSession[]> {
  const stopped = await sessions.settle();
  const completed = await sessions.complete();
  if (stopped.length > 0 || completed.length > 0) {
    // What cannot go up now waits for the next sync: every device settles and completes alike meanwhile.
    await opened.engine.sync().catch(() => undefined);
  }
  const notice = await sessions.superseded();
  if (notice !== null) {
    warn(
      'focus-session-stopped',
      `The focus session started here at ${notice.session.startedAt.toISOString()} was stopped: a session started later on ${notice.by.deviceName}.`,
    );
    await sessions.dismissSuperseded(notice.session.id);
  }
  return completed;
}

async function overSessions<T>(
  services: Services,
  warn: Warn,
  work: (sessions: PomodoroSessions, opened: OpenedSync, completed: PomodoroSession[]) => Promise<T>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync Pomodoro');
  try {
    await requireVault(opened.storage, 'use Pomodoro');
    await pulled(opened.engine, warn);
    const sessions = pomodoroOver(opened);
    const completed = await settledSessions(opened, sessions, warn);
    return await work(sessions, opened, completed);
  } finally {
    opened.close();
  }
}

function offerReport(offer: SessionOffer): FocusOfferReport {
  return {
    next: offer.next,
    minutes: offer.minutes,
    focusSessions: offer.focusSessions,
    after: focusSessionReport(offer.after),
    count: offer.count,
  };
}

/**
 * `mosaic focus` (UC-45, UC-47): the session on after one sync, its time left computed from its end time (FR-PO-03); a
 * session whose end has passed marked completed (AF-01) and uploaded, and what comes next offered after the session
 * completed last (step 4). The CLI never notifies.
 */
export function focus(services: Services, warn: Warn): Promise<FocusReport> {
  return overSessions(services, warn, async (sessions, _opened, completed) => {
    const session = await sessions.current();
    const offer = await sessions.offer();
    return {
      session: session === null ? null : focusSessionReport(session),
      completed: completed.map((each) => focusSessionReport(each)),
      offer: offer === null ? null : offerReport(offer),
    };
  });
}

/**
 * Asks whether to stop the session on at a terminal (AF-01, FR-CL-10). Without a terminal, or with --no-input, fails
 * naming --yes; an answer other than yes cancels.
 */
async function confirmStop(
  services: Services,
  input: boolean,
  on: PomodoroSession,
  starting: 'this one' | 'the break' = 'this one',
): Promise<void> {
  const what = on.kind === 'focus' ? 'A focus session' : 'A break';
  if (!input || !services.terminal.interactive) {
    throw new UsageError(`${what} is on. Pass --yes to stop it and start ${starting}.`);
  }
  const left = clockOf(Math.ceil(remainingMs(on, new Date()) / 1000));
  const answer = await services.terminal.ask(`${what} is on: ${left} left. Stop it and start ${starting}? [y/N] `);
  if (!/^y(es)?$/iu.test(answer.trim())) {
    throw new FocusStartCancelledError();
  }
}

/**
 * `mosaic focus start` (UC-45 steps 1 and 2, FR-PO-01, FR-PO-02): a focus session, alone or for the task given by its id
 * or the start of it, running for the focus length of the Pomodoro settings, after one sync, then one sync to upload it;
 * unreachable, it starts here and uploads at the next sync (AF-02). A session on is stopped first once a person at a
 * terminal said yes, or with --yes (AF-01); answered no, nothing changes. The CLI never notifies the end. An unknown task
 * is refused, exit 2; an agent device, exit 8.
 */
export function focusStart(services: Services, warn: Warn, options: FocusStartOptions): Promise<FocusStartedReport> {
  return overSessions(services, warn, async (sessions, opened) => {
    const workItemId =
      options.task === undefined ? null : (await vaultProjectsOver(opened).workItems.findTask(options.task)).id;
    let started;
    try {
      started = await sessions.start({ workItemId, stopCurrent: options.yes === true });
    } catch (error) {
      if (!(error instanceof SessionRunningError)) {
        throw error;
      }
      await confirmStop(services, options.input, error.session);
      started = await sessions.start({ workItemId, stopCurrent: true });
    }
    return {
      session: focusSessionReport(started.session),
      stopped: started.stopped.map((each) => focusSessionReport(each)),
      synced: await uploaded(opened.engine, warn, 'saved', 'session'),
    };
  });
}

/** `mosaic focus break`'s options (UC-47 step 4). */
export interface FocusBreakOptions {
  /** The break --short or --long names; the one offered when absent, or a short one when none is. */
  kind?: 'short-break' | 'long-break';
  /** Stop the session on without asking (FR-PO-05, FR-CL-10). */
  yes?: boolean;
  /** False with --no-input: nobody is asked, so --yes is needed. */
  input: boolean;
}

/**
 * `mosaic focus break` (UC-47 step 4, FR-PO-08): starts the break offered after the focus session completed last, short or
 * long, or the one `kind` names, or a short one when none is offered, running for its length in the Pomodoro settings,
 * after one sync, then one sync to upload it; unreachable, it starts here and uploads at the next sync. A session on is
 * stopped first once a person at a terminal said yes, or with --yes (FR-PO-05); answered no, nothing changes. An agent
 * device is refused, exit 8.
 */
export function focusBreak(services: Services, warn: Warn, options: FocusBreakOptions): Promise<FocusStartedReport> {
  return overSessions(services, warn, async (sessions, opened) => {
    const offered = (await sessions.offer())?.next;
    const kind = options.kind ?? (offered === 'long-break' ? 'long-break' : 'short-break');
    let started;
    try {
      started = await sessions.start({ kind, stopCurrent: options.yes === true });
    } catch (error) {
      if (!(error instanceof SessionRunningError)) {
        throw error;
      }
      await confirmStop(services, options.input, error.session, 'the break');
      started = await sessions.start({ kind, stopCurrent: true });
    }
    return {
      session: focusSessionReport(started.session),
      stopped: started.stopped.map((each) => focusSessionReport(each)),
      synced: await uploaded(opened.engine, warn, 'saved', 'session'),
    };
  });
}

/** `mosaic focus pause --json`, `resume --json` and `stop --json`'s shape (UC-46): kept within a major version (NFR-24). */
export interface FocusChangedReport {
  /** The session changed: paused, running again, or stopped. */
  session: FocusSessionReport;
  /** Whether the change was uploaded; false when it waits on this computer for the next sync (AF-02). */
  synced: boolean;
}

/** What `mosaic focus pause`, `resume` and `stop` do to the session on (UC-46 steps 1 to 3). */
export type FocusChange = 'pause' | 'resume' | 'stop';

function focusChange(services: Services, warn: Warn, change: FocusChange): Promise<FocusChangedReport> {
  return overSessions(services, warn, async (sessions, opened) => {
    const session = await sessions[change]();
    return {
      session: focusSessionReport(session),
      synced: await uploaded(opened.engine, warn, 'saved', 'session'),
    };
  });
}

/**
 * `mosaic focus pause` (UC-46 step 1, FR-PO-06): the session on is paused after one sync, its time left kept from now,
 * then one sync uploads it; unreachable, it is paused here and uploads at the next sync (AF-02). Refused, exit 2, when
 * none is on (`pomodoro-session-not-on`) or it is paused already (`pomodoro-session-already-paused`); an agent device,
 * exit 8.
 */
export function focusPause(services: Services, warn: Warn): Promise<FocusChangedReport> {
  return focusChange(services, warn, 'pause');
}

/**
 * `mosaic focus resume` (UC-46 step 2): the session paused runs again until now plus its time left, as `focusPause` is
 * synced. Refused, exit 2, when none is on or it is running (`pomodoro-session-not-paused`); an agent device, exit 8.
 */
export function focusResume(services: Services, warn: Warn): Promise<FocusChangedReport> {
  return focusChange(services, warn, 'resume');
}

/**
 * `mosaic focus stop` (UC-46 step 3): the session on, running or paused, is stopped, never counted, as `focusPause` is
 * synced. Refused, exit 2, when none is on; an agent device, exit 8.
 */
export function focusStop(services: Services, warn: Warn): Promise<FocusChangedReport> {
  return focusChange(services, warn, 'stop');
}

/** `mosaic focus history`'s options (UC-48 step 1): one period, this week when none is given. */
export interface FocusHistoryOptions {
  today?: boolean;
  week?: boolean;
  month?: boolean;
  /** --from: the range's first day, YYYY-MM-DD, with --to. */
  from?: string;
  /** --to: the range's last day, included, with --from. */
  to?: string;
}

/** A sum of focus in `mosaic focus history --json`: its time in whole seconds, and the completed focus sessions. */
interface FocusSumReport {
  focusSeconds: number;
  sessions: number;
}

/** `mosaic focus history --json`'s shape (UC-48): kept within a major version (NFR-24). */
export interface FocusHistoryReport {
  /** `day` (--today), `week`, `month` or `range` (--from and --to), and its first and last days, both included. */
  period: FocusPeriod;
  /** The focus time of the period, in whole seconds: 0 when it has none (AF-01). */
  totalSeconds: number;
  /** The completed focus sessions it adds up. */
  sessions: number;
  /** Each day with focus, YYYY-MM-DD on this computer's calendar, in order. */
  days: (FocusSumReport & { date: string })[];
  /** Each project with focus, the most first; null for the sessions of no project, last. */
  projects: (FocusSumReport & { project: FocusProject | null })[];
  /**
   * Each task with focus, the most first (`task`: its id, title, project, and whether it is in the Trash); then the
   * tasks deleted permanently or purged together (`deleted`), then the sessions for no task (`none`).
   */
  workItems: (FocusSumReport & {
    kind: 'task' | 'deleted' | 'none';
    id: string | null;
    title: string | null;
    inTrash: boolean;
    project: FocusProject | null;
  })[];
}

/** The period the options name (UC-48 step 1): this week on this computer's calendar when none is. */
function focusPeriodFrom(options: FocusHistoryOptions): FocusPeriod {
  const presets = (['today', 'week', 'month'] as const).filter((each) => options[each] === true);
  const range = options.from !== undefined || options.to !== undefined;
  if (presets.length + (range ? 1 : 0) > 1) {
    throw new UsageError('Pass one of --today, --week, --month, or --from with --to.');
  }
  if (range) {
    if (options.to === undefined) {
      throw new UsageError('Pass --to with --from: the last day of the range.');
    }
    if (options.from === undefined) {
      throw new UsageError('Pass --from with --to: the first day of the range.');
    }
    return focusRange(options.from, options.to);
  }
  const today = localDate(new Date());
  return focusPeriodOf(presets[0] === 'today' ? 'day' : (presets[0] ?? 'week'), today);
}

const seconds = (ms: number) => Math.round(ms / 1000);

function historyReport(history: FocusHistory): FocusHistoryReport {
  return {
    period: history.period,
    totalSeconds: seconds(history.total.focusMs),
    sessions: history.total.sessions,
    days: history.days.map(({ date, focusMs, sessions }) => ({ date, focusSeconds: seconds(focusMs), sessions })),
    projects: history.projects.map(({ project, focusMs, sessions }) => ({
      project,
      focusSeconds: seconds(focusMs),
      sessions,
    })),
    workItems: history.workItems.map(({ workItem, focusMs, sessions }) => ({
      kind: workItem.kind,
      id: workItem.kind === 'task' ? workItem.id : null,
      title: workItem.kind === 'task' ? workItem.title : null,
      inTrash: workItem.kind === 'task' && workItem.trashed,
      project: workItem.kind === 'task' ? workItem.project : null,
      focusSeconds: seconds(focusMs),
      sessions,
    })),
  };
}

/**
 * `mosaic focus history` (UC-48, FR-PO-10): the completed focus sessions of this week, or of today, this month or the
 * days --from and --to give, on this computer's calendar, summed per day, per project and per task, with their total,
 * after one sync; unreachable, as this device last synced them. A session whose end has passed is completed first, as
 * `mosaic focus` does. Options that do not go together, a day that is not one or a range ending before it starts are
 * refused, exit 2, before anything is read; an agent device, exit 8.
 */
export async function focusHistory(
  services: Services,
  warn: Warn,
  options: FocusHistoryOptions,
): Promise<FocusHistoryReport> {
  const period = focusPeriodFrom(options);
  return await overSessions(services, warn, async (sessions) => historyReport(await sessions.history(period)));
}

// The CLI speaks English: its dates read the same on every computer. A day of the calendar is in no time zone.
const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });
const SHORT_DAY = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const noonOf = (date: string) => new Date(`${date}T12:00:00.000Z`);

/** How many sessions, "1 session" or "3 sessions". */
const sessionsOf = (count: number) => `${String(count)} session${count === 1 ? '' : 's'}`;

/** A row of a sum: what it is, its focus time and its sessions. */
const row = (label: string, { focusSeconds, sessions }: FocusSumReport) =>
  `  ${label}: ${formatFocusTime(focusSeconds * 1000)}, ${sessionsOf(sessions)}`;

/** What a task's row is named: its title, its project and whether it is in the Trash, or what stands for it. */
function workItemLabel(each: FocusHistoryReport['workItems'][number]): string {
  if (each.kind !== 'task') {
    return each.kind === 'deleted' ? 'Deleted work item' : 'No work item';
  }
  const where = [...(each.project === null ? [] : [each.project.name]), ...(each.inTrash ? ['in the Trash'] : [])];
  return `“${each.title ?? ''}”${where.length === 0 ? '' : ` (${where.join(', ')})`}`;
}

export function formatFocusHistory(report: FocusHistoryReport): string {
  const { from, to } = report.period;
  const when =
    report.period.kind === 'day'
      ? `on ${DAY.format(noonOf(from))}`
      : `from ${DAY.format(noonOf(from))} to ${DAY.format(noonOf(to))}`;
  if (report.sessions === 0) {
    return `No completed focus sessions ${when}.`;
  }
  return [
    `Focus ${when}: ${formatFocusTime(report.totalSeconds * 1000)} in ${sessionsOf(report.sessions)}.`,
    '',
    'By day:',
    ...report.days.map((day) => row(SHORT_DAY.format(noonOf(day.date)), day)),
    '',
    'By project:',
    ...report.projects.map((each) => row(each.project?.name ?? 'No project', each)),
    '',
    'By work item:',
    ...report.workItems.map((each) => row(workItemLabel(each), each)),
  ].join('\n');
}

const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const KIND_NAMES: Readonly<Record<SessionKind, string>> = {
  focus: 'focus session',
  'short-break': 'short break',
  'long-break': 'long break',
};

/** What a line of a session starts with: `Focus` and its task, or the break it is. */
function labelOf(session: FocusSessionReport): string {
  if (session.kind !== 'focus') {
    return session.kind === 'short-break' ? 'Short break' : 'Long break';
  }
  return session.workItem === null ? 'Focus' : `Focus on “${session.workItem.title ?? 'a task not on this computer'}”`;
}

/** One line of a session: its time left and end, or that it ended or was completed, and its task. */
export function focusLine(session: FocusSessionReport): string {
  const label = labelOf(session);
  const end = TIME.format(new Date(session.endsAt));
  if (session.state === 'paused') {
    return `${label}: paused, ${clockOf(session.remainingSeconds)} left.`;
  }
  if (session.state === 'completed') {
    return `${label}: completed at ${end}.`;
  }
  return session.remainingSeconds > 0
    ? `${label}: ${clockOf(session.remainingSeconds)} left, until ${end}.`
    : `${label}: ended at ${end}.`;
}

/** The lines of what comes next (UC-47 step 4): the session it follows, its task's count, and the command to start it. */
function offerLines(offer: FocusOfferReport): string[] {
  const lines = [focusLine(offer.after)];
  const task = offer.after.workItem;
  if (offer.count !== null && task !== null) {
    const { done, estimate } = offer.count;
    const title = `“${task.title ?? 'a task not on this computer'}”`;
    lines.push(
      estimate === null
        ? `${title}: ${String(done)} session${done === 1 ? '' : 's'} done.`
        : `${title}: ${String(done)} of ${String(estimate)} session${estimate === 1 ? '' : 's'}.`,
    );
  }
  const minutes = `a ${String(offer.minutes)}-minute ${KIND_NAMES[offer.next]}`;
  lines.push(
    offer.next === 'focus'
      ? `Next: ${minutes}. Start it with \`mosaic focus start\`.`
      : `Next: ${minutes}${offer.next === 'long-break' ? `, after ${String(offer.focusSessions)} focus sessions today` : ''}. Start it with \`mosaic focus break\`.`,
  );
  return lines;
}

export function formatFocus(report: FocusReport): string {
  if (report.session !== null) {
    return focusLine(report.session);
  }
  return report.offer === null
    ? 'No focus session is on: start one with `mosaic focus start`.'
    : offerLines(report.offer).join('\n');
}

export function formatFocusStarted(report: FocusStartedReport): string {
  const { session } = report;
  const minutes = Math.round((Date.parse(session.endsAt) - Date.parse(session.startedAt)) / 60_000);
  const task = session.workItem === null ? '' : ` for “${session.workItem.title ?? 'a task'}”`;
  const end = TIME.format(new Date(session.endsAt));
  const what = `${String(minutes)}-minute ${KIND_NAMES[session.kind]}${task}`;
  const lines = report.stopped.length === 0 ? [] : ['Stopped the session that was on.'];
  lines.push(
    report.synced
      ? `Started a ${what}, ending at ${end}, and uploaded it.`
      : `Started a ${what}, ending at ${end}: it uploads at the next sync.`,
  );
  return lines.join('\n');
}

export function formatFocusChanged(change: FocusChange, report: FocusChangedReport): string {
  const { session, synced } = report;
  const left = clockOf(session.remainingSeconds);
  const said =
    change === 'pause'
      ? `Paused the ${KIND_NAMES[session.kind]}: ${left} left`
      : change === 'resume'
        ? `Resumed the ${KIND_NAMES[session.kind]}: ${left} left, until ${TIME.format(new Date(session.endsAt))}`
        : `Stopped the ${KIND_NAMES[session.kind]}`;
  return synced ? `${said}, and uploaded it.` : `${said}: it uploads at the next sync.`;
}

/** `mosaic focus settings`'s options (UC-49): the values to change, as typed; none to show the settings. */
export interface FocusSettingsOptions {
  /** --focus: the focus length, in minutes. */
  focus?: string;
  /** --short-break: the short break's length, in minutes. */
  shortBreak?: string;
  /** --long-break: the long break's length, in minutes. */
  longBreak?: string;
  /** --sessions: the focus sessions before a long break. */
  sessions?: string;
}

/** `mosaic focus settings --json`'s shape (UC-49): kept within a major version (NFR-24). */
export interface FocusSettingsReport {
  /** The vault's Pomodoro settings, as they are once the command is done: 25, 5, 15 and 4 until changed. */
  settings: PomodoroSettings;
  /** The values this command changed, in that order; empty when it changed none. */
  changed: PomodoroSettingField[];
  /** Whether the change was uploaded, false when it waits for the next sync; null when nothing changed. */
  synced: boolean | null;
}

const OPTION_FIELDS: readonly [keyof FocusSettingsOptions, PomodoroSettingField][] = [
  ['focus', 'focusMinutes'],
  ['shortBreak', 'shortBreakMinutes'],
  ['longBreak', 'longBreakMinutes'],
  ['sessions', 'sessionsBeforeLongBreak'],
];

/** The changes the options give: each a whole number as typed, or NaN, which the settings refuse saying why (AF-01). */
function settingsChangesOf(options: FocusSettingsOptions): Partial<PomodoroSettings> {
  const changes: Partial<PomodoroSettings> = {};
  for (const [option, field] of OPTION_FIELDS) {
    const typed = options[option];
    if (typed !== undefined) {
      changes[field] = /^\s*\d+\s*$/u.test(typed) ? Number(typed) : Number.NaN;
    }
  }
  return changes;
}

/**
 * `mosaic focus settings` (UC-49, FR-PO-09): the vault's Pomodoro settings after one sync, 25, 5 and 15 minutes and 4
 * sessions until changed (step 1); with --focus, --short-break, --long-break or --sessions, those values changed, the
 * others kept, then one sync to upload them (step 2); unreachable, the change is made here and uploads at the next sync.
 * They apply from the next session started on every device: the session on keeps its end (AF-02). A value that is no
 * whole number from 1 to its most is refused, exit 2, before anything is read (AF-01); an agent device, exit 8.
 */
export async function focusSettings(
  services: Services,
  warn: Warn,
  options: FocusSettingsOptions,
): Promise<FocusSettingsReport> {
  const changes = settingsChangesOf(options);
  checkPomodoroSettings(changes);
  return await overSessions(services, warn, async (sessions, opened) => {
    if (Object.keys(changes).length === 0) {
      return { settings: await sessions.settings(), changed: [], synced: null };
    }
    const { settings, changed } = await sessions.changeSettings(changes);
    return {
      settings,
      changed,
      synced: changed.length === 0 ? null : await uploaded(opened.engine, warn, 'saved', 'change'),
    };
  });
}

const minutesOf = (minutes: number) => `${String(minutes)} minute${minutes === 1 ? '' : 's'}`;

const SETTING_NAMES: Readonly<Record<PomodoroSettingField, string>> = {
  focusMinutes: 'the focus length',
  shortBreakMinutes: 'the short break',
  longBreakMinutes: 'the long break',
  sessionsBeforeLongBreak: 'the sessions before a long break',
};

/** "a", "a and b", "a, b and c". */
function listOf(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

export function formatFocusSettings(report: FocusSettingsReport): string {
  const { settings, changed, synced } = report;
  const lines = [
    `Focus: ${minutesOf(settings.focusMinutes)}.`,
    `Short break: ${minutesOf(settings.shortBreakMinutes)}.`,
    `Long break: ${minutesOf(settings.longBreakMinutes)}, after ${String(settings.sessionsBeforeLongBreak)} focus session${settings.sessionsBeforeLongBreak === 1 ? '' : 's'}.`,
  ];
  if (changed.length === 0) {
    return lines.join('\n');
  }
  const what = listOf(changed.map((field) => SETTING_NAMES[field]));
  const saved = `Changed ${what}${synced === true ? ', and uploaded the change.' : ': the change uploads at the next sync.'}`;
  return [saved, ...lines, 'They apply from the next session: a session on keeps its end.'].join('\n');
}
