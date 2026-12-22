import { MosaicError } from '../errors';
import { systemClock, type Clock } from '../platform/clock';
import type { Project } from '../projects/projects';
import { localDate } from '../projects/recurrence';
import { isCalendarDate } from '../projects/task-fields';
import type { DatedTask, Task } from '../projects/work-items';
import { deviceTimeZone, wallClock } from './event-time';
import type { EventOccurrence } from './events';
import type { SubscribedEventOccurrence } from './subscriptions';

// The calendar (UC-40, FR-CA-01): what is on each day of a range, for the app's month, week, day and agenda views and
// for `mosaic calendar`, read here once for both. Each entry is of a kind, and every kind has what the views show of
// it, its title, day and time, so the use cases after UC-40 add theirs beside the work items:
//
//   work-item         a work item with a due date, on that date, open or done, with its project (FR-CA-06, BR-24)
//   event             an occurrence of one of Mosaic's own events (UC-41, FR-CA-02, FR-CA-05): the event itself, or
//                     one occurrence of a repeating one, on the day and at the time of its start on this device's clock
//   subscribed-event  an occurrence of a subscribed calendar's event (UC-43, FR-CA-09, FR-CA-10, BR-25), from this
//                     device's cache: as an event's, on the day and at the time of its start, an all-day one of several
//                     days on each of them; read-only, with its calendar's name and color
//
// Only a work item moves to another day on the calendar (UC-42, FR-CA-07): `isReschedulable` says so of an entry, and
// `Calendar.reschedule` refuses any other kind, so a kind added later, a subscribed event above all (AF-01), does not
// move. An event of Mosaic's is changed in its dialog (UC-41).

/** What every entry of the calendar has, whatever its kind. */
interface CalendarEntryBase {
  /** The identifier of what the entry is of, unique among the entries of its kind. */
  id: string;
  title: string;
  /** The day it is on, YYYY-MM-DD on the device's calendar. */
  date: string;
  /** HH:MM, when it is at a time of that day; null when it takes the whole day (the views' all-day row). */
  time: string | null;
}

/**
 * A work item on the calendar (UC-40 step 2, FR-CA-06): on its due date, which is a day in no time zone, at its due time
 * when it has one. Done ones show, marked done; opening one opens it in its detail view (AF-02).
 */
export interface CalendarWorkItem extends CalendarEntryBase {
  kind: 'work-item';
  /** Whether it is done (a task) or closed (an issue, UC-61). */
  done: boolean;
  task: Task;
  project: Project;
}

/**
 * An occurrence of an event on the calendar (UC-41, FR-CA-05): on the day and at the time its start is on this device's
 * clock, an all-day one on its day. Opening one opens its event's dialog, to edit or delete it.
 */
export interface CalendarEventEntry extends CalendarEntryBase {
  kind: 'event';
  /** The id of its event: its occurrences share it. */
  id: string;
  /** HH:MM it ends at on its day; 24:00 when it ends on a later day; null when it takes the whole day. */
  until: string | null;
  allDay: boolean;
  place: string | null;
  /** Its original start, naming it among its event's occurrences; null for an event that does not repeat. */
  occurrence: string | null;
  event: EventOccurrence;
}

/**
 * An occurrence of a subscribed calendar's event (UC-43, FR-CA-10): read-only, never moved nor edited; opening one shows
 * its title, times, place, description and calendar. An all-day one of several days is an entry on each of them.
 */
export interface CalendarSubscribedEntry extends CalendarEntryBase {
  kind: 'subscribed-event';
  /** Its calendar's id, its event's UID and its original start: the same on each day of an all-day one. */
  id: string;
  /** HH:MM it ends at on its day; 24:00 when it ends on a later day; null when it takes the whole day. */
  until: string | null;
  allDay: boolean;
  place: string | null;
  description: string | null;
  occurrence: string | null;
  /** The calendar it is of: its name and color, and whether its events may be out of date (AF-05). */
  subscription: SubscribedEventOccurrence['subscription'];
  event: SubscribedEventOccurrence;
}

