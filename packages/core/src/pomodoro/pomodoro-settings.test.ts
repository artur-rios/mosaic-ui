import { describe, expect, it } from 'vitest';

import { DEFAULT_POMODORO_SETTINGS, defaultPomodoroSettings } from './pomodoro-settings';

// FR-PO-09: the vault's Pomodoro settings default to 25, 5 and 15 minutes and 4 sessions. UC-49 adds their record and
// screen; until then every session takes the defaults.

describe('the Pomodoro settings', () => {
  it('given no settings saved, when read, then they are 25, 5 and 15 minutes and 4 sessions', async () => {
    // Arrange
    const settings = defaultPomodoroSettings;

    // Act
    const read = await settings.read();

    // Assert
    expect(read).toEqual({ focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, sessionsBeforeLongBreak: 4 });
    expect(read).toEqual(DEFAULT_POMODORO_SETTINGS);
  });

  it('given the settings read, when the copy is changed, then the defaults stay as they are', async () => {
    // Arrange
    const read = await defaultPomodoroSettings.read();

    // Act
    read.focusMinutes = 50;

    // Assert
    expect(DEFAULT_POMODORO_SETTINGS.focusMinutes).toBe(25);
  });
});
