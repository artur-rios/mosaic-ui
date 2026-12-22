import ICAL from 'ical.js';

import { MosaicError } from '../errors';
import { daysBetween } from '../projects/recurrence';
import { MAX_OCCURRENCE_STEPS, occurrenceKey, type EventWhen } from './event-repeat';
import { isTimeZone, zonedInstant } from './event-time';

// A subscribed calendar's feed (UC-43 step 4, FR-CA-09, FR-CA-10): the iCalendar text its provider serves, parsed on
// the device by ical.js into its events, whose occurrences are read for the days the calendar shows and never stored
// (as Mosaic's own events', FR-CA-05). What a feed holds, and how it is read:
//
//   - VEVENTs, each a timed event (DTSTART and DTEND, or DURATION) or an all-day one (DTSTART;VALUE=DATE, lasting until
//     DTEND's day, excluded); its SUMMARY, LOCATION and DESCRIPTION, shown as plain text. A cancelled one is left out.
//   - Times in UTC; in a TZID this device knows (an IANA name, read with its own time zone data, as UC-41's); in a TZID
//     the feed describes in a VTIMEZONE and the device does not know (Outlook's Windows names); or floating, and a TZID
//     neither knows, on the device's clock.
//   - RRULE, counted on the wall clock of its start's zone, so a 09:00 meeting stays at 09:00 there across
//     daylight-saving changes; RDATE adds dates, EXDATE removes them; a VEVENT with the same UID and a RECURRENCE-ID
//     replaces that one occurrence (shown at its own times, even on another day) or, cancelled, removes it. An
//     occurrence is named by its original start, as UC-41 names them.
//   - A line ical.js cannot read (a malformed rule, a broken date) is left out, not the whole feed; text that holds no
//     VCALENDAR is no calendar (AF-03).
//
// A feed may hold at most MAX_FEED_EVENTS VEVENTs (the owner's decision of 2026-12-10: the parsed events are capped), so
// a runaway feed cannot hold the device; past it, the feed is refused, saying the cap (AF-03).

/** The most VEVENTs a feed may hold. */
export const MAX_FEED_EVENTS = 20_000;

/** The title of an event that has none. */
export const UNTITLED_EVENT = 'Untitled event';

/** AF-03: the feed is not an iCalendar calendar. */
export class FeedNotCalendarError extends MosaicError {
  constructor() {
    super('calendar-feed-not-calendar', 'The address does not answer with an iCalendar calendar.');
  }
}

/** AF-03: the feed holds more events than the device keeps. */
export class FeedTooManyEventsError extends MosaicError {
  constructor() {
    super(
      'calendar-feed-too-many-events',
      `The calendar holds more than ${MAX_FEED_EVENTS.toLocaleString('en-US')} events, more than Mosaic shows.`,
    );
  }
}

/** An occurrence of a subscribed calendar's event, as the calendar shows it (read-only, FR-CA-10). */
export interface SubscribedOccurrence {
  /** Its event's UID in the feed. */
  uid: string;
  /** Its original start, naming it among its event's occurrences (as UC-41's); null for an event that does not repeat. */
  occurrence: string | null;
  title: string;
  when: EventWhen;
  /** The last day of an all-day event of several days, YYYY-MM-DD; null for one day, or a timed event. */
  lastDate: string | null;
  place: string | null;
  /** Its DESCRIPTION, plain text, never read as markup. */
  description: string | null;
  repeating: boolean;
}

/** How a time of the feed becomes an instant: by its zone, the device's (`device`) for a floating one. */
interface Zone {
  instant(time: ICAL.Time, device: string): number;
}

/** What an event, or a changed occurrence, says of itself. */
interface Details {
  title: string;
  place: string | null;
  description: string | null;
}

/** A time of the feed and its zone. */
interface Zoned {
  time: ICAL.Time;
  zone: Zone;
}

/** An occurrence changed on its own: its original start, and its own start, length and details; or cancelled. */
interface Override {
  original: Zoned;
  start: Zoned | null;
  length: number;
  details: Details;
}

/** An event of the feed, as parsed: its first occurrence, how it repeats, and its occurrences changed on their own. */
interface FeedSeries {
  uid: string;
  details: Details;
  first: Zoned;
  /** How long each occurrence lasts: milliseconds for a timed event, days for an all-day one. */
  length: number;
  recur: ICAL.Recur | null;
  rdates: ICAL.Time[];
  exdates: Zoned[];
  overrides: Override[];
}