/** An entry of the calendar, of one of its kinds: the work items, Mosaic's events and the subscribed calendars' events. */
export type CalendarEntry = CalendarWorkItem | CalendarEventEntry | CalendarSubscribedEntry;

/** The kinds of entry the calendar has. */
export type CalendarEntryKind = CalendarEntry['kind'];

/** A day of a range is not a day of the calendar written YYYY-MM-DD. */
export class CalendarDateInvalidError extends MosaicError {
  constructor() {
    super('calendar-date-invalid', 'A day of the calendar is written YYYY-MM-DD.');
  }
}

/** UC-42 AF-01: only a work item moves to another day on the calendar; an event, and a subscribed one above all, does not. */
export class CalendarEntryNotMovableError extends MosaicError {
  constructor() {
    super(
      'calendar-entry-not-movable',
      'Only a work item moves to another day on the calendar: an event is changed in its dialog, and a subscribed one not at all.',
    );
  }
}

/** Whether `entry` moves to another day on the calendar (UC-42): a work item does; no other kind of entry. */
export function isReschedulable(entry: CalendarEntry): entry is CalendarWorkItem {
  return entry.kind === 'work-item';
}

/** A range ends before it starts. */
export class CalendarRangeInvalidError extends MosaicError {
  constructor() {
    super('calendar-range-invalid', 'The range ends before it starts: give its first day, then its last.');
  }
}

/**
 * Checks the range from `from` to `to`, both days of the calendar written YYYY-MM-DD and included:
 * CalendarDateInvalidError for a day that is not one, CalendarRangeInvalidError when it ends before it starts.
 */
export function checkCalendarRange(from: string, to: string): void {
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw new CalendarDateInvalidError();
  }
  if (to < from) {
    throw new CalendarRangeInvalidError();
  }
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The order of the calendar's entries, whatever their kind: by day; within a day, those that take the whole day first,
 * as the all-day row is above the hours, then by time; then by title, ignoring case, then as written, then by id.
 */
export function byCalendarEntry(a: CalendarEntry, b: CalendarEntry): number {
  return (
    byText(a.date, b.date) ||
    byText(a.time ?? '', b.time ?? '') ||
    byText(a.title.toLowerCase(), b.title.toLowerCase()) ||
    byText(a.title, b.title) ||
    byText(a.id, b.id)
  );
}

export interface CalendarOptions {
  /** The vault's work items: those due in a range (WorkItems.dueBetween), and moving one to a day (rescheduleTask). */
  workItems: () => {
    dueBetween(from: string, to: string): Promise<DatedTask[]>;
    rescheduleTask(id: string, date: string): Promise<Task>;
  };
  /** The vault's events: the occurrences of a range (Events.between); none when absent. */
  events?: () => { between(from: string, to: string): Promise<EventOccurrence[]> };
  /** The subscribed calendars' events on this device (CalendarSubscriptions.between); none when absent. */
  subscriptions?: () => { between(from: string, to: string): Promise<SubscribedEventOccurrence[]> };
  clock?: Clock;
  /** The time zone of the device's calendar, whose today the views mark: its own when absent. */
  timeZone?: string;
}

/** The work item `dated` as an entry of the calendar. */
function workItemEntry({ task, project }: DatedTask): CalendarWorkItem {
  return {
    kind: 'work-item',
    id: task.id,
    title: task.title,
    date: task.dueDate ?? '',
    time: task.dueTime,
    done: task.done,
    task,
    project,
  };
}

/** The occurrence `event` as an entry of the calendar, on the clock of `zone`. */
function eventEntry(event: EventOccurrence, zone: string): CalendarEventEntry {
  const base = {
    kind: 'event' as const,
    id: event.eventId,
    title: event.title,
    place: event.place,
    occurrence: event.occurrence,
    event,
  };
  if (event.when.allDay) {
    return { ...base, date: event.when.date, time: null, until: null, allDay: true };
  }
  const start = wallClock(event.when.start, zone);
  const end = wallClock(event.when.end, zone);
  return {
    ...base,
    date: start.date,
    time: start.time,
    until: end.date === start.date ? end.time : '24:00',
    allDay: false,
  };
}

