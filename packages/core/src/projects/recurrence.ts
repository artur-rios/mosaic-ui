import { TaskFieldError } from './task-fields';

// A task's recurrence (UC-35, FR-TK-13, FR-TK-14, the System Requirements Document §4.11 Recurrence): how a task repeats,
// kept as one field of its work item's record (`recurrence`, work-item-records.ts), so a merge takes one device's whole
// rule, never a mix of two. A rule is one of:
//
//   { kind: 'Schedule', weekdays }                 every week on those days of the week, Monday first
//   { kind: 'Schedule', dayOfMonth }               every month on that day, 1 to 31; a month without it, on its last day
//   { kind: 'Schedule', interval, intervalUnit }   every N days, weeks or months, counted from the task's due date; a
//                                                  month on keeps the due date's day, on the last day of a month without it
//   { kind: 'AfterCompletion', daysAfterCompletion }  N days after the task was completed
//
// Dates are days of the calendar written YYYY-MM-DD, in no time zone, as a task's due date is: the arithmetic is the
// calendar's, done in UTC so no time zone or daylight saving moves a day. Only tasks repeat (FR-IS-02).

/** A day of the week, as a rule names it. */
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** The days of the week, Monday first, as a rule keeps them. */
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/** What *every N* counts in. */
export type IntervalUnit = 'days' | 'weeks' | 'months';

export const INTERVAL_UNITS: readonly IntervalUnit[] = ['days', 'weeks', 'months'];

/** Every week on the days of the week given (FR-TK-13). */
export interface WeekdaysRecurrence {
  kind: 'Schedule';
  weekdays: Weekday[];
}

/** Every month on the day given, 1 to 31; on the last day of a month without it (FR-TK-13, UC-35 AF-03). */
export interface DayOfMonthRecurrence {
  kind: 'Schedule';
  dayOfMonth: number;
}

/** Every `interval` days, weeks or months, counted from the task's due date (FR-TK-13). */
export interface IntervalRecurrence {
  kind: 'Schedule';
  interval: number;
  intervalUnit: IntervalUnit;
}

/** `daysAfterCompletion` days after the task was completed (FR-TK-14). */
export interface AfterCompletionRecurrence {
  kind: 'AfterCompletion';
  daysAfterCompletion: number;
}

/** How a task repeats (§4.11 Recurrence). */
export type Recurrence = WeekdaysRecurrence | DayOfMonthRecurrence | IntervalRecurrence | AfterCompletionRecurrence;

/** The most an interval or a number of days after completion can be: so every date counted stays in the calendar. */
export const MAX_RECURRENCE_COUNT = 999;

/** AF-01: no day of the week was picked, or one that is no day of the week. */
export class RecurrenceWeekdayRequiredError extends TaskFieldError {
  constructor() {
    super('recurrence-weekday-required', 'Pick at least one day of the week for the task to repeat on.', 'recurrence');
  }
}

/** The day of the month is not a whole number from 1 to 31. */
export class RecurrenceDayOfMonthInvalidError extends TaskFieldError {
  constructor() {
    super('recurrence-day-of-month-invalid', 'The day of the month is a whole number from 1 to 31.', 'recurrence');
  }
}

/** AF-01: the interval is below 1, or not a whole number of days, weeks or months. */
export class RecurrenceIntervalInvalidError extends TaskFieldError {
  constructor() {
    super(
      'recurrence-interval-invalid',
      `The interval is a whole number of days, weeks or months, from 1 to ${String(MAX_RECURRENCE_COUNT)}.`,
      'recurrence',
    );
  }
}

/** AF-01: the number of days after completion is below 1, or not a whole number. */
export class RecurrenceDaysInvalidError extends TaskFieldError {
  constructor() {
    super(
      'recurrence-days-invalid',
      `The days after completion are a whole number from 1 to ${String(MAX_RECURRENCE_COUNT)}.`,
      'recurrence',
    );
  }
}

