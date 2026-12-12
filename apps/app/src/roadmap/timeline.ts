import {
  daysBetween,
  monthEndOf,
  monthStartOf,
  NO_MILESTONE,
  shiftDate,
  weekStartOf,
  type ProjectKind,
  type RoadmapZoom,
  type ViewFilters,
  type WorkItemKind,
} from '@mosaic/core';

// A roadmap's timeline (UC-68, FR-VW-07): days from left to right, as wide as its zoom makes them, weeks, months or
// quarters (AF-02), under a header of its units. A work item with a start and a due date is a bar from its start to its
// due date, both included; one with only a due date a point on it; one with only a start date a point on its start, its
// words saying it has no due date (it cannot be a bar without one). Dragging a bar moves both dates by whole days, and an
// end only its own; a point moves its due date, and its start handle gives it a start; a start never goes past the due
// date, stopping on it (AF-01). An undated item placed on a day starts there and is due one unit of the zoom later, less
// a day (step 3). A day is a day of the calendar written YYYY-MM-DD, in no time zone: counted here in whole days only.

/** How wide a day is, in pixels, at each zoom: a week about 170, a month about 240, a quarter about 270. */
export const DAY_WIDTH: Readonly<Record<RoadmapZoom, number>> = { weeks: 24, months: 8, quarters: 3 };

/** The zooms, as the roadmap's buttons name them. */
export const ZOOM_NAMES: Readonly<Record<RoadmapZoom, string>> = {
  weeks: 'Weeks',
  months: 'Months',
  quarters: 'Quarters',
};

const ZOOMS: readonly RoadmapZoom[] = ['weeks', 'months', 'quarters'];

/** The zoom in from `zoom`: quarters to months to weeks, weeks staying. */
export function zoomIn(zoom: RoadmapZoom): RoadmapZoom {
  return ZOOMS[Math.max(0, ZOOMS.indexOf(zoom) - 1)] ?? zoom;
}

/** The zoom out from `zoom`: weeks to months to quarters, quarters staying. */
export function zoomOut(zoom: RoadmapZoom): RoadmapZoom {
  return ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + 1)] ?? zoom;
}

/** The year and month of `date`, the month 1 to 12. */
function yearMonth(date: string): { year: number; month: number } {
  return { year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) };
}

const two = (value: number) => String(value).padStart(2, '0');

/**
 * The date `months` months after `date` (before it when negative), on the same day of the month, or on the month's last
 * day when it has fewer: January 31 and a month is February 28, or 29.
 */
export function addMonths(date: string, months: number): string {
  const { year, month } = yearMonth(date);
  const index = year * 12 + (month - 1) + months;
  const first = `${String(Math.floor(index / 12)).padStart(4, '0')}-${two((index % 12) + 1)}-01`;
  const last = monthEndOf(first);
  const day = Math.min(Number(date.slice(8, 10)), Number(last.slice(8, 10)));
  return `${first.slice(0, 8)}${two(day)}`;
}

/** The first day of the unit of `zoom` holding `date`: its week's Monday, its month's first, its quarter's first. */
export function unitStartOf(zoom: RoadmapZoom, date: string): string {
  if (zoom === 'weeks') {
    return weekStartOf(date);
  }
  const first = monthStartOf(date);
  if (zoom === 'months') {
    return first;
  }
  return addMonths(first, -((yearMonth(first).month - 1) % 3));
}

/** The first day of the unit `units` units of `zoom` after the one starting on `start`. */
function unitAfter(zoom: RoadmapZoom, start: string, units: number): string {
  if (zoom === 'weeks') {
    return shiftDate(start, 7 * units);
  }
  return addMonths(start, units * (zoom === 'months' ? 1 : 3));
}

/** The first day a roadmap shows at `zoom` before it was left anywhere: the unit's before today's, so today is near its left. */
export function firstShownDay(zoom: RoadmapZoom, today: string): string {
  return unitAfter(zoom, unitStartOf(zoom, today), -1);
}

/** How many units of each zoom a timeline shows at least, so a screen is filled and there is room to drag. */
const LEAST_UNITS: Readonly<Record<RoadmapZoom, number>> = { weeks: 16, months: 9, quarters: 6 };

/** The days a timeline shows, both included. */
export interface TimelineRange {
  from: string;
  to: string;
}

/**
 * The days the timeline of `zoom` shows for `dates` and `today`: from two whole units before the first of them to six
 * after the last, and at least its zoom's least number of units.
 */
