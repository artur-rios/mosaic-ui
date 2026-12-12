import { describe, expect, it } from 'vitest';

import { writeFieldRecord } from '../sync/field-merge';
import {
  DEFAULT_POMODORO_SETTINGS,
  defaultPomodoroSettings,
  POMODORO_SETTING_RANGES,
  pomodoroSettingProblem,
  readPomodoroSettings,
} from './pomodoro-settings';

// FR-PO-09: the vault's Pomodoro settings default to 25, 5 and 15 minutes and 4 sessions (UC-49 step 1). Each value is a
// whole number from 1 (AF-01) to its most, the owner's decision of 2026-12-12: focus 240 minutes, each break 120, 12
// sessions before a long break. The vault keeps them in one record, merged field by field.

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

describe("the Pomodoro settings' ranges (UC-49 AF-01, the owner's decision of 2026-12-12)", () => {
  it('given the ranges, when read, then each starts at 1 and ends at its most', () => {
    // Assert
    expect(POMODORO_SETTING_RANGES).toEqual({
      focusMinutes: { min: 1, max: 240 },
      shortBreakMinutes: { min: 1, max: 120 },
      longBreakMinutes: { min: 1, max: 120 },
      sessionsBeforeLongBreak: { min: 1, max: 12 },
    });
  });

  it.each([
    ['focusMinutes', 1],
    ['focusMinutes', 240],
    ['shortBreakMinutes', 120],
    ['longBreakMinutes', 1],
    ['sessionsBeforeLongBreak', 12],
  ] as const)('given %s of %d, when checked, then there is no problem', (field, value) => {
    // Act
    const problem = pomodoroSettingProblem(field, value);

    // Assert
    expect(problem).toBeNull();
  });

  it.each([
    ['focusMinutes', 0, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['focusMinutes', Number.POSITIVE_INFINITY, 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['shortBreakMinutes', 1.5, 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['longBreakMinutes', 500, 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['sessionsBeforeLongBreak', -1, 'The sessions before a long break must be a whole number, from 1 to 12.'],
  ] as const)(
    'given %s of %d, when checked, then the problem names the field and its range',
    (field, value, message) => {
      // Act
      const problem = pomodoroSettingProblem(field, value);

      // Assert
      expect(problem).toBe(message);
    },
  );
});

describe("the Pomodoro settings' records (UC-49, FR-SY-06)", () => {
  const record = (fields: Record<string, { v: unknown; t: number }>, format = 1) =>
    writeFieldRecord({ format, fields });

  it('given no record, when read, then the settings are the defaults', () => {
    // Act
    const read = readPomodoroSettings([]);

    // Assert
    expect(read).toEqual(DEFAULT_POMODORO_SETTINGS);
  });

  it('given two records, when read, then each field takes its latest change among them', () => {
    // Arrange
    const one = record({ focusMinutes: { v: 50, t: 2 }, shortBreakMinutes: { v: 10, t: 1 } });
    const other = record({ focusMinutes: { v: 30, t: 1 }, shortBreakMinutes: { v: 8, t: 3 } });

    // Act
    const read = readPomodoroSettings([one, other]);
    const reversed = readPomodoroSettings([other, one]);

    // Assert
    expect(read).toEqual({ ...DEFAULT_POMODORO_SETTINGS, focusMinutes: 50, shortBreakMinutes: 8 });
    expect(reversed).toEqual(read);
  });

  it('given a record of a format this version does not read, or no record at all, when read, then it is left out', () => {
    // Arrange
    const newer = record({ focusMinutes: { v: 50, t: 2 } }, 2);
    const broken = new TextEncoder().encode('not a record');

    // Act
    const read = readPomodoroSettings([newer, broken]);

    // Assert
    expect(read).toEqual(DEFAULT_POMODORO_SETTINGS);
  });

  it('given a value above its range, saved by another version, when read, then it is taken: the range bounds what is typed', () => {
    // Arrange
    const larger = record({ focusMinutes: { v: 300, t: 2 } });

    // Act
    const read = readPomodoroSettings([larger]);

    // Assert
    expect(read.focusMinutes).toBe(300);
  });
});