/** The days from `from` to `to`, both included, YYYY-MM-DD. */
function daysFrom(from: string, to: string): string[] {
  const days: string[] = [];
  for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${to}T00:00:00Z`); at += 86_400_000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * The occurrence `event` of a subscribed calendar as entries of the calendar from `from` to `to`, on the clock of `zone`:
 * one, or one for each day of an all-day one of several days.
 */
function subscribedEntries(
  event: SubscribedEventOccurrence,
  zone: string,
  from: string,
  to: string,
): CalendarSubscribedEntry[] {
  const base = {
    kind: 'subscribed-event' as const,
    id: `${event.subscription.id}:${event.uid}:${event.occurrence ?? ''}`,
    title: event.title,
    place: event.place,
    description: event.description,
    occurrence: event.occurrence,
    subscription: event.subscription,
    event,
  };
  if (event.when.allDay) {
    const first = event.when.date < from ? from : event.when.date;
    const last = (event.lastDate ?? event.when.date) > to ? to : (event.lastDate ?? event.when.date);
    return daysFrom(first, last).map((date) => ({ ...base, date, time: null, until: null, allDay: true }));
  }
  const start = wallClock(event.when.start, zone);
  const end = wallClock(event.when.end, zone);
  return [
    {
      ...base,
      date: start.date,
      time: start.time,
      until: end.date === start.date ? end.time : '24:00',
      allDay: false,
    },
  ];
}

/** The calendar's entries (UC-40), for the app and the CLI. */
export class Calendar {
  private readonly clock: Clock;

  constructor(private readonly options: CalendarOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /** Today, YYYY-MM-DD, as the device's calendar says it is: the day the views mark, and open on. */
  today(): string {
    return localDate(this.clock.now(), this.options.timeZone);
  }

  /**
   * The entries from `from` to `to` (YYYY-MM-DD, both included), of every kind, in the order `byCalendarEntry` says
   * (UC-40 step 2): the work items due on those days (FR-CA-06). A day that is not one, or a range that ends before it
   * starts, is refused before anything is read. The occurrences of Mosaic's events whose start is on those days on this
   * device's clock come beside them (UC-41, FR-CA-05), and those of the subscribed calendars' events this device holds
   * (UC-43, FR-CA-09).
   */
  async entries(from: string, to: string): Promise<CalendarEntry[]> {
    checkCalendarRange(from, to);
    const workItems = await this.options.workItems().dueBetween(from, to);
    const events = (await this.options.events?.().between(from, to)) ?? [];
    const subscribed = (await this.options.subscriptions?.().between(from, to)) ?? [];
    const zone = this.options.timeZone ?? deviceTimeZone();
    return [
      ...workItems.map(workItemEntry),
      ...events.map((event) => eventEntry(event, zone)),
      ...subscribed.flatMap((event) => subscribedEntries(event, zone, from, to)),
    ].sort(byCalendarEntry);
  }

  /**
   * Moves `entry` to the day `date` (UC-42 step 2, FR-CA-07): a work item's due date becomes that day, its time kept, as
   * WorkItems.rescheduleTask says, a repeating task's occurrence alone (AF-02); answers its entry as it is now, in its
   * project. CalendarEntryNotMovableError for any other kind of entry, before anything is changed (AF-01).
   */
  async reschedule(entry: CalendarEntry, date: string): Promise<CalendarWorkItem> {
    if (!isReschedulable(entry)) {
      throw new CalendarEntryNotMovableError();
    }
    const task = await this.options.workItems().rescheduleTask(entry.id, date);
    return workItemEntry({ task, project: entry.project });
  }
}