export function timelineRange(zoom: RoadmapZoom, dates: readonly string[], today: string): TimelineRange {
  const all = [...dates, today].sort();
  const from = unitAfter(zoom, unitStartOf(zoom, all[0] ?? today), -2);
  const last = unitAfter(zoom, unitStartOf(zoom, all.at(-1) ?? today), 7);
  const least = unitAfter(zoom, from, LEAST_UNITS[zoom]);
  return { from, to: shiftDate(last > least ? last : least, -1) };
}

/** The ISO week number of `date`: 1 to 53, the week holding the year's first Thursday the first. */
export function isoWeekOf(date: string): number {
  const thursday = shiftDate(weekStartOf(date), 3);
  return Math.floor(daysBetween(`${thursday.slice(0, 4)}-01-01`, thursday) / 7) + 1;
}

// The app speaks English: its dates read the same on every device. A day is in no time zone, so it is written at noon
// UTC and read back in UTC.
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const noonOf = (date: string) => new Date(`${date}T12:00:00.000Z`);

/** The day `date` in words: "Mar 4, 2030". */
export function dayText(date: string): string {
  return DAY.format(noonOf(date));
}

/** A unit of the timeline's header: its first day, how many days it has within the timeline, and its words. */
export interface TimelineUnit {
  start: string;
  days: number;
  /** "W10", "Mar" or "Q1". */
  label: string;
  /** Its Monday, "Mar 4", for a week; its year for a month or a quarter. */
  detail: string;
}

/** The units of `zoom` the header of `range` shows, each cut to the range. */
export function unitsOf(zoom: RoadmapZoom, range: TimelineRange): TimelineUnit[] {
  const units: TimelineUnit[] = [];
  for (let start = unitStartOf(zoom, range.from); start <= range.to; start = unitAfter(zoom, start, 1)) {
    const first = start < range.from ? range.from : start;
    const end = shiftDate(unitAfter(zoom, start, 1), -1);
    const days = daysBetween(first, end < range.to ? end : range.to) + 1;
    const year = start.slice(0, 4);
    if (zoom === 'weeks') {
      units.push({ start: first, days, label: `W${String(isoWeekOf(start))}`, detail: SHORT.format(noonOf(start)) });
    } else if (zoom === 'months') {
      units.push({ start: first, days, label: MONTH.format(noonOf(start)), detail: year });
    } else {
      units.push({
        start: first,
        days,
        label: `Q${String(Math.floor((yearMonth(start).month - 1) / 3) + 1)}`,
        detail: year,
      });
    }
  }
  return units;
}

/** How far from the timeline's first day `from` the day `date` is drawn, in pixels, at `zoom`. */
export function xOf(date: string, from: string, zoom: RoadmapZoom): number {
  return daysBetween(from, date) * DAY_WIDTH[zoom];
}

/** The day drawn at `x` pixels from the timeline's first day `from`, at `zoom`. */
export function dayAt(x: number, from: string, zoom: RoadmapZoom): string {
  return shiftDate(from, Math.floor(x / DAY_WIDTH[zoom]));
}

/** A work item's dates. */
export interface ItemDates {
  startDate: string | null;
  dueDate: string | null;
}

/** How a work item is drawn: a bar, a point on its due date, a point on its start (no due date), or not (no dates). */
export type Shape = 'bar' | 'point' | 'start';

export function shapeOf({ startDate, dueDate }: ItemDates): Shape | null {
  if (dueDate !== null) {
    return startDate === null ? 'point' : 'bar';
  }
  return startDate === null ? null : 'start';
}

/** What a drag takes of a work item: all of it, or its start end, or its due end. */
export type DragPart = 'move' | 'start' | 'due';

/**
 * The dates `dates` take when `part` is dragged `days` days (step 2), the start never after the due date (AF-01): a bar
 * moved shifts both, an end its own, stopping at the other; a point moved shifts its due date, and its start handle gives
 * it a start, before its due date or on it; a work item with a start only moves its start, having no due end. Null when
 * nothing changes.
 */
export function draggedDates(dates: ItemDates, part: DragPart, days: number): ItemDates | null {
  const { startDate, dueDate } = dates;
  let moved: ItemDates;
  if (dueDate === null) {
    if (startDate === null || part === 'due') {
      return null;
    }
    moved = { startDate: shiftDate(startDate, days), dueDate };
  } else if (part === 'move') {
    moved = { startDate: startDate === null ? null : shiftDate(startDate, days), dueDate: shiftDate(dueDate, days) };
  } else if (part === 'start') {
    const start = shiftDate(startDate ?? dueDate, days);
    moved = { startDate: start > dueDate ? dueDate : start, dueDate };
  } else {
    const due = shiftDate(dueDate, days);
    moved = { startDate, dueDate: startDate !== null && due < startDate ? startDate : due };
  }
  return moved.startDate === startDate && moved.dueDate === dueDate ? null : moved;
}

