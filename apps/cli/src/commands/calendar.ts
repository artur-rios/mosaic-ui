import {
  Calendar,
  checkCalendarRange,
  deviceTimeZone,
  localDate,
  REFRESH_INTERVAL_MS,
  shiftDate,
  type CalendarEntry,
  type CloseReason,
} from '@mosaic/core';

import type { Services } from '../services';
import { subscriptionsOver, warnRefreshFailed } from './calendar-subscriptions';
import { eventsOver, localIso } from './event';
import { requireVault } from './note';
import { pulled, settled, vaultProjectsOver } from './project';
import { openSync } from './sync';
import { reasonText } from './task';

type Warn = (code: string, message: string) => void;

/** How many days after its first the range runs when --to is not given: today through the next 7 days. */
const DAYS_AFTER = 7;

/**
 * A work item on the calendar in `mosaic calendar --json` (UC-40, FR-CA-06): kept within a major version (NFR-24). Every
 * entry has `kind`, `id`, `title`, `date` and `time`, so Mosaic's events (UC-41, `"event"`) and the subscribed
 * calendars' (UC-43, `"subscribed-event"`) are added as entries of their own kinds.
 */
export interface CalendarWorkItemReport {
  kind: 'work-item';
  id: string;
  title: string;
  /** The project it is in. */
  project: { id: string; key: string; name: string };
  /** Its due date, YYYY-MM-DD, a day of the calendar as written, in no time zone. */
  date: string;
  /** Its due time, HH:MM; null when it has none, and shows in the all-day row. */
  time: string | null;
  /** Whether it is done, a task, or closed, an issue (UC-63). */
  done: boolean;
  /** Why a closed issue is closed, `Completed` or `NotPlanned` (UC-63); null for an open one, and for a task. */
  closeReason: CloseReason | null;
}

/**
 * An occurrence of one of Mosaic's events in `mosaic calendar --json` (UC-41, FR-CA-05): kept within a major version
 * (NFR-24). `occurrence` is set for a repeating event's: its original start, which `mosaic event --occurrence` takes.
 */
export interface CalendarEventReport {
  kind: 'event';
  /** The event's id: its occurrences share it. */
  id: string;
  title: string;
  /** The day of its start on this computer's clock, YYYY-MM-DD; an all-day one's day. */
  date: string;
  /** The time of its start on this computer's clock, HH:MM; null all day. */
  time: string | null;
  /** Its start and end on this computer's clock, YYYY-MM-DDTHH:MM±HH:MM; an all-day one's day. */
  start: string;
  end: string;
  allDay: boolean;
  place: string | null;
  occurrence?: string;
}

/**
 * An occurrence of a subscribed calendar's event in `mosaic calendar --json` (UC-43, FR-CA-10): kept within a major
 * version (NFR-24). Read-only: no command changes it. An all-day one of several days is an entry on each of them.
 */
export interface CalendarSubscribedEventReport {
  kind: 'subscribed-event';
  /** The event's UID in its calendar: its occurrences share it. */
  id: string;
  title: string;
  date: string;
  time: string | null;
  /** Its start and end on this computer's clock, YYYY-MM-DDTHH:MM±HH:MM; an all-day one's first and last days. */
  start: string;
  end: string;
  allDay: boolean;
  place: string | null;
  /** Its description, as plain text. */
  description: string | null;
  /** A repeating event's occurrence: its original start, as the calendar gives it. */
  occurrence?: string;
  /** The subscribed calendar it is of. */
  subscription: { id: string; name: string };
}

/** An entry of `mosaic calendar --json`, of one of the calendar's kinds. */
export type CalendarEntryReport = CalendarWorkItemReport | CalendarEventReport | CalendarSubscribedEventReport;

/** `mosaic calendar --json`'s shape (UC-40): kept within a major version (NFR-24). */
export interface CalendarReport {
  /** The range's first day, YYYY-MM-DD: today on this computer's calendar unless --from says another. */
  from: string;
  /** The range's last day, included: 7 days after the first unless --to says another. */
  to: string;
  /** What is on the calendar on those days, by day, those taking the whole day first, then by time, then by title. */
  entries: CalendarEntryReport[];
}

export interface CalendarOptions {
  /** The range's first day, YYYY-MM-DD; today when absent. */
  from?: string;
  /** The range's last day, YYYY-MM-DD; 7 days after the first when absent. */
  to?: string;
}

function entryReport(entry: CalendarEntry, zone: string): CalendarEntryReport {
  if (entry.kind === 'subscribed-event') {
    const { when, uid, lastDate } = entry.event;
    return {
      kind: 'subscribed-event',
      id: uid,
      title: entry.title,
      date: entry.date,
      time: entry.time,
      start: when.allDay ? when.date : localIso(when.start, zone),
      end: when.allDay ? (lastDate ?? when.date) : localIso(when.end, zone),
      allDay: entry.allDay,
      place: entry.place,
      description: entry.description,
      ...(entry.occurrence === null ? {} : { occurrence: entry.occurrence }),
      subscription: { id: entry.subscription.id, name: entry.subscription.name },
    };
  }
  if (entry.kind === 'event') {
    const { when } = entry.event;
    return {
      kind: 'event',
      id: entry.id,
      title: entry.title,
      date: entry.date,
      time: entry.time,
      start: when.allDay ? when.date : localIso(when.start, zone),
      end: when.allDay ? when.date : localIso(when.end, zone),
      allDay: entry.allDay,
      place: entry.place,
      ...(entry.occurrence === null ? {} : { occurrence: entry.occurrence }),
    };
  }
  const { project } = entry;
  return {
    kind: entry.kind,
    id: entry.id,
    title: entry.title,
    project: { id: project.id, key: project.key, name: project.name },
    date: entry.date,
    time: entry.time,
    done: entry.done,
    closeReason: entry.task.kind === 'Issue' && entry.done ? (entry.task.closeReason ?? 'Completed') : null,
  };
}

