// The vault's Pomodoro settings (FR-PO-09, the System Requirements Document §4.14 PomodoroSettings): the focus, short
// break and long break lengths, in minutes, and the focus sessions before a long break. UC-49 keeps them as a record of
// the vault, synced, and lets the User change them; until it does, every device reads the defaults here, and a session
// takes its length from what `read` answers when it starts (UC-45), so UC-49 only gives `read` its record.

/** What the Pomodoro settings say (§4.14): each value 1 or more. */
export interface PomodoroSettings {
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  sessionsBeforeLongBreak: number;
}

/** The settings until the User changes them (FR-PO-09, UC-49 step 1): 25, 5 and 15 minutes, and 4 sessions. */
export const DEFAULT_POMODORO_SETTINGS: Readonly<PomodoroSettings> = Object.freeze({
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
});

/** Where the sessions read the vault's Pomodoro settings from. */
export interface PomodoroSettingsSource {
  /** The settings as they are now: a copy, the caller's to change. */
  read(): Promise<PomodoroSettings>;
}

/** The settings before UC-49 adds their record: the defaults. */
export const defaultPomodoroSettings: PomodoroSettingsSource = {
  read: () => Promise.resolve({ ...DEFAULT_POMODORO_SETTINGS }),
};
