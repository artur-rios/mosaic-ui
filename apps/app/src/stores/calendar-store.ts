import {
  isMosaicError,
  isReschedulable,
  localDate,
  msUntilNextDay,
  VaultLockedError,
  type Calendar,
  type CalendarEntry,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** Why the calendar's entries could not be read, in the terms the screen speaks. */
export type CalendarProblem = { kind: 'locked' } | { kind: 'unavailable' };

/** A work item moved to another day (UC-42): which, its title, and the day it is due now. */
export interface CalendarMoved {
  id: string;
  title: string;
  date: string;
}

const MOVING = {
  locked: "The vault's keys are not on this device: unlock the vault to move a task.",
  unavailable: 'The task cannot be moved right now. Try again.',
};

/** What to say of `error`, a refusal of moving a work item to another day. */
function moveProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return MOVING.locked;
  }
  return isMosaicError(error) ? error.message : MOVING.unavailable;
}

export interface CalendarState {
  /** Whether there is a calendar to read: not without a vault to sync, until UC-54 lets a vault be kept on the device. */
  available: boolean;
  /** Today, YYYY-MM-DD, as the device's calendar said when last checked: the day the views mark and open on. */
  today: string;
  /** The days shown, both ends included; null before any is. */
  range: { from: string; to: string } | null;
  /** What is on the calendar on the days shown, once read; null before. */
  entries: CalendarEntry[] | null;
  loadProblem: CalendarProblem | null;
  /** Shows the days from `from` to `to`, both included: reads their entries (UC-40 step 2). */
  show: (from: string, to: string) => Promise<void>;
  /**
   * Takes today again from the device's calendar (UC-38 AF-03, as the dashboard does): the screen asks whenever it shows
   * again or takes the focus, which a computer waking after midnight, or a new time zone, needs.
   */
  checkDay: () => void;
  /** Takes today again at each local midnight while the calendar is open; answers what stops it. */
  watchDay: () => () => void;
  /** Reads the days shown again, when there are any. */
  refresh: () => Promise<void>;
  /** Whether a work item is being moved to another day: another move waits for none. */
  moving: boolean;
  /** The last work item moved to another day, which the screen says (UC-42); null before, or after a refusal. */
  moved: CalendarMoved | null;
  /** Why the last move was refused, in words; null when it was not. */
  moveProblem: string | null;
  /**
   * Moves the entry to the day `date` (UC-42 step 2, FR-CA-07): a work item's due date, its time kept, saved and synced
   * like any edit; then the days are read again. Only a work item moves (AF-01): any other entry moves nothing. One move at
   * a time: one asked while another goes on is not made. Answers whether it moved.
   */
  reschedule: (entry: CalendarEntry, date: string) => Promise<boolean>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface CalendarStoreOptions {
  /** The vault's calendar; null when the app has no vault (no server, until UC-54). */
  calendar: (() => Pick<Calendar, 'entries' | 'reschedule'>) | null;
  /** The sync, after which the days shown are read again: another device's change shows live. */
  sync: ProjectsSyncSource | null;
  /** The device's time zone, as it is now: its own when absent. */
  timeZone?: string | (() => string | undefined);
  /** A work item was moved to another day here (UC-42): what shows it elsewhere, the board and the dashboard, reads again. */
  onRescheduled?: () => void;
}

/**
 * The calendar on screen (UC-40): the entries of the days shown, read when they are shown and after every sync that
 * finished, so a work item another device dated shows live; only the latest reading started shows. Today follows the
 * device's calendar, at the local midnight and when the screen asks, so the views mark it and open on it.
 */
export function createCalendarStore({
  calendar,
  sync,
  timeZone,
  onRescheduled,
}: CalendarStoreOptions): StoreApi<CalendarState> {
  let readings = 0;
  const zone = () => (typeof timeZone === 'function' ? timeZone() : timeZone);
  const todayNow = () => localDate(new Date(), zone());

  async function read(service: () => Pick<Calendar, 'entries'>, from: string, to: string): Promise<void> {
    const reading = ++readings;
    try {
      const entries = await service().entries(from, to);
      if (reading === readings) {
        store.setState({ entries, loadProblem: null });
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({
          entries: null,
          loadProblem: error instanceof VaultLockedError ? { kind: 'locked' } : { kind: 'unavailable' },
        });
      }
    }
  }

  const store = createStore<CalendarState>()((set, get) => ({
    available: calendar !== null,
    today: todayNow(),
    range: null,
    entries: null,
    loadProblem: null,

    async show(from, to) {
      if (calendar === null) {
        return;
      }
      set({ range: { from, to } });
      await read(calendar, from, to);
    },

    checkDay() {
      const today = todayNow();
      if (today !== get().today) {
        set({ today });
      }
    },

    watchDay() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const schedule = () => {
        timer = setTimeout(
          () => {
            get().checkDay();
            schedule();
          },
          msUntilNextDay(new Date(), zone()),
        );
      };
      schedule();
      return () => {
        clearTimeout(timer);
      };
    },

    async refresh() {
      const { range } = get();
      if (calendar !== null && range !== null) {
        await read(calendar, range.from, range.to);
      }
    },

    moving: false,
    moved: null,
    moveProblem: null,

    async reschedule(entry, date) {
      if (calendar === null || !isReschedulable(entry) || get().moving) {
        return false;
      }
      set({ moving: true, moveProblem: null });
      try {
        const moved = await calendar().reschedule(entry, date);
        set({ moved: { id: moved.id, title: moved.title, date: moved.date } });
        onRescheduled?.();
        return true;
      } catch (error) {
        set({ moved: null, moveProblem: moveProblemOf(error) });
        return false;
      } finally {
        set({ moving: false });
        await get().refresh();
      }
    },

    forget() {
      readings += 1;
      set({ range: null, entries: null, loadProblem: null, moved: null, moveProblem: null });
    },
  }));

  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    void store.getState().refresh();
  });
  return store;
}
