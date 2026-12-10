import {
  isMosaicError,
  SessionRunningError,
  VaultLockedError,
  type Notifier,
  type PomodoroSession,
  type PomodoroSessions,
  type SupersededNotice,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** What the app asks of the vault's Pomodoro sessions. */
export type PomodoroService = Pick<
  PomodoroSessions,
  'current' | 'start' | 'settle' | 'superseded' | 'dismissSuperseded' | 'pause' | 'resume' | 'stop'
>;

export interface PomodoroState {
  /** Whether there is Pomodoro to show: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The session on, or the last one, ended, waiting for its completion; null when none. */
  session: PomodoroSession | null;
  /** Why this device's session was stopped by a later start on another device; null when there is nothing to say. */
  notice: SupersededNotice | null;
  loadProblem: 'locked' | 'unavailable' | null;
  /** Whether a start is under way. */
  starting: boolean;
  /** A session is on: the start waits for the User's answer (AF-01); null when nothing is asked. */
  confirm: { session: PomodoroSession; workItemId: string | null } | null;
  /** Why the last start did not happen. */
  startProblem: string | null;
  /** Notifications are not allowed on this device (AF-03): the end will not ring here, the countdown shows anyway. */
  notificationsOff: boolean;
  /** Whether a pause, a resume or a stop is under way (UC-46). */
  changing: boolean;
  /** Why the last pause, resume or stop did not happen. */
  changeProblem: string | null;
  /** Reads the session on and what there is to say of this device's own. */
  load: () => Promise<void>;
  /**
   * Starts a focus session (UC-45 steps 1 and 2): on its own (Focus, `workItemId` null) or for a work item (▶). Asks for
   * permission to notify within the press (AF-03). With a session on, nothing starts: `confirm` asks first (AF-01).
   * Answers whether it started.
   */
  start: (workItemId: string | null) => Promise<boolean>;
  /** The User said yes (AF-01): the session on is stopped and the new one starts. */
  confirmStop: () => Promise<boolean>;
  /** The User said no (AF-01): nothing changes. */
  cancelStop: () => void;
  /**
   * Pauses the session shown (UC-46 step 1): it shows paused and its end's notification is cancelled. Answers whether it
   * was paused; nothing is done without a session shown or with a change under way.
   */
  pause: () => Promise<boolean>;
  /** Resumes the session shown (step 2): it runs again until its new end, whose notification is planned. */
  resume: () => Promise<boolean>;
  /** Stops the session shown, running or paused (step 3): none shows and its end's notification is cancelled. */
  stop: () => Promise<boolean>;
  /** The User read why this device's session was stopped. */
  dismissNotice: () => Promise<void>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface PomodoroStoreOptions {
  /** The vault's sessions; null when the app has no vault (no server, until UC-54). */
  pomodoro: (() => PomodoroService) | null;
  /** Asks for permission to notify, where the platform asks (the web version, the desktop apps, Android). */
  notifier: Pick<Notifier, 'askPermission'>;
  /** The sync, after which the sessions are settled and read again: another device's session shows live. */
  sync: ProjectsSyncSource | null;
  /** The sessions changed, here or synced in: the end's notification is planned again. */
  onChanged?: () => void;
}

const STARTING = {
  locked: "The vault's keys are not on this device: unlock the vault to start a session.",
  unavailable: 'The session cannot be started right now. Try again.',
};

const CHANGING = {
  locked: "The vault's keys are not on this device: unlock the vault to change the session.",
  unavailable: 'The session cannot be changed right now. Try again.',
};

function changeProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return CHANGING.locked;
  }
  return isMosaicError(error) ? error.message : CHANGING.unavailable;
}

function startProblemOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return STARTING.locked;
  }
  return isMosaicError(error) ? error.message : STARTING.unavailable;
}

/**
 * Pomodoro on screen (UC-45): the session on, read when shown, and after every sync that finished, the sessions settled
 * first (the owner's decision of 2026-12-10), so a session started on another device shows live with its countdown
 * (step 3). Focus and ▶ start one; with one on, the User is asked first (AF-01). Pause, Resume and Stop change the session
 * shown (UC-46), and a change made on another device shows after the sync that brings it (step 4, AF-02); after each,
 * the end's notification is planned again. Only the latest reading shows.
 */
