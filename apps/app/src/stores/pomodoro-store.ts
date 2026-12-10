import {
  isMosaicError,
  SessionRunningError,
  VaultLockedError,
  type Notifier,
  type PomodoroSession,
  type PomodoroSessions,
  type SessionKind,
  type SessionOffer,
  type StartSession,
  type SupersededNotice,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** What the app asks of the vault's Pomodoro sessions. */
export type PomodoroService = Pick<
  PomodoroSessions,
  | 'current'
  | 'start'
  | 'settle'
  | 'superseded'
  | 'dismissSuperseded'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'complete'
  | 'offer'
  | 'skipOffer'
>;

export interface PomodoroState {
  /** Whether there is Pomodoro to show: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The session on, or the last one, ended, waiting for its completion; null when none. */
  session: PomodoroSession | null;
  /** What comes next, with none on, after the session completed last (UC-47 step 4); null when nothing is offered. */
  offer: SessionOffer | null;
  /** Why this device's session was stopped by a later start on another device; null when there is nothing to say. */
  notice: SupersededNotice | null;
  loadProblem: 'locked' | 'unavailable' | null;
  /** Whether a start is under way. */
  starting: boolean;
  /** A session is on: the start of a session of `kind` waits for the User's answer (AF-01); null when nothing is asked. */
  confirm: { session: PomodoroSession; workItemId: string | null; kind: SessionKind } | null;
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
  /**
   * Starts what is offered (UC-47 step 4): the break after a focus session, or the next focus session, on its own, after
   * a break (AF-02); asking first when a session is on (FR-PO-05). Answers whether it started.
   */
  startNext: () => Promise<boolean>;
  /** The User skipped what is offered: this device offers it no more. */
  skipOffer: () => Promise<void>;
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
  /** Runs `run` in `ms` milliseconds; answers what cancels it. A timeout by default: the end of the session shown. */
  timer?: (run: () => void, ms: number) => () => void;
}

/** The longest a timeout waits: past it, a browser runs it at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function timeout(run: () => void, ms: number): () => void {
  const handle = setTimeout(run, Math.min(ms, MAX_TIMEOUT_MS));
  return () => {
    clearTimeout(handle);
  };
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
 * the end's notification is planned again. Every reading marks completed first a session whose end has passed (UC-47
 * step 2, AF-01), and the end of the session shown running is waited for, so the first device to see it completes it;
 * the end's notification is planned again then. With none on, what comes next shows, to start or skip (step 4). Only the
 * latest reading shows.
 */
export function createPomodoroStore({
  pomodoro,
  notifier,
  sync,
  onChanged,
  timer = timeout,
}: PomodoroStoreOptions): StoreApi<PomodoroState> {
  let readings = 0;

  async function read(service: () => PomodoroService): Promise<void> {
    const reading = ++readings;
    try {
      // A session whose end has passed is completed before it shows (UC-47 step 2, AF-01).
      const completed = await service().complete();
      const session = await service().current();
      const offer = await service().offer();
      const notice = await service().superseded();
      if (reading === readings) {
        store.setState({ session, offer, notice, loadProblem: null });
      }
      if (completed.length > 0) {
        onChanged?.();
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({ loadProblem: error instanceof VaultLockedError ? 'locked' : 'unavailable' });
      }
    }
  }

  async function begin(kind: SessionKind, workItemId: string | null, stopCurrent: boolean): Promise<boolean> {
    if (pomodoro === null || store.getState().starting) {
      return false;
    }
    // Asked within the press, before anything is awaited: the browser asks only from what the User pressed.
    const permission = notifier.askPermission?.().catch(() => false);
    store.setState({ starting: true, startProblem: null, confirm: null });
    try {
      const input: StartSession = kind === 'focus' ? { workItemId } : { kind };
      const { session } = await pomodoro().start(stopCurrent ? { ...input, stopCurrent } : input);
      readings += 1;
      // The countdown shows at once; what is said of notifications waits on the answer, however long it takes (AF-03).
      store.setState({ session, offer: null, notificationsOff: false });
      void permission?.then((allowed) => {
        if (store.getState().session?.id === session.id) {
          store.setState({ notificationsOff: !allowed });
        }
      });
      onChanged?.();
      return true;
    } catch (error) {
      if (error instanceof SessionRunningError) {
        store.setState({ confirm: { session: error.session, workItemId, kind } });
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
    offer: null,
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
      return begin('focus', workItemId, false);
    },

    async startNext() {
      const { offer } = get();
      return offer === null ? false : begin(offer.next, null, false);
    },

    async skipOffer() {
      const { offer } = get();
      if (pomodoro === null || offer === null) {
        return;
      }
      set({ offer: null });
      await pomodoro()
        .skipOffer(offer.after.id)
        .catch(() => undefined);
    },

    async confirmStop() {
      const { confirm } = get();
      return confirm === null ? false : begin(confirm.kind, confirm.workItemId, true);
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
        offer: null,
        notice: null,
        loadProblem: null,
        confirm: null,
        startProblem: null,
        notificationsOff: false,
        changeProblem: null,
      });
    },
  }));

  // The end of the session shown running is waited for: then the sessions are read again, which completes it (UC-47 step
  // 2). An end already passed waits for the next reading.
  let cancelEnd: (() => void) | null = null;
  store.subscribe((state, previous) => {
    if (state.session === previous.session) {
      return;
    }
    cancelEnd?.();
    cancelEnd = null;
    const { session } = state;
    const left = session?.state === 'running' ? session.endsAt.getTime() - Date.now() : 0;
    if (pomodoro !== null && left > 0) {
      cancelEnd = timer(() => {
        cancelEnd = null;
        void read(pomodoro);
      }, left);
    }
  });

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
