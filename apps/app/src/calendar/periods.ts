import { daysBetween, isCalendarDate, shiftDate } from '@mosaic/core';

// The calendar's periods (UC-40, FR-CA-01), by view: a month in whole weeks from Monday, a week from Monday, a day, and
// the agenda, from its first day through the next 30. A day is a day of the calendar written YYYY-MM-DD, in no time
// zone: the dates here are counted in UTC, where every day has 24 hours.

/** The calendar's views (FR-CA-01). */
export const CALENDAR_VIEWS = ['month', 'week', 'day', 'agenda'] as const;

export type CalendarView = (typeof CALENDAR_VIEWS)[number];

/** How many days after its first the agenda runs: the coming entries through the next 30 days. */
export const AGENDA_DAYS = 30;

/** The view the address names (`?view=`): the month when it names none, or none the calendar has. */
export function parseCalendarView(given: string | null): CalendarView {
  return CALENDAR_VIEWS.find((view) => view === given) ?? 'month';
}

/** The day the address names (`?date=`); null when it names none, or not a day of the calendar: today then. */
export function parseCalendarDate(given: string | null): string | null {
  return given !== null && isCalendarDate(given) ? given : null;
}

/** Midday of `date` in UTC: the instant that names that day in every format here. */
function noonOf(date: string): Date {
  return new Date(`${date}T12:00:00.000Z`);
}

/** The day of the week of `date`, Monday 0 to Sunday 6: the calendar's weeks start on Monday. */
export function weekdayOf(date: string): number {
  return (noonOf(date).getUTCDay() + 6) % 7;
}

/** The Monday on or before `date`. */
function weekStartOf(date: string): string {
  return shiftDate(date, -weekdayOf(date));
}

/** The first day of the month of `date`. */
function monthStartOf(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** The last day of the month of `date`. */
function monthEndOf(date: string): string {
  return shiftDate(monthStartOf(shiftDate(monthStartOf(date), 31)), -1);
}

/** Every day from `from` to `to`, both included, in order. */
export function daysBetweenInclusive(from: string, to: string): string[] {
  return Array.from({ length: daysBetween(from, to) + 1 }, (_, index) => shiftDate(from, index));
}

/**
 * The days the view `view` shows for `date` (FR-CA-01), both ends included: the month in whole weeks, from the Monday on
 * or before its first day to the Sunday on or after its last; the week from its Monday to its Sunday; the day; the
 * agenda from `date` through the next 30 days.
 */
export function periodOf(view: CalendarView, date: string): { from: string; to: string } {
  switch (view) {
    case 'month':
      return { from: weekStartOf(monthStartOf(date)), to: shiftDate(weekStartOf(monthEndOf(date)), 6) };
    case 'week':
      return { from: weekStartOf(date), to: shiftDate(weekStartOf(date), 6) };
    case 'day':
      return { from: date, to: date };
    case 'agenda':
      return { from: date, to: shiftDate(date, AGENDA_DAYS) };
  }
}

/**
 * The day the view `view` shows after moving one period from `date` (UC-40 step 3), `step` 1 on or -1 back: the first
 * day of the month after or before; the same weekday a week after or before; the day after or before; the agenda's day
 * after its last, or the first of the period before it, so the agendas follow each other without a gap.
 */
export function stepPeriod(view: CalendarView, date: string, step: 1 | -1): string {
  switch (view) {
    case 'month':
      return step === 1 ? shiftDate(monthEndOf(date), 1) : monthStartOf(shiftDate(monthStartOf(date), -1));
    case 'week':
      return shiftDate(date, 7 * step);
    case 'day':
      return shiftDate(date, step);
    case 'agenda':
      return shiftDate(date, (AGENDA_DAYS + 1) * step);
  }
}

/** The weeks of the month view for `date`, each its seven days from Monday. */
export function monthWeeks(date: string): string[][] {
  const { from, to } = periodOf('month', date);
  const days = daysBetweenInclusive(from, to);
  return Array.from({ length: days.length / 7 }, (_, week) => days.slice(week * 7, week * 7 + 7));
}

// The app speaks English: its dates read the same on every device. A day is in no time zone, so it is written at noon
// UTC and read back in UTC.
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' });
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });

/** The day `date` in words: "Wednesday, December 9, 2026". */
export function dayLabel(date: string): string {
  return DAY.format(noonOf(date));
}

/** The short name of the weekday of `date`: "Wed". */
export function weekdayName(date: string): string {
  return WEEKDAY.format(noonOf(date));
}

/** What the view `view` on `date` shows, in words: its month, its days, or its day. */
export function periodTitle(view: CalendarView, date: string): string {
  if (view === 'month') {
    return MONTH.format(noonOf(date));
  }
  if (view === 'day') {
    return dayLabel(date);
  }
  // Written by hand rather than by formatRange, whose spaces differ between engines.
  const { from, to } = periodOf(view, date);
  const year = (day: string) => day.slice(0, 4);
  const start = SHORT.format(noonOf(from));
  const end = `${SHORT.format(noonOf(to))}, ${year(to)}`;
  return year(from) === year(to) ? `${start} – ${end}` : `${start}, ${year(from)} – ${end}`;
}
