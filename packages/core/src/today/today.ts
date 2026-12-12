import { AgentDeviceRefusedError } from '../accounts/errors';
import type { PinnedNote } from '../notes/note-pins';
import type { RecentNote } from '../notes/recent-notes';
import { systemClock, type Clock } from '../platform/clock';
import { localDate } from '../projects/recurrence';
import type { DueMilestone } from '../projects/milestones';
import type { DueTask, PlannedTask, SuggestedTask } from '../projects/work-items';

// The Today dashboard (UC-38): what the app opens on and `mosaic today` prints, read here once for both. Each list is a
// section of its own, side by side, so the use cases after UC-38 each add theirs beside the others:
//
//   due          the open work items due today or overdue (FR-TD-02)
//   milestones   the open milestones due today or overdue, each with its open issues not on `due` already (FR-TD-02,
//                UC-65, the owner's decision of 2026-12-12 that only open milestones count)
//   planned      the open work items planned for today or an earlier day, those due left to `due` (UC-39, FR-TD-03)
//   suggestions  open work items to add to today: started, or due within 7 days (UC-39 step 1)
//   recentNotes  the notes changed most recently on any device (FR-TD-07)
//   pinnedNotes  the pinned notes (FR-TD-07)
//
// to come: `events`, today's events of Mosaic's calendar and the subscribed ones (UC-41, UC-43, FR-TD-06).

/** Why an agent device reads no notes for the dashboard (the System Requirements Document §7). */
const AGENT_READS_NO_NOTES = 'An agent device cannot read notes.';

/** The day on the dashboard (UC-38). */
export interface TodayView {
  /** Today, YYYY-MM-DD, on the device's calendar: the day the lists are for. */
  date: string;
  /** The open work items due today or overdue, overdue first (WorkItems.dueBy). */
  due: DueTask[];
  /** The open milestones due today or overdue with their open issues not due already, overdue first (Milestones.dueBy). */
  milestones: DueMilestone[];
  /** The open work items planned for today or an earlier day, not due, the oldest plan first (WorkItems.plannedBy). */
  planned: PlannedTask[];
  /** Open work items to add to today, 8 at most (WorkItems.suggestedFor). */
  suggestions: SuggestedTask[];
  /** The notes changed most recently, the pinned ones left out; null where notes cannot be read (an agent device). */
  recentNotes: RecentNote[] | null;
  /** The pinned notes, by title; null where notes cannot be read (an agent device). */
  pinnedNotes: PinnedNote[] | null;
}

export interface TodayOptions {
  workItems: () => {
    dueBy(today: string): Promise<DueTask[]>;
    plannedBy(today: string): Promise<PlannedTask[]>;
    suggestedFor(today: string): Promise<SuggestedTask[]>;
  };
  /** The projects' milestones (UC-65); none listed when absent. */
  milestones?: () => { dueBy(today: string): Promise<DueMilestone[]> };
  /** The vault's notes; null where there are none to read. */
  notes: (() => { recentNotes(): Promise<RecentNote[]>; pinnedNotes(): Promise<PinnedNote[]> }) | null;
  /** Whether this is a full device: an agent device reads no notes (§7). */
  keys: { requireFullDevice(refusal: string): Promise<void> };
  clock?: Clock;
  /** The time zone of the device's calendar, whose today the lists are for: its own when absent. */
  timeZone?: string;
}

/** The Today dashboard's lists (UC-38 steps 2 and 4, UC-39), for the app and the CLI. */
export class Today {
  private readonly clock: Clock;

  constructor(private readonly options: TodayOptions) {
    this.clock = options.clock ?? systemClock;
  }

  /** Today's lists, as the device's calendar says today is. */
  async read(): Promise<TodayView> {
    // A device without the vault's keys says so first (VaultLockedError), before anything is read.
    const readsNotes = await this.readsNotes();
    const date = localDate(this.clock.now(), this.options.timeZone);
    const workItems = this.options.workItems();
    const due = await workItems.dueBy(date);
    const milestones = (await this.options.milestones?.().dueBy(date)) ?? [];
    const planned = await workItems.plannedBy(date);
    const suggestions = await workItems.suggestedFor(date);
    const notes = readsNotes ? (this.options.notes?.() ?? null) : null;
    return {
      date,
      due,
      milestones,
      planned,
      suggestions,
      recentNotes: notes === null ? null : await notes.recentNotes(),
      pinnedNotes: notes === null ? null : await notes.pinnedNotes(),
    };
  }

  /** Whether this device reads notes: a full device does, an agent device does not (§7). */
  private async readsNotes(): Promise<boolean> {
    try {
      await this.options.keys.requireFullDevice(AGENT_READS_NO_NOTES);
      return true;
    } catch (error) {
      if (error instanceof AgentDeviceRefusedError) {
        return false;
      }
      throw error;
    }
  }
}

/**
 * How long from `now` until the next day begins on the calendar of `timeZone` (the device's own when absent), in
 * milliseconds (UC-38 AF-03: the dashboard reads its lists again then). A day is not always 24 hours: the clocks go back
 * or forward in some time zones, so the first instant of the next day is searched for.
 */
export function msUntilNextDay(now: Date, timeZone?: string): number {
  const today = localDate(now, timeZone);
  const start = now.getTime();
  // Within 26 hours, however a time zone moves its clocks, the day has changed.
  let before = start;
  let after = start + 26 * 3_600_000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localDate(new Date(middle), timeZone) === today) {
      before = middle;
    } else {
      after = middle;
    }
  }
  return after - start;
}
