import ICAL from 'ical.js';

import { isCalendarDate } from '../projects/task-fields';
import { WEEKDAYS, type Weekday } from '../projects/recurrence';
import { EventFieldError } from './event-errors';
import { isTimeZone, wallClock, zonedInstant } from './event-time';

// How an event repeats (UC-41, FR-CA-02, FR-CA-05; the owner's decision of 2026-12-09). The form offers every N days,
// every N weeks on chosen days of the week, every N months on the start's day of the month, or every N years, ending
// never, on a date, or after N occurrences (at most 999, as a task's). The rule is kept as an iCalendar RRULE (RFC 5545)
// with the time zone of the device that set it (§4.13 RepeatRule), one field of the event's record, so a merge keeps
// one device's whole rule, never a mix of two.
//
// The occurrences are counted on the wall clock of the rule's time zone, from the event's start there, by ical.js: a
// 09:00 meeting stays at 09:00 in that zone across daylight-saving changes, and shows at the matching time on a device
// in another zone. They are never stored: they are read lazily, as far as a range of the calendar needs them, and never
// more than MAX_OCCURRENCE_STEPS. An occurrence is named by its original start (its key): the instant, in UTC, of a
// timed event's, the day of an all-day event's. A rule ending on a date ends at the end of that day in the rule's zone,
// written as a UTC time for a timed event and as a date for an all-day one, as RFC 5545 asks.
//
// A rule the form cannot show (another app's, later) is kept as written and described as "Custom repeat"; its
// occurrences are still counted. A rule ical.js cannot read leaves the event as its one occurrence.

/** What the form repeats by. */
export type RepeatFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export const REPEAT_FREQUENCIES: readonly RepeatFrequency[] = ['daily', 'weekly', 'monthly', 'yearly'];

/** When a repetition ends: never, on a day (included), or after a number of occurrences. */
export type RepeatEnd = { kind: 'never' } | { kind: 'on'; date: string } | { kind: 'after'; count: number };

/** A repeat the form shows (the owner's decision of 2026-12-09). */
export interface RepeatChoice {
  frequency: RepeatFrequency;
  /** Every how many days, weeks, months or years: 1 to 999. */
  interval: number;
  /** The days of the week of a weekly repeat, Monday first; empty for the other frequencies. */
  weekdays: Weekday[];
  ends: RepeatEnd;
}

/** How an event repeats, as its record keeps it (§4.13 Event.RepeatRule). */
export interface EventRepeat {
  /** An iCalendar RRULE, without its `RRULE:` name. */
  rule: string;
  /** The IANA time zone of the device that set it, on whose wall clock the occurrences are counted. */
  timeZone: string;
}

/** When an event, or one of its occurrences, is: from a start to an end (instants, ms), or all day on a date. */
export type EventWhen = { allDay: false; start: number; end: number } | { allDay: true; date: string };

/** An occurrence of an event as the rule gives it: its key (its original start) and when it is. */
export interface OccurrenceStart {
  key: string;
  when: EventWhen;
}

/** The most a repeat's interval or count can be, as a task's (UC-35). */
export const MAX_REPEAT_COUNT = 999;

/** The most steps an event's rule is followed for one reading: so no rule, however written, reads forever. */
export const MAX_OCCURRENCE_STEPS = 100_000;

/** AF-01: the interval is not a whole number from 1 to 999. */
export class EventRepeatIntervalInvalidError extends EventFieldError {
  constructor() {
    super(
      'event-repeat-interval-invalid',
      `An event repeats every 1 to ${String(MAX_REPEAT_COUNT)} days, weeks, months or years.`,
      'repeat',
    );
  }
}

/** AF-01: a weekly repeat without a day of the week. */
export class EventRepeatWeekdayRequiredError extends EventFieldError {
  constructor() {
    super('event-repeat-weekday-required', 'Pick at least one day of the week for the event to repeat on.', 'repeat');
  }
}

/** AF-01: the number of occurrences is not a whole number from 1 to 999. */
export class EventRepeatCountInvalidError extends EventFieldError {
  constructor() {
    super(
      'event-repeat-count-invalid',
      `An event repeats 1 to ${String(MAX_REPEAT_COUNT)} times when it ends after a number of times.`,
      'repeat',
    );
  }
}