export function createPomodoroStore({
  pomodoro,
  notifier,
  sync,
  onChanged,
}: PomodoroStoreOptions): StoreApi<PomodoroState> {
  let readings = 0;

  async function read(service: () => PomodoroService): Promise<void> {
    const reading = ++readings;
    try {
      const session = await service().current();
      const notice = await service().superseded();
      if (reading === readings) {
        store.setState({ session, notice, loadProblem: null });
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({ loadProblem: error instanceof VaultLockedError ? 'locked' : 'unavailable' });
      }
    }
  }

  async function begin(workItemId: string | null, stopCurrent: boolean): Promise<boolean> {
    if (pomodoro === null || store.getState().starting) {
      return false;
    }
    // Asked within the press, before anything is awaited: the browser asks only from what the User pressed.
    const permission = notifier.askPermission?.().catch(() => false);
    store.setState({ starting: true, startProblem: null, confirm: null });
    try {
      const { session } = await pomodoro().start(stopCurrent ? { workItemId, stopCurrent } : { workItemId });
      readings += 1;
      // The countdown shows at once; what is said of notifications waits on the answer, however long it takes (AF-03).
      store.setState({ session, notificationsOff: false });
      void permission?.then((allowed) => {
        if (store.getState().session?.id === session.id) {
          store.setState({ notificationsOff: !allowed });
        }
      });
      onChanged?.();
      return true;
    } catch (error) {
      if (error instanceof SessionRunningError) {
        store.setState({ confirm: { session: error.session, workItemId } });
      } else {
        store.setState({ startProblem: startProblemOf(error) });
      }
      return false;
    } finally {
      store.setState({ starting: false });
    }
  }

  /**
   * Pauses, resumes or stops the session shown (UC-46), then reads the sessions again, as the change left them or, refused,
   * as another device left them, and plans the end's notification again.
   */
  async function change(action: 'pause' | 'resume' | 'stop'): Promise<boolean> {
    const shown = store.getState().session;
    if (pomodoro === null || shown === null || store.getState().changing) {
      return false;
    }
    store.setState({ changing: true, changeProblem: null });
    let changed = false;
    try {
      const session = await pomodoro()[action](shown.id);
      readings += 1;
      store.setState({ session: action === 'stop' ? null : session });
      changed = true;
    } catch (error) {
      store.setState({ changeProblem: changeProblemOf(error) });
    } finally {
      store.setState({ changing: false });
    }
    await read(pomodoro);
    onChanged?.();
    return changed;
  }

  const store = createStore<PomodoroState>()((set, get) => ({
    available: pomodoro !== null,
    session: null,
    notice: null,
    loadProblem: null,
    starting: false,
    confirm: null,
    startProblem: null,
    notificationsOff: false,
    changing: false,
    changeProblem: null,

    async load() {
      if (pomodoro !== null) {
        await read(pomodoro);
      }
    },

    start(workItemId) {
      return begin(workItemId, false);
    },

    async confirmStop() {
      const { confirm } = get();
      return confirm === null ? false : begin(confirm.workItemId, true);
    },

    cancelStop() {
      set({ confirm: null });
    },

    pause() {
      return change('pause');
    },

    resume() {
      return change('resume');
    },

    stop() {
      return change('stop');
    },

    async dismissNotice() {
      const { notice } = get();
      if (pomodoro === null || notice === null) {
        return;
      }
      set({ notice: null });
      await pomodoro().dismissSuperseded(notice.session.id);
    },

    forget() {
      readings += 1;
      set({
        session: null,
        notice: null,
        loadProblem: null,
        confirm: null,
        startProblem: null,
        notificationsOff: false,
        changeProblem: null,
      });
    },
  }));

  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced || pomodoro === null) {
      return;
    }
    lastSynced = at;
    void (async () => {
      // Two sessions a sync brought together are settled before they show (the owner's decision of 2026-12-10).
      await pomodoro()
        .settle()
        .catch(() => []);
      await read(pomodoro);
      onChanged?.();
    })();
  });
  return store;
}