/**
 * `mosaic calendar` (UC-40): what is on the calendar from --from to --to, both included, after one sync; unreachable, as
 * this device last synced it, a warning saying so. The range is today through the next 7 days by default, today being
 * this computer's day; a day that is not one, or a range that ends before it starts, is refused before anything is
 * read. It lists the work items with a due date, from every project, the Inbox included, done ones too (FR-CA-06), and
 * the occurrences of Mosaic's events whose start is on those days on this computer's clock (UC-41, FR-CA-05), and those
 * of the subscribed calendars' events (UC-43, FR-CA-09): the feeds this computer never fetched, or last refreshed more
 * than 30 minutes ago, as long as an open app waits between its refreshes, are fetched first; one that fails keeps the
 * events fetched before, a warning saying they may be out of date (AF-05). The calendar is a full device's: an agent
 * device is refused before anything is synced (§7).
 */
export async function calendar(services: Services, warn: Warn, options: CalendarOptions): Promise<CalendarReport> {
  const from = options.from ?? localDate(new Date());
  checkCalendarRange(from, options.to ?? from);
  const to = options.to ?? shiftDate(from, DAYS_AFTER);
  const opened = await openSync(services, warn, 'sync');
  try {
    await requireVault(opened.storage, 'browse the calendar');
    await pulled(opened.engine, warn);
    const { projects, workItems } = vaultProjectsOver(opened);
    await settled(opened, projects);
    const events = eventsOver(opened);
    const subscriptions = subscriptionsOver(opened, services);
    for (const result of await subscriptions.refreshDue(REFRESH_INTERVAL_MS)) {
      warnRefreshFailed(warn, result);
    }
    const entries = await new Calendar({
      workItems: () => workItems,
      events: () => events,
      subscriptions: () => subscriptions,
    }).entries(from, to);
    const zone = deviceTimeZone();
    return { from, to, entries: entries.map((entry) => entryReport(entry, zone)) };
  } finally {
    opened.close();
  }
}

// The CLI speaks English: its dates read the same on every computer. A day of the calendar is in no time zone.
const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });

function dayOf(date: string): string {
  return DAY.format(new Date(`${date}T12:00:00.000Z`));
}

/** How much of an id the list shows: what `<task>` takes, as `mosaic task list` shows it. */
const SHORT_ID = 8;

/**
 * Each entry's row: its id, its time or "all day", "done" when done, a closed issue "closed — completed" or "closed — not
 * planned" (UC-63), its project's key, then its title; an event's, its
 * time from start to end, "event" for its kind, and its place after its title; a subscribed calendar's, its calendar's
 * name for its kind.
 */
function entryRows(entries: readonly CalendarEntryReport[]): string[] {
  const cells = entries.map((entry) =>
    entry.kind === 'work-item'
      ? [entry.id.slice(0, SHORT_ID), entry.time ?? 'all day', stateOf(entry), entry.project.key]
      : [entry.id.slice(0, SHORT_ID), timesOf(entry), '', entry.kind === 'event' ? 'event' : entry.subscription.name],
  );
  const widths = (cells[0] ?? []).map((_, column) => Math.max(...cells.map((row) => (row[column] ?? '').length)));
  return entries.map((entry, index) => {
    const row = (cells[index] ?? []).map((cell, column) => cell.padEnd(widths[column] ?? 0));
    const place = entry.kind !== 'work-item' && entry.place !== null ? ` (${entry.place})` : '';
    return `  ${row.join('  ')}  ${entry.title}${place}`;
  });
}

/** A work item's state in its row: "done", a closed issue's "closed — " and its reason (UC-63); nothing while open. */
function stateOf(entry: CalendarWorkItemReport): string {
  if (!entry.done) {
    return '';
  }
  return entry.closeReason === null ? 'done' : `closed — ${reasonText(entry.closeReason)}`;
}

/** An event's time on its day: from its start to its end, the end's day too when it is another; or "all day". */
function timesOf(entry: CalendarEventReport | CalendarSubscribedEventReport): string {
  if (entry.allDay) {
    return 'all day';
  }
  const end =
    entry.end.slice(0, 10) === entry.date
      ? entry.end.slice(11, 16)
      : `${entry.end.slice(0, 10)} ${entry.end.slice(11, 16)}`;
  return `${entry.time ?? ''}–${end}`;
}

export function formatCalendar(report: CalendarReport): string {
  const lines = [`Calendar from ${dayOf(report.from)} to ${dayOf(report.to)}`];
  if (report.entries.length === 0) {
    lines.push('', 'Nothing is on the calendar then.');
    return lines.join('\n');
  }
  const rows = entryRows(report.entries);
  let day: string | null = null;
  for (const [index, entry] of report.entries.entries()) {
    if (entry.date !== day) {
      day = entry.date;
      lines.push('', dayOf(day));
    }
    lines.push(rows[index] ?? '');
  }
  return lines.join('\n');
}