/** AF-01: the last day is not a day of the calendar, or is before the event's start. */
export class EventRepeatUntilInvalidError extends EventFieldError {
  constructor() {
    super(
      'event-repeat-until-invalid',
      "The repeat's last day is a day of the calendar, written YYYY-MM-DD, not before the event's start.",
      'repeat',
    );
  }
}

/** The repeat is none the form offers. */
export class EventRepeatInvalidError extends EventFieldError {
  constructor() {
    super('event-repeat-invalid', 'An event repeats daily, weekly, monthly or yearly.', 'repeat');
  }
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_REPEAT_COUNT;

/**
 * The choice as the event keeps it (UC-41 step 2), each refusal the EventFieldError of the field `repeat` (AF-01): an
 * interval and a count from 1 to 999, at least one day of the week for a weekly repeat, each once, Monday first, and a
 * last day not before `startDate`, the event's first day.
 */
export function checkRepeatChoice(choice: RepeatChoice, startDate: string): RepeatChoice {
  if (!REPEAT_FREQUENCIES.includes(choice.frequency)) {
    throw new EventRepeatInvalidError();
  }
  if (!isCount(choice.interval)) {
    throw new EventRepeatIntervalInvalidError();
  }
  const weekdays = WEEKDAYS.filter((day) => choice.weekdays.includes(day));
  if (choice.frequency === 'weekly' && weekdays.length === 0) {
    throw new EventRepeatWeekdayRequiredError();
  }
  const { ends } = choice;
  if (ends.kind === 'after' && !isCount(ends.count)) {
    throw new EventRepeatCountInvalidError();
  }
  if (ends.kind === 'on' && (!isCalendarDate(ends.date) || ends.date < startDate)) {
    throw new EventRepeatUntilInvalidError();
  }
  return {
    frequency: choice.frequency,
    interval: choice.interval,
    weekdays: choice.frequency === 'weekly' ? weekdays : [],
    ends,
  };
}

const FREQ: Record<RepeatFrequency, string> = {
  daily: 'DAILY',
  weekly: 'WEEKLY',
  monthly: 'MONTHLY',
  yearly: 'YEARLY',
};
const BYDAY: Record<Weekday, string> = { mon: 'MO', tue: 'TU', wed: 'WE', thu: 'TH', fri: 'FR', sat: 'SA', sun: 'SU' };

const compact = (date: string) => date.replaceAll('-', '');

/** An instant in RFC 5545's UTC form, YYYYMMDDTHHMMSSZ. */
function utcStamp(at: number): string {
  return `${new Date(at).toISOString().slice(0, 19).replaceAll('-', '').replaceAll(':', '')}Z`;
}

/** The first day of `when`, on the clock of `timeZone` for a timed event. */
export function firstDayOf(when: EventWhen, timeZone: string): string {
  return when.allDay ? when.date : wallClock(when.start, timeZone).date;
}

/**
 * The RRULE of `choice` for an event at `when`, set on a device in `timeZone`: its parts in one order (FREQ, INTERVAL
 * when not 1, BYDAY, then UNTIL or COUNT), so two devices that set one choice wrote the same rule. A last day ends at
 * the end of that day in `timeZone`, in UTC for a timed event, as a date for an all-day one.
 */
export function repeatRule(choice: RepeatChoice, when: EventWhen, timeZone: string): string {
  const checked = checkRepeatChoice(choice, firstDayOf(when, timeZone));
  const parts = [`FREQ=${FREQ[checked.frequency]}`];
  if (checked.interval !== 1) {
    parts.push(`INTERVAL=${String(checked.interval)}`);
  }
  if (checked.frequency === 'weekly') {
    parts.push(`BYDAY=${checked.weekdays.map((day) => BYDAY[day]).join(',')}`);
  }
  const { ends } = checked;
  if (ends.kind === 'after') {
    parts.push(`COUNT=${String(ends.count)}`);
  } else if (ends.kind === 'on') {
    parts.push(`UNTIL=${when.allDay ? compact(ends.date) : utcStamp(zonedInstant(ends.date, '23:59:59', timeZone))}`);
  }
  return parts.join(';');
}

const UNTIL_DATE = /^(\d{4})(\d{2})(\d{2})$/u;
const UNTIL_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/u;

/** The day an RRULE's UNTIL is, on the clock of `timeZone` when it is a UTC time; null when it is none. */
function untilDay(value: string, timeZone: string): string | null {
  const date = UNTIL_DATE.exec(value);
  if (date !== null) {
    const day = `${date[1] ?? ''}-${date[2] ?? ''}-${date[3] ?? ''}`;
    return isCalendarDate(day) ? day : null;
  }
  const time = UNTIL_TIME.exec(value);
  if (time === null) {
    return null;
  }
  const day = `${time[1] ?? ''}-${time[2] ?? ''}-${time[3] ?? ''}`;
  if (!isCalendarDate(day)) {
    return null;
  }
  return time[7] === 'Z'
    ? wallClock(Date.parse(`${day}T${time[4] ?? ''}:${time[5] ?? ''}:${time[6] ?? ''}Z`), timeZone).date
    : day;
}

/** The parts of an RRULE, by name; null when it is not NAME=VALUE pairs, each once. */
function ruleParts(rule: string): Map<string, string> | null {
  const parts = new Map<string, string>();
  for (const part of rule.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0 || parts.has(part.slice(0, at))) {
      return null;
    }
    parts.set(part.slice(0, at), part.slice(at + 1));
  }
  return parts;
}

