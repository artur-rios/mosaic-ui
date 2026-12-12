import { checkCalendarRange } from '../calendar/calendar';
import { localDate, monthEndOf, monthStartOf, shiftDate, weekStartOf } from '../projects/recurrence';
import type { SessionRecord } from './session-records';

// The focus history (UC-48, FR-PO-10): how much focus time went where, over a period the User picks. The periods are
// today, this week, the default, this month, and a range of days of the User's choosing (the owner's decision of
// 2026-12-10); each of the first three steps back and forward a whole period. Days are the device's local days, and a
// week runs from Monday, as the calendar's do (UC-40).
//
// What is summed: the completed focus sessions only, never a stopped one nor a break, each on the local day it ended, as
// UC-47 counts days. A session's focus time is the length it was to run, which its start keeps (the owner's decision of
// 2026-12-12): a completed session ran it all, a pause only moving its end. A record written before the length was kept
// counts from its start to its end. The sums are per day, per project and per work item, with their total. A session for
// no work item is under "No work item", and no project. A work item this device no longer holds, deleted permanently or
// purged, is "deleted work item", its project unknown; one in the Trash keeps its title and project, marked so (the
// owner's decision of 2026-12-10).

/** The periods that step back and forward a whole period: a day, a week from Monday, a month. */
export const FOCUS_PRESETS = ['day', 'week', 'month'] as const;

export type FocusPreset = (typeof FOCUS_PRESETS)[number];

/** A preset period of the focus history: its kind, and its first and last days, both included, YYYY-MM-DD. */
export interface FocusPresetPeriod {
  kind: FocusPreset;
  from: string;
  to: string;
}

/** A period of the focus history: a preset, or a range of days, both ends included. */
export type FocusPeriod = FocusPresetPeriod | { kind: 'range'; from: string; to: string };

/** The preset period `kind` that holds the day `date`: that day, its week from Monday, or its month. */
export function focusPeriodOf(kind: FocusPreset, date: string): FocusPresetPeriod {
  switch (kind) {
    case 'day':
      return { kind, from: date, to: date };
    case 'week':
      return { kind, from: weekStartOf(date), to: shiftDate(weekStartOf(date), 6) };
    case 'month':
      return { kind, from: monthStartOf(date), to: monthEndOf(date) };
  }
}

/**
 * The range from `from` to `to`, both included: CalendarDateInvalidError for a day that is not one,
 * CalendarRangeInvalidError when it ends before it starts.
 */
export function focusRange(from: string, to: string): FocusPeriod {
  checkCalendarRange(from, to);
  return { kind: 'range', from, to };
}

/** The preset period after `period` (`step` 1) or before it (-1): the next or previous day, week or month. */
export function stepFocusPeriod(period: FocusPresetPeriod, step: 1 | -1): FocusPresetPeriod {
  switch (period.kind) {
    case 'day':
      return focusPeriodOf('day', shiftDate(period.from, step));
    case 'week':
      return focusPeriodOf('week', shiftDate(period.from, 7 * step));
    case 'month':
      return focusPeriodOf('month', step === 1 ? shiftDate(period.to, 1) : shiftDate(period.from, -1));
  }
}

/** Whether `period` is a preset, which steps back and forward. */
export function isFocusPreset(period: FocusPeriod): period is FocusPresetPeriod {
  return period.kind !== 'range';
}

/** A project a work item of the history is in. */
export interface FocusProject {
  id: string;
  key: string;
  name: string;
}

/** A work item as the history needs it: this device holds it, in the Trash or not, with its project when held too. */
export interface FocusItem {
  id: string;
  title: string;
  /** Whether it is in the Trash, on its own or with its project. */
  trashed: boolean;
  /** Its project; null when this device holds it no more. */
  project: FocusProject | null;
}

/** Where a row of the work items' sums goes: a work item, "deleted work item", or "No work item". */
export type FocusWorkItem = ({ kind: 'task' } & FocusItem) | { kind: 'deleted' } | { kind: 'none' };

/** How much focus: its time, in milliseconds, and the completed focus sessions it adds up. */
export interface FocusSum {
  focusMs: number;
  sessions: number;
}

