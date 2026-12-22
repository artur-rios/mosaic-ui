import {
  isMosaicError,
  localDate,
  msUntilNextDay,
  VaultLockedError,
  type Today,
  type TodayView,
  type WorkItems,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** Why the dashboard's lists could not be read, in the terms the screen speaks. */
export type TodayProblem = { kind: 'locked' } | { kind: 'unavailable' };

export interface TodayState {
  /** Whether there is a dashboard to read: not without a vault to sync, until UC-54 lets a vault be kept on the device. */
  available: boolean;
  /** Today's lists, once read; null before. */
  view: TodayView | null;
  loadProblem: TodayProblem | null;
  /** Reads today's lists (UC-38 steps 2 to 4). */
  load: () => Promise<void>;
  /**
   * Reads the lists again when the day on the device's calendar is no longer theirs (AF-03): the screen asks whenever it
   * shows again or takes the focus, which a computer waking after midnight, or a new time zone, needs.
   */
  checkDay: () => void;
  /**
   * Reads the lists again at each local midnight while the dashboard is open (AF-03); answers what stops it.
   */
  watchDay: () => () => void;
  /** Reads the lists again when they were read, as after a task was planned elsewhere (UC-39). */
  refresh: () => Promise<void>;
  /** The task being added to today or removed from it (UC-39); null when none is. */
  planning: string | null;
  /** Why the last change of a plan was not made. */
  planProblem: string | null;
  /**
   * Adds the task `taskId` to today, or removes it (UC-39 steps 1 to 3), one at a time, then reads the lists again;
   * answers whether it was done, saying why not.
   */
  setPlanned: (taskId: string, planned: boolean) => Promise<boolean>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface TodayStoreOptions {
  /** The vault's dashboard; null when the app has no vault (no server, until UC-54). */
  today: (() => Pick<Today, 'read'>) | null;
  /** The work items, which the dashboard adds to today and removes from it (UC-39); none without a vault. */
  workItems?: (() => Pick<WorkItems, 'planForToday' | 'removeFromToday'>) | null;
  /** A task was added to today or removed from it here: what shows tasks reads them again. */
  onPlanned?: () => void;
  /** The sync, after which the lists are read again: another device's change shows live. */
  sync: ProjectsSyncSource | null;
  /** The device's time zone, as it is now: its own when absent. */
  timeZone?: string | (() => string | undefined);
}

const PLANNING = {
  locked: "The vault's keys are not on this device: unlock the vault to plan a task.",
  unavailable: 'The task cannot be planned right now. Try again.',
};

/** What to say of `error`, a refusal of adding a task to today or removing it. */
function planProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return PLANNING.locked;
  }
  return isMosaicError(error) ? error.message : PLANNING.unavailable;
}

/**
 * The Today dashboard on screen (UC-38): its lists, read when it opens, after every sync that finished (a task or a note
 * changed on another device shows), and for the new day when the day changes while it is open (AF-03): at the local
 * midnight, or when the device's clock or time zone moved meanwhile. Only the latest reading started shows. A task is
 * added to today from the suggestions, or removed from the planned ones (UC-39), and the lists read again.
 */
export function createTodayStore({
  today,
  workItems = null,
  onPlanned,
  sync,
  timeZone,
}: TodayStoreOptions): StoreApi<TodayState> {
  let readings = 0;
  const zone = () => (typeof timeZone === 'function' ? timeZone() : timeZone);

  async function read(service: () => Pick<Today, 'read'>): Promise<void> {
    const reading = ++readings;
    try {
      const view = await service().read();
      if (reading === readings) {
        store.setState({ view, loadProblem: null });
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({
          view: null,
          loadProblem: error instanceof VaultLockedError ? { kind: 'locked' } : { kind: 'unavailable' },
        });
      }
    }
  }

  const store = createStore<TodayState>()((set, get) => ({
    available: today !== null,
    view: null,
    loadProblem: null,

    async load() {
      if (today !== null) {
        await read(today);
      }
    },

    checkDay() {
      const { view } = get();
      if (view !== null && localDate(new Date(), zone()) !== view.date) {
        void get().load();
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
      if (today !== null && get().view !== null) {
        await read(today);
      }
    },

    planning: null,
    planProblem: null,

    async setPlanned(taskId, planned) {
      if (workItems === null || get().planning !== null) {
        return false;
      }
      set({ planning: taskId, planProblem: null });
      try {
        await (planned ? workItems().planForToday(taskId) : workItems().removeFromToday(taskId));
        onPlanned?.();
        return true;
      } catch (error) {
        set({ planProblem: planProblemOf(error) });
        return false;
      } finally {
        set({ planning: null });
        await get().refresh();
      }
    },

    forget() {
      readings += 1;
      set({ view: null, loadProblem: null, planProblem: null });
    },
  }));

  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (today !== null && store.getState().view !== null) {
      void read(today);
    }
  });
  return store;
}