/** The zone the occurrences of `repeat` are counted in: its own, or `fallback` where the device does not know it. */
function zoneOf(repeat: EventRepeat, fallback: string): string {
  return isTimeZone(repeat.timeZone) ? repeat.timeZone : fallback;
}

/**
 * The form's choice that `repeat` is; null when the form cannot show it (a custom repeat, kept
 * as it is): another frequency, a part the form has no control for (BYSETPOS, BYMONTHDAY, an ordinal weekday, an
 * extension), or one it would not write.
 */
export function readRepeatChoice(repeat: EventRepeat): RepeatChoice | null {
  const parts = ruleParts(repeat.rule);
  if (parts === null) {
    return null;
  }
  const known = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL', 'COUNT']);
  if ([...parts.keys()].some((name) => !known.has(name)) || (parts.has('UNTIL') && parts.has('COUNT'))) {
    return null;
  }
  const frequency = REPEAT_FREQUENCIES.find((each) => FREQ[each] === parts.get('FREQ'));
  if (frequency === undefined) {
    return null;
  }
  const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
  const days = parts.get('BYDAY')?.split(',') ?? [];
  const weekdays = WEEKDAYS.filter((day) => days.includes(BYDAY[day]));
  if (weekdays.length !== days.length || (frequency === 'weekly') !== parts.has('BYDAY')) {
    return null;
  }
  let ends: RepeatEnd = { kind: 'never' };
  const until = parts.get('UNTIL');
  const count = parts.get('COUNT');
  if (until !== undefined) {
    const day = untilDay(until, zoneOf(repeat, 'UTC'));
    if (day === null) {
      return null;
    }
    ends = { kind: 'on', date: day };
  } else if (count !== undefined) {
    ends = { kind: 'after', count: Number(count) };
  }
  try {
    return checkRepeatChoice({ frequency, interval, weekdays, ends }, '0000-01-01');
  } catch {
    return null;
  }
}

const UNITS: Record<RepeatFrequency, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
const DAY_NAMES: Record<Weekday, string> = {
  mon: 'Mon',
  tue: 'Tue',
  wed: 'Wed',
  thu: 'Thu',
  fri: 'Fri',
  sat: 'Sat',
  sun: 'Sun',
};

/** How `repeat` reads for an event at `when`, as the form and the CLI say it; "Custom repeat" for a custom rule. */
export function describeRepeat(repeat: EventRepeat, when: EventWhen): string {
  const choice = readRepeatChoice(repeat);
  if (choice === null) {
    return 'Custom repeat';
  }
  const unit = UNITS[choice.frequency];
  const parts = [choice.interval === 1 ? `Every ${unit}` : `Every ${String(choice.interval)} ${unit}s`];
  if (choice.frequency === 'weekly') {
    parts[0] = `${parts[0] ?? ''} on ${choice.weekdays.map((day) => DAY_NAMES[day]).join(', ')}`;
  } else if (choice.frequency === 'monthly') {
    parts[0] = `${parts[0] ?? ''} on day ${String(Number(firstDayOf(when, zoneOf(repeat, 'UTC')).slice(8)))}`;
  }
  if (choice.ends.kind === 'on') {
    parts.push(`until ${choice.ends.date}`);
  } else if (choice.ends.kind === 'after') {
    parts.push(`${String(choice.ends.count)} times`);
  }
  return parts.join(', ');
}