/**
 * The dates an undated item placed on `day` takes at `zoom` (step 3): it starts that day and is due one unit later less a
 * day: 7 days in weeks, a month in months, three months in quarters, the same day of the month (a shorter month's last
 * day) less one.
 */
export function placementOf(zoom: RoadmapZoom, day: string): { startDate: string; dueDate: string } {
  const end = zoom === 'weeks' ? shiftDate(day, 7) : addMonths(day, zoom === 'months' ? 1 : 3);
  return { startDate: day, dueDate: shiftDate(end, -1) };
}

/** A milestone as a roadmap draws it: a marker on its due date, when it has one. */
export interface RoadmapMilestone {
  id: string;
  title: string;
  closed: boolean;
  dueDate: string | null;
}

/** A group of a roadmap's rows: an issue project's milestone, or its issues without one; a normal project's one group. */
export interface RoadmapGroup<T> {
  key: string;
  /** The milestone heading it, its marker drawn when it has a due date; null for the issues without one, and for tasks. */
  milestone: RoadmapMilestone | null;
  /** Its heading's words; null for a normal project's one group, which has none. */
  name: string | null;
  tasks: T[];
}

const fold = (text: string) => text.normalize('NFC').toLowerCase();

/**
 * The rows of a roadmap (step 1): a normal project's work items, `tasks`, in their order, one group, none without any;
 * an issue project's under each of its `milestones` the view's milestone filter leaves in, by due date, undated after,
 * closed ones too, each even without issues shown, then those without a milestone, when there are some.
 */
export function roadmapGroups<T extends { milestone: { id: string } | null }>(
  tasks: readonly T[],
  kind: ProjectKind,
  milestones: readonly RoadmapMilestone[],
  filters: ViewFilters,
): RoadmapGroup<T>[] {
  if (kind !== 'Issue') {
    return tasks.length === 0 ? [] : [{ key: '', milestone: null, name: null, tasks: [...tasks] }];
  }
  const shown = milestones
    .filter((milestone) => filters.milestones === undefined || filters.milestones.includes(milestone.id))
    .sort((a, b) => {
      if (a.dueDate !== b.dueDate) {
        return a.dueDate === null ? 1 : b.dueDate === null ? -1 : a.dueDate < b.dueDate ? -1 : 1;
      }
      const left = fold(a.title);
      const right = fold(b.title);
      return left < right ? -1 : left > right ? 1 : a.id < b.id ? -1 : 1;
    });
  const groups: RoadmapGroup<T>[] = shown.map((milestone) => ({
    key: milestone.id,
    milestone,
    name: milestone.title,
    tasks: tasks.filter((task) => task.milestone?.id === milestone.id),
  }));
  const none = tasks.filter((task) => !shown.some((milestone) => milestone.id === task.milestone?.id));
  return none.length === 0
    ? groups
    : [...groups, { key: NO_MILESTONE, milestone: null, name: 'No milestone', tasks: none }];
}

/** What a roadmap says of a work item. */
export interface LabelledItem extends ItemDates {
  title: string;
  number: number | null;
  kind: WorkItemKind;
  done: boolean;
  dueTime: string | null;
}

/** A work item's title as its row shows it: an issue's number first, once it has one. */
export function titleOf(item: Pick<LabelledItem, 'title' | 'number'>): string {
  return item.number === null ? item.title : `#${String(item.number)} ${item.title}`;
}

/** The dates of `item` in words: "Mar 1, 2030 to Mar 20, 2030 at 14:30", "due …", "starts …, no due date". */
function datesText({ startDate, dueDate, dueTime }: ItemDates & { dueTime: string | null }): string {
  const due = dueDate === null ? null : `${dayText(dueDate)}${dueTime === null ? '' : ` at ${dueTime}`}`;
  if (due === null) {
    return startDate === null ? 'no dates' : `starts ${dayText(startDate)}, no due date`;
  }
  return startDate === null ? `due ${due}` : `${dayText(startDate)} to ${due}`;
}

/** What a screen reader says of a work item on the roadmap: its title and dates, and whether it is done or closed. */
export function itemLabel(item: LabelledItem): string {
  const state = item.done ? (item.kind === 'Issue' ? ', closed' : ', done') : '';
  return `${titleOf(item)}: ${datesText(item)}${state}`;
}

/** What a screen reader says of a milestone's marker: that it is one, its title, its due date, and whether closed. */
export function milestoneLabel(milestone: Pick<RoadmapMilestone, 'title' | 'dueDate' | 'closed'>): string {
  const due = milestone.dueDate === null ? 'no due date' : `due ${dayText(milestone.dueDate)}`;
  return `Milestone ${milestone.title}: ${due}${milestone.closed ? ', closed' : ''}`;
}