/** The focus history of a period (UC-48 step 2). */
export interface FocusHistory {
  period: FocusPeriod;
  /** All of it: no sessions when the period has none (AF-01). */
  total: FocusSum;
  /** Each day with focus, in order. */
  days: (FocusSum & { date: string })[];
  /** Each project with focus, the most first, then by name; the time of no project ("No project") last. */
  projects: (FocusSum & { project: FocusProject | null })[];
  /** Each work item with focus, the most first, then by title; "deleted work item", then "No work item", last. */
  workItems: (FocusSum & { workItem: FocusWorkItem })[];
}

/** A session's focus time: the length its start kept; from its start to its end in a record written before. */
export function focusTimeOf(record: Pick<SessionRecord, 'lengthMs' | 'startedAt' | 'endsAt'>): number {
  return record.lengthMs ?? Math.max(0, record.endsAt - record.startedAt);
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Adds a session of `ms` to the sum kept under `key`, made by `make` the first time. */
function add<K, T extends FocusSum>(sums: Map<K, T>, key: K, ms: number, make: () => T): void {
  const sum = sums.get(key) ?? make();
  sum.focusMs += ms;
  sum.sessions += 1;
  sums.set(key, sum);
}

const none = () => ({ focusMs: 0, sessions: 0 });

/**
 * Sums `records` over `period` (step 2): the completed focus sessions that ended on its days, in `timeZone` (the
 * device's when absent), per day, per project and per work item, each work item named by `item`: null when this device
 * holds it no more.
 */
export async function sumFocus(
  records: readonly SessionRecord[],
  period: FocusPeriod,
  item: (id: string) => Promise<FocusItem | null>,
  timeZone?: string,
): Promise<FocusHistory> {
  const total = none();
  const days = new Map<string, FocusSum & { date: string }>();
  const projects = new Map<string | null, FocusSum & { project: FocusProject | null }>();
  const workItems = new Map<string, FocusSum & { workItem: FocusWorkItem }>();
  const items = new Map<string, FocusItem | null>();
  for (const record of records) {
    const date = localDate(new Date(record.endsAt), timeZone);
    if (record.kind !== 'focus' || record.state !== 'completed' || date < period.from || date > period.to) {
      continue;
    }
    const ms = focusTimeOf(record);
    total.focusMs += ms;
    total.sessions += 1;
    add(days, date, ms, () => ({ date, ...none() }));
    const { workItemId } = record;
    if (workItemId !== null && !items.has(workItemId)) {
      items.set(workItemId, await item(workItemId));
    }
    const held = workItemId === null ? null : (items.get(workItemId) ?? null);
    const workItem: FocusWorkItem =
      held !== null ? { kind: 'task', ...held } : workItemId === null ? { kind: 'none' } : { kind: 'deleted' };
    const project = held?.project ?? null;
    add(projects, project?.id ?? null, ms, () => ({ project, ...none() }));
    add(workItems, held?.id ?? workItem.kind, ms, () => ({ workItem, ...none() }));
  }
  const rank = { task: 0, deleted: 1, none: 2 };
  const titleOf = ({ workItem }: { workItem: FocusWorkItem }) => (workItem.kind === 'task' ? workItem.title : '');
  return {
    period,
    total,
    days: [...days.values()].sort((a, b) => byText(a.date, b.date)),
    projects: [...projects.values()].sort(
      (a, b) =>
        Number(a.project === null) - Number(b.project === null) ||
        b.focusMs - a.focusMs ||
        byText(a.project?.name ?? '', b.project?.name ?? ''),
    ),
    workItems: [...workItems.values()].sort(
      (a, b) =>
        rank[a.workItem.kind] - rank[b.workItem.kind] || b.focusMs - a.focusMs || byText(titleOf(a), titleOf(b)),
    ),
  };
}

/** A focus time in words, to the nearest minute: "0 min", "25 min", "1 h 15 min", "2 h". */
export function formatFocusTime(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) {
    return `${String(rest)} min`;
  }
  return rest === 0 ? `${String(hours)} h` : `${String(hours)} h ${String(rest)} min`;
}
