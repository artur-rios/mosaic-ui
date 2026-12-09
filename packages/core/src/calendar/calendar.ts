import { MosaicError } from '../errors';
import { systemClock, type Clock } from '../platform/clock';
import type { Project } from '../projects/projects';
import { localDate } from '../projects/recurrence';
import { isCalendarDate } from '../projects/task-fields';
import type { DatedTask, Task } from '../projects/work-items';

// The calendar (UC-40, FR-CA-01): what is on each day of a range, for the app's month, week, day and agenda views and
// for `mosaic calendar`, read here once for both. Each entry is of a kind, and every kind has what the views show of
// it, its title, day and time, so the use cases after UC-40 add theirs beside the work items:
//
//   work-item         a work item with a due date, on that date, open or done, with its project (FR-CA-06, BR-24)
//
// to come: `event`, Mosaic's own events and the occurrences of the repeating ones (UC-41, FR-CA-02, FR-CA-05), read
// from their records over the range as the work items are; and `subscribed-event`, the events of the subscribed
// calendars, from each device's cache, read-only and in the color chosen for each (UC-43, FR-CA-09, FR-CA-10, BR-25).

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

/** An entry of the calendar, of one of its kinds: the work items now; events with UC-41 and UC-43. */
export type CalendarEntry = CalendarWorkItem;

/** The kinds of entry the calendar has. */
export type CalendarEntryKind = CalendarEntry['kind'];

/** A day of a range is not a day of the calendar written YYYY-MM-DD. */
export class CalendarDateInvalidError extends MosaicError {
  constructor() {
    super('calendar-date-invalid', 'A day of the calendar is written YYYY-MM-DD.');
  }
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
  /** The vault's work items: those due in a range (WorkItems.dueBetween). */
  workItems: () => { dueBetween(from: string, to: string): Promise<DatedTask[]> };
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
   * starts, is refused before anything is read.
   */
  async entries(from: string, to: string): Promise<CalendarEntry[]> {
    checkCalendarRange(from, to);
    const workItems = await this.options.workItems().dueBetween(from, to);
    return workItems.map(workItemEntry).sort(byCalendarEntry);
  }
}
