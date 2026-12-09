import { localDate, msUntilNextDay, VaultLockedError, type Calendar, type CalendarEntry } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** Why the calendar's entries could not be read, in the terms the screen speaks. */
export type CalendarProblem = { kind: 'locked' } | { kind: 'unavailable' };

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
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface CalendarStoreOptions {
  /** The vault's calendar; null when the app has no vault (no server, until UC-54). */
  calendar: (() => Pick<Calendar, 'entries'>) | null;
  /** The sync, after which the days shown are read again: another device's change shows live. */
  sync: ProjectsSyncSource | null;
  /** The device's time zone, as it is now: its own when absent. */
  timeZone?: string | (() => string | undefined);
}

/**
 * The calendar on screen (UC-40): the entries of the days shown, read when they are shown and after every sync that
 * finished, so a work item another device dated shows live; only the latest reading started shows. Today follows the
 * device's calendar, at the local midnight and when the screen asks, so the views mark it and open on it.
 */
export function createCalendarStore({ calendar, sync, timeZone }: CalendarStoreOptions): StoreApi<CalendarState> {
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

    forget() {
      readings += 1;
      set({ range: null, entries: null, loadProblem: null });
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
