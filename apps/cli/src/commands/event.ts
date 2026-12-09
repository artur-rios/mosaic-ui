import {
  deviceTimeZone,
  describeRepeat,
  Events,
  isCalendarDate,
  isTimeOfDay,
  readRepeatChoice,
  wallClock,
  WEEKDAYS,
  zonedInstant,
  type CalendarEvent,
  type EditEvent,
  type EventInput,
  type EventOccurrence,
  type EventWhen,
  type RepeatChoice,
  type RepeatFrequency,
  type SyncEngine,
  type Weekday,
} from '@mosaic/core';

import { UsageError } from '../output';
import type { Services } from '../services';
import { requireVault, uploaded } from './note';
import { openSync, type OpenedSync } from './sync';

// `mosaic event` (UC-41, FR-CA-02 to FR-CA-04, FR-TR-01): an event of Mosaic's calendar created, changed, shown and
// deleted, with the form's options as flags: the times on this computer's clock, the place, notes, reminders and the
// repeat (every N days, weeks on some days, months or years, ending on a day or after N times). An occurrence of a
// repeating event is named by its original start, as `mosaic calendar --json` gives it, with --occurrence, and changed or
// deleted on its own with --this, or the whole series with --series (AF-03). The calendar is a full device's (§7): an
// agent device is refused. The CLI notifies no reminder: the app does.

type Warn = (code: string, message: string) => void;

const ACTION = 'use the calendar';

/** An event as `mosaic event --json` gives it: kept within a major version (NFR-24). */
export interface EventReport {
  id: string;
  title: string;
  allDay: boolean;
  /** Its start on this computer's clock, YYYY-MM-DDTHH:MM±HH:MM; its day, YYYY-MM-DD, all day. */
  start: string;
  /** Its end, likewise; its day, all day. */
  end: string;
  place: string | null;
  notes: string | null;
  /** Its reminders, in minutes before the start. */
  reminders: number[];
  /** How it repeats; null when it does not. `custom` for a rule the app's form cannot show, kept as written. */
  repeat: { rule: string; timeZone: string; description: string; custom: boolean } | null;
}

/** An occurrence of a repeating event, as --json gives it. */
export interface OccurrenceReport {
  /** Its original start, which names it: what --occurrence takes. */
  occurrence: string;
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  place: string | null;
  notes: string | null;
  reminders: number[];
  /** Whether it was changed on its own (--this). */
  changed: boolean;
}

/** `mosaic event add|edit --json`'s shape. */
export interface EventSavedReport {
  event: EventReport;
  /** Set when one occurrence was changed on its own (--this). */
  occurrence?: OccurrenceReport;
  /** What changed: the whole event, or one occurrence. */
  scope: 'series' | 'occurrence';
  /** Whether the sync after it uploaded the change; else it waits on this computer for the next one. */
  synced: boolean;
}

/** `mosaic event show --json`'s shape. */
export interface EventShownReport {
  event: EventReport;
  occurrence?: OccurrenceReport;
}

/** `mosaic event delete --json`'s shape. */
export interface EventDeletedReport {
  id: string;
  title: string;
  /** `series`: the event went to the Trash; `occurrence`: that occurrence is skipped from now on. */
  scope: 'series' | 'occurrence';
  occurrence?: string;
  synced: boolean;
}

/** The form's options, as flags. */
export interface EventFlags {
  start?: string;
  end?: string;
  date?: string;
  place?: string;
  notes?: string;
  remind?: string;
  repeat?: string;
  every?: string;
  on?: string;
  until?: string;
  count?: string;
}

export interface AddEventOptions extends EventFlags {
  title: string;
}

/** Which occurrence, and whether the change is its own or the whole series'. */
export interface OccurrenceFlags {
  occurrence?: string;
  this?: boolean;
  series?: boolean;
}

export interface EditEventOptions extends EventFlags, OccurrenceFlags {
  event: string;
  title?: string;
}

export interface DeleteEventOptions extends OccurrenceFlags {
  event: string;
}

export interface ShowEventOptions {
  event: string;
  occurrence?: string;
}

const pad = (value: number) => String(Math.abs(value)).padStart(2, '0');

