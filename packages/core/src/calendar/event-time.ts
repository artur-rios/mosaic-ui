// An event's times (UC-41, the System Requirements Document §4.13): its start and end are instants, which every device
// shows on its own clock, and which the User gives as the wall clock of the device's time zone. A repeating event's
// occurrences are counted on the wall clock of its rule's time zone (event-repeat.ts), so a 09:00 meeting stays at
// 09:00 there across daylight-saving changes. These turn a wall-clock time of a zone into an instant and back, with the
// device's own time zone data (Intl), as RFC 5545 reads a local time: one the clocks skip (spring) with the offset
// before the gap, one they show twice (autumn) as the first of the two.

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/** A day of the calendar and a time of that day, as a clock of some time zone shows an instant. */
export interface WallClock {
  /** YYYY-MM-DD. */
  date: string;
  /** HH:MM, 00:00 to 23:59. */
  time: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/** The parts of the wall clock of `timeZone` at `at`. */
function partsOf(at: number, timeZone: string) {
  const parts = formatterOf(timeZone).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((each) => each.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour') % 24,
    minute: part('minute'),
    second: part('second'),
  };
}

/** How far ahead of UTC the clock of `timeZone` is at `at`, in milliseconds, whole minutes. */
function offsetAt(at: number, timeZone: string): number {
  const { year, month, day, hour, minute } = partsOf(at, timeZone);
  const local = Date.UTC(year, month - 1, day, hour, minute);
  return Math.round((local - Math.floor(at / MINUTE_MS) * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
}

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** The device's own time zone. */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Whether `timeZone` is a time zone this device knows (an IANA name, or UTC). */
export function isTimeZone(timeZone: string): boolean {
  if (timeZone === '') {
    return false;
  }
  try {
    formatterOf(timeZone);
    return true;
  } catch {
    return false;
  }
}

/** The day and time the clock of `timeZone` shows at the instant `at` (milliseconds), to the minute. */
export function wallClock(at: number, timeZone: string): WallClock {
  const { year, month, day, hour, minute } = partsOf(at, timeZone);
  return { date: `${pad(year, 4)}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}` };
}

/**
 * The instant, in milliseconds, at which the clock of `timeZone` shows `date` (YYYY-MM-DD) at `time` (HH:MM, or
 * HH:MM:SS). A time the clocks skip is read with the offset before the gap, so it lands as much after it; a time they
 * show twice is the first of the two (RFC 5545 §3.3.5).
 */
export function zonedInstant(date: string, time: string, timeZone: string): number {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const [hour = 0, minute = 0, second = 0] = time.split(':').map(Number);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const before = offsetAt(asUtc - DAY_MS, timeZone);
  const after = offsetAt(asUtc + DAY_MS, timeZone);
  const shows = (at: number) => {
    const parts = partsOf(at, timeZone);
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) === asUtc;
  };
  const candidates = [asUtc - before, asUtc - after].filter(shows);
  // None shows it: the time is in a gap, read with the offset before it.
  return candidates.length === 0 ? asUtc - before : Math.min(...candidates);
}