/** The rule is none a task can have. */
export class RecurrenceInvalidError extends TaskFieldError {
  constructor() {
    super(
      'recurrence-invalid',
      'A task repeats on days of the week, a day of the month, every N days, weeks or months, or N days after completion.',
      'recurrence',
    );
  }
}

/** FR-IS-02: an issue never repeats. */
export class IssueCannotRepeatError extends TaskFieldError {
  constructor() {
    super('issue-cannot-repeat', 'An issue never repeats: only tasks do.', 'recurrence');
  }
}

const isCount = (value: unknown, most: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= most;

/**
 * The rule as a task keeps it (UC-35 step 3), each refusal the TaskFieldError of the field `recurrence` (AF-01): the days
 * of the week each once, Monday first, at least one; a day of the month from 1 to 31; an interval, or days after
 * completion, a whole number from 1 to MAX_RECURRENCE_COUNT. Its fields in one order, so two devices that wrote one rule
 * wrote the same value.
 */
export function checkRecurrence(given: Recurrence): Recurrence {
  const rule = given as unknown as Record<string, unknown>;
  if (rule.kind === 'AfterCompletion') {
    if (!isCount(rule.daysAfterCompletion, MAX_RECURRENCE_COUNT)) {
      throw new RecurrenceDaysInvalidError();
    }
    return { kind: 'AfterCompletion', daysAfterCompletion: rule.daysAfterCompletion };
  }
  if (rule.kind !== 'Schedule') {
    throw new RecurrenceInvalidError();
  }
  if ('weekdays' in rule) {
    const days = Array.isArray(rule.weekdays) ? (rule.weekdays as unknown[]) : [];
    if (days.length === 0 || days.some((day) => !WEEKDAYS.includes(day as Weekday))) {
      throw new RecurrenceWeekdayRequiredError();
    }
    return { kind: 'Schedule', weekdays: WEEKDAYS.filter((day) => days.includes(day)) };
  }
  if ('dayOfMonth' in rule) {
    if (!isCount(rule.dayOfMonth, 31)) {
      throw new RecurrenceDayOfMonthInvalidError();
    }
    return { kind: 'Schedule', dayOfMonth: rule.dayOfMonth };
  }
  if ('interval' in rule) {
    if (!isCount(rule.interval, MAX_RECURRENCE_COUNT) || !INTERVAL_UNITS.includes(rule.intervalUnit as IntervalUnit)) {
      throw new RecurrenceIntervalInvalidError();
    }
    return { kind: 'Schedule', interval: rule.interval, intervalUnit: rule.intervalUnit as IntervalUnit };
  }
  throw new RecurrenceInvalidError();
}

/** The rule a record's `recurrence` field holds; null for none, and for what is no rule this version reads. */
export function readRecurrence(value: unknown): Recurrence | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  try {
    return checkRecurrence(value as Recurrence);
  } catch {
    return null;
  }
}

const DAY_MS = 86_400_000;

/** A day of the calendar as days since 1970-01-01, and back. */
interface CivilDate {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
}

function parse(date: string): CivilDate {
  const [year, month, day] = date.split('-').map(Number);
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 };
}