/** An instant on this computer's clock, YYYY-MM-DDTHH:MM with its offset from UTC. */
export function localIso(at: number, zone: string): string {
  const { date, time } = wallClock(at, zone);
  const offset = Math.round((zonedInstant(date, time, 'UTC') - Math.floor(at / 60_000) * 60_000) / 60_000);
  const sign = offset < 0 ? '-' : '+';
  return `${date}T${time}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}

function timesOf(when: EventWhen, zone: string): { allDay: boolean; start: string; end: string } {
  return when.allDay
    ? { allDay: true, start: when.date, end: when.date }
    : { allDay: false, start: localIso(when.start, zone), end: localIso(when.end, zone) };
}

export function eventReport(event: CalendarEvent, zone: string): EventReport {
  return {
    id: event.id,
    title: event.title,
    ...timesOf(event.when, zone),
    place: event.place,
    notes: event.notes,
    reminders: event.reminders,
    repeat:
      event.repeat === null
        ? null
        : {
            ...event.repeat,
            description: describeRepeat(event.repeat, event.when),
            custom: readRepeatChoice(event.repeat) === null,
          },
  };
}

function occurrenceReport(occurrence: EventOccurrence, zone: string): OccurrenceReport {
  return {
    occurrence: occurrence.occurrence ?? '',
    title: occurrence.title,
    ...timesOf(occurrence.when, zone),
    place: occurrence.place,
    notes: occurrence.notes,
    reminders: occurrence.reminders,
    changed: occurrence.changed,
  };
}

const UNITS: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10_080 };

/**
 * The reminders --remind gives, separated by commas: minutes before the start, as 10, 10m, 2h, 1d or 1w; 0 at the start;
 * "none" or nothing for none. A usage error for anything else; one out of bounds the event refuses, saying why.
 */
export function remindersOf(given: string): number[] {
  const text = given.trim().toLowerCase();
  if (text === '' || text === 'none') {
    return [];
  }
  return text.split(',').map((each) => {
    const match = /^(\d+)\s*([mhdw]?)$/u.exec(each.trim());
    if (match === null) {
      throw new UsageError('--remind takes times before the start, separated by commas: 0, 10m, 2h, 1d or 1w.');
    }
    return Number(match[1]) * (UNITS[match[2] === '' ? 'm' : (match[2] ?? 'm')] ?? 1);
  });
}

const WEEKDAY_WORDS: Record<string, Weekday> = {
  monday: 'mon',
  tuesday: 'tue',
  wednesday: 'wed',
  thursday: 'thu',
  friday: 'fri',
  saturday: 'sat',
  sunday: 'sun',
};

function weekdaysOf(given: string): Weekday[] {
  return given
    .split(',')
    .map((each) => each.trim().toLowerCase())
    .filter((each) => each !== '')
    .map((word) => {
      const day = WEEKDAYS.includes(word as Weekday) ? (word as Weekday) : WEEKDAY_WORDS[word];
      if (day === undefined) {
        throw new UsageError('--on takes days of the week, mon to sun, separated by commas.');
      }
      return day;
    });
}

/** The day of the week of `date`. */
function weekdayOf(date: string): Weekday {
  return WEEKDAYS[(new Date(`${date}T12:00:00.000Z`).getUTCDay() + 6) % 7] ?? 'mon';
}

const FREQUENCIES: readonly RepeatFrequency[] = ['daily', 'weekly', 'monthly', 'yearly'];

/** A whole number as given, or NaN, which the event refuses saying why. */
function wholeOf(given: string): number {
  return /^\s*\d+\s*$/u.test(given) ? Number(given) : Number.NaN;
}

/**
 * The repeat the flags give: undefined when --repeat is not given (unchanged), null for --repeat none. A weekly repeat
 * without --on repeats on the day of the week of `firstDay`. Usage errors for flags that do not go together.
 */
export function repeatOf(flags: EventFlags, firstDay: string | null): RepeatChoice | null | undefined {
  const others = [flags.every, flags.on, flags.until, flags.count].some((each) => each !== undefined);
  if (flags.repeat === undefined) {
    if (others) {
      throw new UsageError('--every, --on, --until and --count go with --repeat.');
    }
    return undefined;
  }
  const frequency = flags.repeat.trim().toLowerCase();
  if (frequency === 'none') {
    if (others) {
      throw new UsageError('--repeat none takes no --every, --on, --until or --count.');
    }
    return null;
  }
  if (!FREQUENCIES.includes(frequency as RepeatFrequency)) {
    throw new UsageError('--repeat is daily, weekly, monthly, yearly or none.');
  }
  if (flags.on !== undefined && frequency !== 'weekly') {
    throw new UsageError('--on goes with --repeat weekly.');
  }
  if (flags.until !== undefined && flags.count !== undefined) {
    throw new UsageError('Give --until or --count, not both.');
  }
  const weekdays =
    frequency !== 'weekly'
      ? []
      : flags.on !== undefined
        ? weekdaysOf(flags.on)
        : firstDay === null
          ? []
          : [weekdayOf(firstDay)];
  return {
    frequency: frequency as RepeatFrequency,
    interval: flags.every === undefined ? 1 : wholeOf(flags.every),
    weekdays,
    ends:
      flags.until !== undefined
        ? { kind: 'on', date: flags.until.trim() }
        : flags.count !== undefined
          ? { kind: 'after', count: wholeOf(flags.count) }
          : { kind: 'never' },
  };
}

/** The changes the form's flags give: the times, the place, notes and reminders; the repeat separately. */
function changesOf(flags: EventFlags): EditEvent {
  if (flags.date !== undefined && (flags.start !== undefined || flags.end !== undefined)) {
    throw new UsageError('Give --date for an all-day event, or --start and --end for one at a time, not both.');
  }
  return {
    ...(flags.date === undefined ? {} : { allDay: true, date: flags.date.trim() }),
    ...(flags.start === undefined && flags.end === undefined ? {} : { allDay: false }),
    ...(flags.start === undefined ? {} : { start: flags.start.trim() }),
    ...(flags.end === undefined ? {} : { end: flags.end.trim() }),
    ...(flags.place === undefined ? {} : { place: flags.place }),
    ...(flags.notes === undefined ? {} : { notes: flags.notes }),
    ...(flags.remind === undefined ? {} : { reminders: remindersOf(flags.remind) }),
  };
}

/** An hour after `start`, YYYY-MM-DDTHH:MM on the clock of `zone`: undefined for a start that is not one, refused later. */
function anHourAfter(start: string | undefined, zone: string): string | undefined {
  const match = start === undefined ? null : /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/u.exec(start);
  if (match === null || !isCalendarDate(match[1] ?? '') || !isTimeOfDay(match[2] ?? '')) {
    return undefined;
  }
  const { date, time } = wallClock(zonedInstant(match[1] ?? '', match[2] ?? '', zone) + 3_600_000, zone);
  return `${date}T${time}`;
}

/** The first day `flags` give the event, or null when they give none. */
function firstDayOf(flags: EventFlags): string | null {
  const day = flags.date ?? flags.start?.trim().slice(0, 10);
  return day !== undefined && isCalendarDate(day) ? day : null;
}

/** The key --occurrence names: a day, an original start as `mosaic calendar --json` gives it, or a local time. */
export function occurrenceOf(given: string, zone: string): string {
  const text = given.trim();
  if (isCalendarDate(text)) {
    return text;
  }
  const local = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/u.exec(text);
  if (local !== null && isCalendarDate(local[1] ?? '')) {
    return new Date(zonedInstant(local[1] ?? '', local[2] ?? '', zone)).toISOString();
  }
  const at = Date.parse(text);
  if (Number.isNaN(at) || !/^\d{4}-\d{2}-\d{2}T/u.test(text)) {
    throw new UsageError(
      '--occurrence is the original start of an occurrence: its day, or its time, as `mosaic calendar --json` gives it.',
    );
  }
  return new Date(at).toISOString();
}

/** The scope the occurrence flags give: null for the whole event without --occurrence. */
function scopeOf(flags: OccurrenceFlags): 'this' | 'series' | null {
  if (flags.occurrence === undefined) {
    if (flags.this === true || flags.series === true) {
      throw new UsageError('--this and --series go with --occurrence.');
    }
    return null;
  }
  if ((flags.this === true) === (flags.series === true)) {
    throw new UsageError('With --occurrence, say --this for that occurrence alone, or --series for the whole series.');
  }
  return flags.this === true ? 'this' : 'series';
}

/** The vault's events over this CLI's records and sync. */
export function eventsOver(opened: OpenedSync): Events {
  return new Events({ items: () => Promise.resolve(opened.items), sync: opened.engine, keys: opened.contentKeys });
}

/** Syncs once before the events are read; warns when it could not. */
async function pulled(engine: SyncEngine, warn: Warn): Promise<void> {
  const stale = 'the calendar is as this computer last synced it.';
  const done = await engine.sync();
  if (done.state.status === 'offline') {
    warn('calendar-out-of-date', `The server cannot be reached: ${stale}`);
  } else if (done.state.status !== 'synced') {
    warn('calendar-out-of-date', `The sync did not finish: ${stale}`);
  }
}

/** Runs `work` over the vault's events after one sync, on a full device only (§7). */
async function overEvents<T>(
  services: Services,
  warn: Warn,
  work: (events: Events, opened: OpenedSync) => Promise<T>,
): Promise<T> {
  const opened = await openSync(services, warn, 'sync the calendar');
  try {
    await requireVault(opened.storage, ACTION);
    await pulled(opened.engine, warn);
    return await work(eventsOver(opened), opened);
  } finally {
    opened.close();
  }
}

/**
 * `mosaic event add` (UC-41 steps 1 and 2, FR-CA-02): an event with its title, at a time (--start, --end) or all day
 * (--date), and optionally its place, notes, reminders and repeat, then one sync to upload it. Each refusal says why
 * (AF-01), exit 2. An agent device is refused.
 */
export async function addEvent(services: Services, warn: Warn, options: AddEventOptions): Promise<EventSavedReport> {
  const changes = changesOf(options);
  const repeat = repeatOf(options, firstDayOf(options));
  return overEvents(services, warn, async (events, opened) => {
    const end = changes.end ?? anHourAfter(changes.start, deviceTimeZone());
    const input: EventInput = {
      title: options.title,
      ...changes,
      ...(end === undefined ? {} : { end }),
      ...(repeat === undefined ? {} : { repeat }),
    };
    const event = await events.create(input);
    return {
      event: eventReport(event, deviceTimeZone()),
      scope: 'series',
      synced: await uploaded(opened.engine, warn, 'created', 'event'),
    };
  });
}

/**
 * `mosaic event edit` (UC-41 step 1, FR-CA-03, AF-03): the event changed by the flags given, the others kept; with
 * --occurrence, that occurrence alone (--this), or the whole series from it (--series: its times are the occurrence's,
 * and the series moves as much). Then one sync to upload it.
 */
export async function editEvent(services: Services, warn: Warn, options: EditEventOptions): Promise<EventSavedReport> {
  const scope = scopeOf(options);
  const flags = changesOf(options);
  return overEvents(services, warn, async (events, opened) => {
    const zone = deviceTimeZone();
    const found = await events.find(options.event);
    const firstDay =
      firstDayOf(options) ?? (found.when.allDay ? found.when.date : wallClock(found.when.start, zone).date);
    const repeat = repeatOf(options, firstDay);
    const changes: EditEvent = {
      ...flags,
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(repeat === undefined ? {} : { repeat }),
    };
    if (scope === 'this') {
      const occurrence = await events.editOccurrence(found.id, occurrenceOf(options.occurrence ?? '', zone), changes);
      return {
        event: eventReport(await events.find(found.id), zone),
        occurrence: occurrenceReport(occurrence, zone),
        scope: 'occurrence',
        synced: await uploaded(opened.engine, warn, 'saved', 'event'),
      };
    }
    const event =
      scope === 'series'
        ? await events.editSeriesFrom(found.id, occurrenceOf(options.occurrence ?? '', zone), changes)
        : await events.edit(found.id, changes);
    return {
      event: eventReport(event, zone),
      scope: 'series',
      synced: await uploaded(opened.engine, warn, 'saved', 'event'),
    };
  });
}

/**
 * `mosaic event delete` (UC-41 AF-02, FR-TR-01): the event to the Trash, its reminders with it, or with --occurrence
 * --this, that occurrence alone, skipped from now on (AF-03). Then one sync to upload it.
 */
export async function deleteEvent(
  services: Services,
  warn: Warn,
  options: DeleteEventOptions,
): Promise<EventDeletedReport> {
  const scope = scopeOf(options);
  return overEvents(services, warn, async (events, opened) => {
    const zone = deviceTimeZone();
    const found = await events.find(options.event);
    if (scope === 'this') {
      const occurrence = await events.deleteOccurrence(found.id, occurrenceOf(options.occurrence ?? '', zone));
      return {
        id: found.id,
        title: occurrence.title,
        scope: 'occurrence',
        occurrence: occurrence.occurrence ?? '',
        synced: await uploaded(opened.engine, warn, 'removed', 'event'),
      };
    }
    if (scope === 'series') {
      // Named by one of its occurrences: it must be one.
      await events.occurrence(found.id, occurrenceOf(options.occurrence ?? '', zone));
    }
    await events.delete(found.id);
    return {
      id: found.id,
      title: found.title,
      scope: 'series',
      synced: await uploaded(opened.engine, warn, 'deleted', 'event'),
    };
  });
}

/** `mosaic event show` (UC-41): the event, or with --occurrence one of its occurrences, after one sync. */
export async function showEvent(services: Services, warn: Warn, options: ShowEventOptions): Promise<EventShownReport> {
  return overEvents(services, warn, async (events) => {
    const zone = deviceTimeZone();
    const event = await events.find(options.event);
    if (options.occurrence === undefined) {
      return { event: eventReport(event, zone) };
    }
    const occurrence = await events.occurrence(event.id, occurrenceOf(options.occurrence, zone));
    return { event: eventReport(event, zone), occurrence: occurrenceReport(occurrence, zone) };
  });
}

// Text --------------------------------------------------------------------------------------------------------------

function whenText({ allDay, start, end }: { allDay: boolean; start: string; end: string }): string {
  if (allDay) {
    return `${start}, all day`;
  }
  const [day, from] = [start.slice(0, 10), start.slice(11, 16)];
  return end.slice(0, 10) === day
    ? `${day} ${from}–${end.slice(11, 16)}`
    : `${day} ${from} to ${end.slice(0, 10)} ${end.slice(11, 16)}`;
}

function remindersText(reminders: readonly number[]): string {
  return reminders
    .map((minutes) =>
      minutes === 0
        ? 'at the start'
        : minutes % 10_080 === 0
          ? `${String(minutes / 10_080)}w before`
          : minutes % 1440 === 0
            ? `${String(minutes / 1440)}d before`
            : minutes % 60 === 0
              ? `${String(minutes / 60)}h before`
              : `${String(minutes)}m before`,
    )
    .join(', ');
}

function detailLines(report: {
  title: string;
  allDay: boolean;
  start: string;
  end: string;
  place: string | null;
  notes: string | null;
  reminders: number[];
}): string[] {
  return [
    report.title,
    `  When: ${whenText(report)}`,
    ...(report.place === null ? [] : [`  Place: ${report.place}`]),
    ...(report.reminders.length === 0 ? [] : [`  Reminders: ${remindersText(report.reminders)}`]),
    ...(report.notes === null ? [] : [`  Notes: ${report.notes}`]),
  ];
}

function eventLines(event: EventReport): string[] {
  return [
    ...detailLines(event),
    ...(event.repeat === null ? [] : [`  Repeats: ${event.repeat.description}`]),
    `  Id: ${event.id}`,
  ];
}

const SYNC_PENDING = ' It uploads at the next `mosaic sync`.';

export function formatEventSaved(report: EventSavedReport): string {
  const pending = report.synced ? '' : SYNC_PENDING;
  if (report.occurrence !== undefined) {
    return [`Changed one occurrence of ${report.event.title}.${pending}`, ...detailLines(report.occurrence)].join('\n');
  }
  return [`Saved the event.${pending}`, ...eventLines(report.event)].join('\n');
}

export function formatEventShown(report: EventShownReport): string {
  if (report.occurrence === undefined) {
    return eventLines(report.event).join('\n');
  }
  return [
    ...detailLines(report.occurrence),
    `  Occurrence: ${report.occurrence.occurrence}${report.occurrence.changed ? ' (changed on its own)' : ''}`,
    `  Of: ${report.event.title}, ${report.event.repeat?.description ?? ''}`,
    `  Id: ${report.event.id}`,
  ].join('\n');
}

export function formatEventDeleted(report: EventDeletedReport): string {
  const pending = report.synced ? '' : SYNC_PENDING;
  return report.scope === 'occurrence'
    ? `Removed the occurrence of ${report.title} at ${report.occurrence ?? ''}: the others stay.${pending}`
    : `Moved the event ${report.title} to the Trash: \`mosaic trash restore ${report.id}\` brings it back.${pending}`;
}
