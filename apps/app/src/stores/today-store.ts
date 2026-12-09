import { localDate, msUntilNextDay, VaultLockedError, type Today, type TodayView } from '@mosaic/core';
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
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface TodayStoreOptions {
  /** The vault's dashboard; null when the app has no vault (no server, until UC-54). */
  today: (() => Pick<Today, 'read'>) | null;
  /** The sync, after which the lists are read again: another device's change shows live. */
  sync: ProjectsSyncSource | null;
  /** The device's time zone, as it is now: its own when absent. */
  timeZone?: string | (() => string | undefined);
}

/**
 * The Today dashboard on screen (UC-38): its lists, read when it opens, after every sync that finished (a task or a note
 * changed on another device shows), and for the new day when the day changes while it is open (AF-03): at the local
 * midnight, or when the device's clock or time zone moved meanwhile. Only the latest reading started shows.
 */
export function createTodayStore({ today, sync, timeZone }: TodayStoreOptions): StoreApi<TodayState> {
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

    forget() {
      readings += 1;
      set({ view: null, loadProblem: null });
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