/** A feed, parsed once and read for each range. */
export interface ParsedFeed {
  readonly series: readonly FeedSeries[];
}

const DAY_MS = 86_400_000;
const pad = (value: number, length = 2) => String(value).padStart(length, '0');
const dayOf = (time: ICAL.Time) => `${pad(time.year, 4)}-${pad(time.month)}-${pad(time.day)}`;
const timeOf = (time: ICAL.Time) => `${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`;

function shiftDay(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** ical.js's component of `text`, leaving out the lines it cannot read; null when it holds no VCALENDAR. */
function calendarOf(text: string): ICAL.Component | null {
  let jcal: unknown;
  try {
    jcal = ICAL.parse(text);
  } catch {
    // A line ical.js refuses fails the whole parse: those lines are left out, and the rest read again.
    const readable = text
      .replace(/\r?\n[ \t]/gu, '')
      .split(/\r?\n/u)
      .filter((line) => {
        try {
          if (/^(?:BEGIN|END):/iu.test(line)) {
            return true;
          }
          const property: unknown = ICAL.parse.property(line);
          return line.trim() !== '' && Array.isArray(property);
        } catch {
          return false;
        }
      });
    try {
      jcal = ICAL.parse(readable.join('\r\n'));
    } catch {
      return null;
    }
  }
  // One component parses to it; several (or none) to a list of them.
  const root: unknown =
    Array.isArray(jcal) && typeof jcal[0] === 'string' ? jcal : Array.isArray(jcal) ? jcal[0] : null;
  if (!Array.isArray(root) || root[0] !== 'vcalendar') {
    return null;
  }
  return new ICAL.Component(root);
}

/** The zones of the feed's VTIMEZONEs, by TZID. */
function describedZones(calendar: ICAL.Component): Map<string, ICAL.Timezone> {
  const zones = new Map<string, ICAL.Timezone>();
  for (const component of calendar.getAllSubcomponents('vtimezone')) {
    const tzid = component.getFirstPropertyValue('tzid');
    if (typeof tzid === 'string' && tzid !== '') {
      try {
        zones.set(tzid, new ICAL.Timezone({ component, tzid }));
      } catch {
        // A description ical.js cannot read leaves its times on the device's clock.
      }
    }
  }
  return zones;
}

const UTC_ZONE: Zone = { instant: (at) => Date.UTC(at.year, at.month - 1, at.day, at.hour, at.minute, at.second) };
const DEVICE_ZONE: Zone = { instant: (at, device) => zonedInstant(dayOf(at), timeOf(at), device) };

/**
 * The zone of a feed's time: UTC; the TZID's, by this device's time zone data when it knows the name, else by the
 * feed's VTIMEZONE (which ical.js binds the time to, or `described` holds); or the device's, floating.
 */
function zoneOf(time: ICAL.Time, described: Map<string, ICAL.Timezone>): Zone {
  // ical.js's types declare a zone always there, and not the TZID it could not bind, which it keeps as `timezone`.
  const { zone: bound, timezone: unbound } = time as { zone?: ICAL.Timezone | null; timezone?: string };
  if (bound?.tzid === 'UTC') {
    return UTC_ZONE;
  }
  const tzid = unbound ?? (bound != null && bound.tzid !== 'floating' ? bound.tzid : undefined);
  if (typeof tzid !== 'string' || tzid === '') {
    return DEVICE_ZONE;
  }
  if (isTimeZone(tzid)) {
    return { instant: (at) => zonedInstant(dayOf(at), timeOf(at), tzid) };
  }
  const zone = described.get(tzid) ?? (bound?.component == null ? undefined : bound);
  if (zone === undefined) {
    return DEVICE_ZONE;
  }
  return {
    instant: (at) => {
      const local = at.clone();
      local.zone = zone;
      return local.toUnixTime() * 1000;
    },
  };
}

/** The key of the occurrence a time names (an EXDATE, a RECURRENCE-ID): its day, or its instant in UTC. */
function keyOf({ time, zone }: Zoned, device: string): string {
  return time.isDate ? dayOf(time) : new Date(zone.instant(time, device)).toISOString();
}

const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null;

function detailsOf(event: ICAL.Component): Details {
  return {
    title: textOf(event.getFirstPropertyValue('summary')) ?? UNTITLED_EVENT,
    place: textOf(event.getFirstPropertyValue('location')),
    description: textOf(event.getFirstPropertyValue('description')),
  };
}

const isTime = (value: unknown): value is ICAL.Time => value instanceof ICAL.Time;

const isCancelled = (event: ICAL.Component) =>
  String(event.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED';

/**
 * How long `event` lasts from `start`: days for an all-day one (at least 1), its DTEND's day excluded; milliseconds for
 * a timed one, measured on its start's wall clock when its end is in another zone only as far as the two agree.
 */
function lengthOf(event: ICAL.Component, start: Zoned, described: Map<string, ICAL.Timezone>): number {
  const end = event.getFirstPropertyValue('dtend');
  const duration = event.getFirstPropertyValue('duration');
  if (start.time.isDate) {
    if (isTime(end) && end.isDate) {
      return Math.max(1, daysBetween(dayOf(start.time), dayOf(end)));
    }
    return duration instanceof ICAL.Duration ? Math.max(1, Math.floor(duration.toSeconds() / 86_400)) : 1;
  }
  if (isTime(end) && !end.isDate) {
    // Both read on UTC's clock for a floating pair: the length does not depend on the device.
    const zone = zoneOf(end, described);
    return Math.max(0, zone.instant(end, 'UTC') - start.zone.instant(start.time, 'UTC'));
  }
  return duration instanceof ICAL.Duration ? Math.max(0, duration.toSeconds() * 1000) : 0;
}

/** When an occurrence starting at `start` is, lasting `length`, on the device's clock `device` for a floating one. */
function whenOf(start: Zoned, length: number, device: string): { when: EventWhen; lastDate: string | null } {
  if (start.time.isDate) {
    const date = dayOf(start.time);
    return { when: { allDay: true, date }, lastDate: length > 1 ? shiftDay(date, length - 1) : null };
  }
  const at = start.zone.instant(start.time, device);
  return { when: { allDay: false, start: at, end: at + length }, lastDate: null };
}

function timesOf(event: ICAL.Component, property: string): ICAL.Time[] {
  return event
    .getAllProperties(property)
    .flatMap((each): unknown[] => each.getValues())
    .filter(isTime);
}

/**
 * Parses a feed's text (UC-43 step 4): its events, as the comments above say. FeedNotCalendarError when it holds no
 * VCALENDAR; FeedTooManyEventsError past MAX_FEED_EVENTS VEVENTs.
 */
export function parseFeed(text: string): ParsedFeed {
  const calendar = calendarOf(text);
  if (calendar === null) {
    throw new FeedNotCalendarError();
  }
  const events = calendar.getAllSubcomponents('vevent');
  if (events.length > MAX_FEED_EVENTS) {
    throw new FeedTooManyEventsError();
  }
  const described = describedZones(calendar);
  const zoned = (time: ICAL.Time): Zoned => ({ time, zone: zoneOf(time, described) });
  const masters = new Map<string, FeedSeries>();
  const series: FeedSeries[] = [];
  const changes: ICAL.Component[] = [];
  for (const event of events) {
    if (event.hasProperty('recurrence-id')) {
      changes.push(event);
      continue;
    }
    const start = event.getFirstPropertyValue('dtstart');
    if (!isTime(start) || isCancelled(event)) {
      continue;
    }
    const first = zoned(start);
    const rule = event.getFirstPropertyValue('rrule');
    const each: FeedSeries = {
      uid: textOf(event.getFirstPropertyValue('uid')) ?? `${dayOf(start)}T${timeOf(start)}`,
      details: detailsOf(event),
      first,
      length: lengthOf(event, first, described),
      recur: rule instanceof ICAL.Recur ? rule : null,
      rdates: timesOf(event, 'rdate').filter((time) => time.isDate === start.isDate),
      exdates: timesOf(event, 'exdate').map(zoned),
      overrides: [],
    };
    series.push(each);
    if (each.recur !== null || each.rdates.length > 0) {
      masters.set(each.uid, each);
    }
  }
  for (const change of changes) {
    const master = masters.get(textOf(change.getFirstPropertyValue('uid')) ?? '');
    const original = change.getFirstPropertyValue('recurrence-id');
    if (master === undefined || !isTime(original)) {
      continue;
    }
    const start = change.getFirstPropertyValue('dtstart');
    const own = isTime(start) && !isCancelled(change) ? zoned(start) : null;
    master.overrides.push({
      original: zoned(original),
      start: own,
      length: own === null ? 0 : lengthOf(change, own, described),
      details: detailsOf(change),
    });
  }
  return { series };
}

/** The starts of `series` in order, its rule's and its extra dates', each once, until `beyond` says one is past. */
function* startsOf(series: FeedSeries, beyond: (start: Zoned) => boolean): Generator<Zoned> {
  const extra = series.rdates.map((time) => ({ time, zone: series.first.zone })).sort((a, b) => a.time.compare(b.time));
  const recurring = series.recur?.iterator(series.first.time.clone()) ?? null;
  // ical.js answers the same time each step, changed: each start is a copy of it.
  const following = (): ICAL.Time | null => (recurring?.next() as ICAL.Time | null | undefined)?.clone() ?? null;
  let fromRule: ICAL.Time | null = recurring === null ? series.first.time : following();
  let previous: string | null = null;
  for (let step = 0; step < MAX_OCCURRENCE_STEPS; step += 1) {
    const fromDates = extra[0] ?? null;
    let start: Zoned;
    if (fromRule !== null && (fromDates === null || fromRule.compare(fromDates.time) <= 0)) {
      start = { time: fromRule, zone: series.first.zone };
      fromRule = recurring === null ? null : following();
    } else if (fromDates !== null) {
      start = fromDates;
      extra.shift();
    } else {
      return;
    }
    if (beyond(start)) {
      return;
    }
    // A date the rule gives and RDATE repeats is one occurrence.
    const wall = `${dayOf(start.time)}T${timeOf(start.time)}`;
    if (wall !== previous) {
      previous = wall;
      yield start;
    }
  }
}

/**
 * The occurrences of `feed`'s events on the days from `from` to `to` (YYYY-MM-DD, both included, on the clock of
 * `zone`, the device's): a timed one by its start, an all-day one by the days it covers; a repeating event's as its
 * rule and dates give them, less those excluded and cancelled, those changed on their own where they are now, even
 * from outside the range. By start, then title.
 */
export function feedOccurrencesBetween(
  feed: ParsedFeed,
  from: string,
  to: string,
  zone: string,
): SubscribedOccurrence[] {
  const rangeStart = zonedInstant(from, '00:00', zone);
  const rangeEnd = zonedInstant(shiftDay(to, 1), '00:00', zone);
  const inside = ({ when, lastDate }: { when: EventWhen; lastDate: string | null }) =>
    when.allDay
      ? when.date <= to && (lastDate ?? when.date) >= from
      : rangeStart <= when.start && when.start < rangeEnd;
  const occurrences: SubscribedOccurrence[] = [];
  for (const series of feed.series) {
    const repeating = series.recur !== null || series.rdates.length > 0;
    const shown = (at: { when: EventWhen; lastDate: string | null }, details: Details, key: string) => {
      occurrences.push({
        uid: series.uid,
        occurrence: repeating ? key : null,
        title: details.title,
        when: at.when,
        lastDate: at.lastDate,
        place: details.place,
        description: details.description,
        repeating,
      });
    };
    const excluded = new Set(series.exdates.map((each) => keyOf(each, zone)));
    const overridden = new Map(
      repeating ? series.overrides.map((each) => [keyOf(each.original, zone), each] as const) : [],
    );
    const beyond = (start: Zoned) => {
      const { when } = whenOf(start, series.length, zone);
      return when.allDay ? when.date > to : when.start >= rangeEnd;
    };
    for (const start of startsOf(series, beyond)) {
      const at = whenOf(start, series.length, zone);
      const key = occurrenceKey(at.when);
      if (!excluded.has(key) && !overridden.has(key) && inside(at)) {
        shown(at, series.details, key);
      }
    }
    // An occurrence changed on its own is where it is now, wherever its original start was.
    for (const [key, override] of overridden) {
      if (override.start !== null && !excluded.has(key)) {
        const at = whenOf(override.start, override.length, zone);
        if (inside(at)) {
          shown(at, override.details, key);
        }
      }
    }
  }
  const startOf = (when: EventWhen) => (when.allDay ? zonedInstant(when.date, '00:00', zone) : when.start);
  return occurrences.sort(
    (a, b) => startOf(a.when) - startOf(b.when) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0),
  );
}