function dayNumber({ year, month, day }: CivilDate): number {
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function fromDayNumber(days: number): string {
  return new Date(days * DAY_MS).toISOString().slice(0, 10);
}

function format({ year, month, day }: CivilDate): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** How many days the month has: 28 to 31, February's by the leap year. */
function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The month `months` after the given one, as a year and a month. */
function monthsOn(year: number, month: number, months: number): { year: number; month: number } {
  const index = year * 12 + (month - 1) + months;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

/** The day `day` of the month, or its last day when it has fewer (AF-03). */
function dayOf(year: number, month: number, day: number): CivilDate {
  return { year, month, day: Math.min(day, daysIn(year, month)) };
}

/** The day of the week of the day number `days`, as a rule names it. */
function weekdayOf(days: number): Weekday {
  // 1970-01-01 was a Thursday; WEEKDAYS starts on Monday.
  return WEEKDAYS[(((days + 3) % 7) + 7) % 7] ?? 'mon';
}

/** The first day the schedule allows on or after the day number `from`: the first of the days it lands on. */
function onOrAfter(rule: Recurrence, from: number): string {
  if ('weekdays' in rule) {
    let days = from;
    while (!rule.weekdays.includes(weekdayOf(days))) {
      days += 1;
    }
    return fromDayNumber(days);
  }
  if ('dayOfMonth' in rule) {
    const { year, month } = parse(fromDayNumber(from));
    const here = dayOf(year, month, rule.dayOfMonth);
    if (dayNumber(here) >= from) {
      return format(here);
    }
    const next = monthsOn(year, month, 1);
    return format(dayOf(next.year, next.month, rule.dayOfMonth));
  }
  return fromDayNumber(from);
}

/**
 * The first due date `rule` sets on a task without one (UC-35 step 3): the first day it allows, `from` included, `from`
 * being today on the device's calendar. For every N days, weeks or months, and for after completion, that is `from`.
 */
export function firstOccurrence(rule: Recurrence, from: string): string {
  return onOrAfter(rule, dayNumber(parse(from)));
}

/**
 * The due date that follows `from` by `rule` (what UC-36 gives the next occurrence, FR-TK-15): for a schedule, `from`
 * being the due date, the next day after it the schedule allows (days of the week, or a day of the month, on the last
 * day of a month without it, AF-03), or the date N days, weeks or months on, a month on keeping its day of the month, on
 * the last day of a month without it; after completion, `from` being the day it was completed, N days on.
 */
export function nextOccurrence(rule: Recurrence, from: string): string {
  const day = dayNumber(parse(from));
  if ('daysAfterCompletion' in rule) {
    return fromDayNumber(day + rule.daysAfterCompletion);
  }
  if ('interval' in rule) {
    if (rule.intervalUnit === 'months') {
      const date = parse(from);
      const on = monthsOn(date.year, date.month, rule.interval);
      return format(dayOf(on.year, on.month, date.day));
    }
    return fromDayNumber(day + rule.interval * (rule.intervalUnit === 'weeks' ? 7 : 1));
  }
  return onOrAfter(rule, day + 1);
}

const WEEKDAY_NAMES: Readonly<Record<Weekday, string>> = {
  mon: 'Monday',
  tue: 'Tuesday',
  wed: 'Wednesday',
  thu: 'Thursday',
  fri: 'Friday',
  sat: 'Saturday',
  sun: 'Sunday',
};

/** The words joined as a sentence lists them: "a", "a and b", "a, b and c". */
function listed(words: readonly string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
}

/** How many of the unit, "1 day" or "3 days". */
function count(amount: number, unit: string): string {
  return `${String(amount)} ${unit}${amount === 1 ? '' : 's'}`;
}

/**
 * The rule in plain words, as the app and the CLI say it: "Every week on Monday and Wednesday", "Monthly on day 31 (last
 * day in shorter months)", "Every 2 weeks", "3 days after completion".
 */
export function describeRecurrence(rule: Recurrence): string {
  if ('daysAfterCompletion' in rule) {
    return `${count(rule.daysAfterCompletion, 'day')} after completion`;
  }
  if ('weekdays' in rule) {
    return rule.weekdays.length === WEEKDAYS.length
      ? 'Every day of the week'
      : `Every week on ${listed(rule.weekdays.map((day) => WEEKDAY_NAMES[day]))}`;
  }
  if ('dayOfMonth' in rule) {
    const day = `Monthly on day ${String(rule.dayOfMonth)}`;
    return rule.dayOfMonth > 28 ? `${day} (last day in shorter months)` : day;
  }
  const unit = rule.intervalUnit.slice(0, -1);
  return rule.interval === 1 ? `Every ${unit}` : `Every ${count(rule.interval, unit)}`;
}

/** The day of the calendar `at` falls on in `timeZone` (the device's when not given), YYYY-MM-DD: the User's today. */
export function localDate(at: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((each) => each.type === type)?.value);
  return format({ year: part('year'), month: part('month'), day: part('day') });
}
