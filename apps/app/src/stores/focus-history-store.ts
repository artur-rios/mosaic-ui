import { localDate, VaultLockedError, type FocusHistory, type FocusPeriod, type PomodoroSessions } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** What the focus history asks of the vault's Pomodoro sessions. */
export type FocusHistoryService = Pick<PomodoroSessions, 'complete' | 'history'>;

export interface FocusHistoryState {
  /** Whether there is a history to read: not without a vault to sync, until UC-54. */
  available: boolean;
  /** Today, YYYY-MM-DD, as the device's calendar said when last checked: "today", "this week" and "this month" hold it. */
  today: string;
  /** The period shown; null before any is. */
  period: FocusPeriod | null;
  /** The history of the period shown, once read; null before. */
  history: FocusHistory | null;
  loadProblem: 'locked' | 'unavailable' | null;
  /** Shows the period: reads its history (UC-48 steps 1 and 2). */
  show: (period: FocusPeriod) => Promise<void>;
  /** Reads the period shown again, when there is one. */
  refresh: () => Promise<void>;
  /** Takes today again from the device's calendar: the screen asks whenever it shows again or takes the focus. */
  checkDay: () => void;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface FocusHistoryStoreOptions {
  /** The vault's sessions; null when the app has no vault (no server, until UC-54). */
  pomodoro: (() => FocusHistoryService) | null;
  /** The sync, after which the period shown is read again: another device's sessions show live. */
  sync: ProjectsSyncSource | null;
  /** The device's time zone, as it is now: its own when absent. */
  timeZone?: string | (() => string | undefined);
}

/**
 * The focus history on screen (UC-48): the history of the period shown, read when it is shown and after every sync that
 * finished, a session whose end has passed completed first (UC-47 AF-01), as every reading of the sessions does; only the
 * latest reading started shows. Today follows the device's calendar when the screen asks.
 */
export function createFocusHistoryStore({
  pomodoro,
  sync,
  timeZone,
}: FocusHistoryStoreOptions): StoreApi<FocusHistoryState> {
  let readings = 0;
  const zone = () => (typeof timeZone === 'function' ? timeZone() : timeZone);
  const todayNow = () => localDate(new Date(), zone());

  async function read(service: () => FocusHistoryService, period: FocusPeriod): Promise<void> {
    const reading = ++readings;
    try {
      await service().complete();
      const history = await service().history(period);
      if (reading === readings) {
        store.setState({ history, loadProblem: null });
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({ history: null, loadProblem: error instanceof VaultLockedError ? 'locked' : 'unavailable' });
      }
    }
  }

  const store = createStore<FocusHistoryState>()((set, get) => ({
    available: pomodoro !== null,
    today: todayNow(),
    period: null,
    history: null,
    loadProblem: null,

    async show(period) {
      if (pomodoro === null) {
        return;
      }
      set({ period });
      await read(pomodoro, period);
    },

    async refresh() {
      const { period } = get();
      if (pomodoro !== null && period !== null) {
        await read(pomodoro, period);
      }
    },

    checkDay() {
      const today = todayNow();
      if (today !== get().today) {
        set({ today });
      }
    },

    forget() {
      readings += 1;
      set({ period: null, history: null, loadProblem: null });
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