/** The rule of `repeat`, read by ical.js, its end on the wall clock the occurrences are counted on; null if unreadable. */
function recurOf(repeat: EventRepeat, allDay: boolean, timeZone: string): ICAL.Recur | null {
  let recur: ICAL.Recur;
  try {
    recur = ICAL.Recur.fromString(repeat.rule);
  } catch {
    return null;
  }
  if (!['SECONDLY', 'MINUTELY', 'HOURLY', ...Object.values(FREQ)].includes(recur.freq)) {
    return null;
  }
  const until = ruleParts(repeat.rule)?.get('UNTIL');
  if (until !== undefined) {
    const day = untilDay(until, timeZone);
    if (day === null) {
      return null;
    }
    if (allDay) {
      recur.until = ICAL.Time.fromDateString(day);
    } else {
      // A UTC end is read on the zone's wall clock, which the occurrences are counted on; a day alone ends at its end.
      const time = UNTIL_TIME.exec(until);
      const clock =
        time === null
          ? '23:59:59'
          : time[7] === 'Z'
            ? `${wallClock(untilInstant(until), timeZone).time}:59`
            : `${time[4] ?? ''}:${time[5] ?? ''}:${time[6] ?? ''}`;
      recur.until = ICAL.Time.fromDateTimeString(`${day}T${clock}`);
    }
  }
  return recur;
}

/** The instant of an RRULE's UTC UNTIL. */
function untilInstant(until: string): number {
  const time = UNTIL_TIME.exec(until);
  return Date.parse(
    `${time?.[1] ?? ''}-${time?.[2] ?? ''}-${time?.[3] ?? ''}T${time?.[4] ?? ''}:${time?.[5] ?? ''}:${time?.[6] ?? ''}Z`,
  );
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** An ical.js time's day, YYYY-MM-DD. */
function dayOf(time: ICAL.Time): string {
  return `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
}

/** The key that names the occurrence starting at `when`: the UTC instant of a timed start, the day of an all-day one. */
export function occurrenceKey(when: EventWhen): string {
  return when.allDay ? when.date : new Date(when.start).toISOString();
}

/**
 * The occurrences of an event at `when` repeating by `repeat` (FR-CA-05), first to last, lazily: the caller takes as
 * many as it needs. Each lasts as the event does. Without a rule, or with one ical.js cannot read, the event is its
 * one occurrence. `fallbackZone` counts them where the device does not know the rule's zone.
 */
export function* occurrencesOf(
  when: EventWhen,
  repeat: EventRepeat | null,
  fallbackZone: string,
): Generator<OccurrenceStart> {
  const recur = repeat === null ? null : recurOf(repeat, when.allDay, zoneOf(repeat, fallbackZone));
  if (repeat === null || recur === null) {
    yield { key: occurrenceKey(when), when };
    return;
  }
  const zone = zoneOf(repeat, fallbackZone);
  let first: ICAL.Time;
  if (when.allDay) {
    first = ICAL.Time.fromDateString(when.date);
  } else {
    const local = wallClock(when.start, zone);
    first = ICAL.Time.fromDateTimeString(`${local.date}T${local.time}:00`);
  }
  const iterator = recur.iterator(first);
  for (let step = 0; step < MAX_OCCURRENCE_STEPS; step += 1) {
    // ical.js answers nothing once the rule has no more.
    const next = iterator.next() as ICAL.Time | null | undefined;
    if (next === null || next === undefined) {
      return;
    }
    if (when.allDay) {
      const occurrence: EventWhen = { allDay: true, date: dayOf(next) };
      yield { key: occurrenceKey(occurrence), when: occurrence };
    } else {
      const start = zonedInstant(dayOf(next), `${pad(next.hour)}:${pad(next.minute)}:${pad(next.second)}`, zone);
      const occurrence: EventWhen = { allDay: false, start, end: start + (when.end - when.start) };
      yield { key: occurrenceKey(occurrence), when: occurrence };
    }
  }
}
