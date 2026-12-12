import {
  isMosaicError,
  POMODORO_SETTING_FIELDS,
  pomodoroSettingProblem,
  PomodoroSettingsInvalidError,
  VaultLockedError,
  type PomodoroSessions,
  type PomodoroSettingField,
  type PomodoroSettings,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** What the Pomodoro settings ask of the vault's Pomodoro sessions. */
export type PomodoroSettingsService = Pick<PomodoroSessions, 'settings' | 'changeSettings'>;

/** The values as typed in the form, by setting. */
export type PomodoroSettingsForm = Record<PomodoroSettingField, string>;

export interface PomodoroSettingsState {
  /** Whether there are settings to show: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The vault's settings, once read; null before. */
  settings: PomodoroSettings | null;
  loadProblem: 'locked' | 'unavailable' | null;
  /** Whether a save is under way. */
  saving: boolean;
  /** Why each value typed cannot be (AF-01), by setting; empty when none is refused. */
  problems: Partial<Record<PomodoroSettingField, string>>;
  /** Why the last save did not happen, when not for a value. */
  saveProblem: string | null;
  /** What the last save changed, in the settings' order; null before a save, or once the values are typed again. */
  saved: PomodoroSettingField[] | null;
  /** Reads the settings (UC-49 step 1). */
  load: () => Promise<void>;
  /**
   * Saves the values typed (step 2): each must be a whole number from 1 to its most, or nothing is saved and each one
   * refused says why (AF-01). Answers whether they were saved.
   */
  save: (form: PomodoroSettingsForm) => Promise<boolean>;
  /** The User types again: what the last save said goes. */
  edit: () => void;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface PomodoroSettingsStoreOptions {
  /** The vault's sessions; null when the app has no vault (no server, until UC-54). */
  pomodoro: (() => PomodoroSettingsService) | null;
  /** The sync, after which the settings are read again: another device's change shows live. */
  sync: ProjectsSyncSource | null;
  /** The settings changed here: what offers a break reads them again. */
  onChanged?: () => void;
}

const PROBLEMS = {
  locked: "The vault's keys are not on this device: unlock the vault to change the Pomodoro settings.",
  unavailable: 'The Pomodoro settings cannot be saved right now. Try again.',
};

/** A value as typed: a whole number, or NaN, which the settings refuse saying why (AF-01). */
export function settingValueOf(text: string): number {
  return /^\s*\d+\s*$/u.test(text) ? Number(text) : Number.NaN;
}

/**
 * The Pomodoro settings on screen (UC-49): read when shown and after every sync that finished, so a change made on
 * another device shows live; saved from the form, each value checked first, so a value refused says why without anything
 * being saved (AF-01).
 */
export function createPomodoroSettingsStore({
  pomodoro,
  sync,
  onChanged,
}: PomodoroSettingsStoreOptions): StoreApi<PomodoroSettingsState> {
  let readings = 0;

  const store = createStore<PomodoroSettingsState>()((set, get) => ({
    available: pomodoro !== null,
    settings: null,
    loadProblem: null,
    saving: false,
    problems: {},
    saveProblem: null,
    saved: null,

    async load() {
      if (pomodoro === null) {
        return;
      }
      const reading = ++readings;
      try {
        const settings = await pomodoro().settings();
        if (reading === readings) {
          set({ settings, loadProblem: null });
        }
      } catch (error) {
        if (reading === readings) {
          set({ loadProblem: error instanceof VaultLockedError ? 'locked' : 'unavailable' });
        }
      }
    },

    async save(form) {
      if (pomodoro === null || get().saving) {
        return false;
      }
      const changes: PomodoroSettings = {
        focusMinutes: settingValueOf(form.focusMinutes),
        shortBreakMinutes: settingValueOf(form.shortBreakMinutes),
        longBreakMinutes: settingValueOf(form.longBreakMinutes),
        sessionsBeforeLongBreak: settingValueOf(form.sessionsBeforeLongBreak),
      };
      const problems: PomodoroSettingsState['problems'] = {};
      for (const field of POMODORO_SETTING_FIELDS) {
        const problem = pomodoroSettingProblem(field, changes[field]);
        if (problem !== null) {
          problems[field] = problem;
        }
      }
      if (Object.keys(problems).length > 0) {
        set({ problems, saveProblem: null, saved: null });
        return false;
      }
      set({ saving: true, problems: {}, saveProblem: null, saved: null });
      try {
        const { settings, changed } = await pomodoro().changeSettings(changes);
        readings += 1;
        set({ settings, saved: changed, loadProblem: null });
        if (changed.length > 0) {
          onChanged?.();
        }
        return true;
      } catch (error) {
        if (error instanceof PomodoroSettingsInvalidError) {
          set({ problems: Object.fromEntries(error.problems.map(({ field, message }) => [field, message])) });
        } else if (error instanceof VaultLockedError) {
          set({ saveProblem: PROBLEMS.locked });
        } else {
          set({ saveProblem: isMosaicError(error) ? error.message : PROBLEMS.unavailable });
        }
        return false;
      } finally {
        set({ saving: false });
      }
    },

    edit() {
      if (get().saved !== null) {
        set({ saved: null });
      }
    },

    forget() {
      readings += 1;
      set({ settings: null, loadProblem: null, problems: {}, saveProblem: null, saved: null });
    },
  }));

  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (store.getState().settings !== null) {
      void store.getState().load();
    }
  });
  return store;
}
