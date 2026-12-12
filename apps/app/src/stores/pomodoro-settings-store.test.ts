import {
  AgentDeviceRefusedError,
  PomodoroSettingsInvalidError,
  VaultLockedError,
  type PomodoroSettings,
  type PomodoroSettingsChange,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import {
  createPomodoroSettingsStore,
  settingValueOf,
  type PomodoroSettingsForm,
  type PomodoroSettingsService,
} from './pomodoro-settings-store';
import { FakeProjectsSync } from './testing/projects';

// UC-49 in the app: the Pomodoro settings read when shown, 25, 5, 15 and 4 until changed (step 1), and read again after
// each sync, so another device's change shows live; saved from the form (step 2), each value checked first: one that is
// no whole number from 1 to its most is refused, saying why, and nothing is saved (AF-01).

const DEFAULTS: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
};

const FORM: PomodoroSettingsForm = {
  focusMinutes: '50',
  shortBreakMinutes: '10',
  longBreakMinutes: '15',
  sessionsBeforeLongBreak: '4',
};

function fakeSessions(
  change: (changes: Partial<PomodoroSettings>) => Promise<PomodoroSettingsChange> = (changes) =>
    Promise.resolve({ settings: { ...DEFAULTS, ...changes }, changed: ['focusMinutes', 'shortBreakMinutes'] }),
) {
  const settings = vi.fn(() => Promise.resolve({ ...DEFAULTS }));
  const changeSettings = vi.fn(change);
  const service: PomodoroSettingsService = { settings, changeSettings };
  return { service, settings, changeSettings };
}

describe('Pomodoro settings store (UC-49)', () => {
  it('given a vault, when loaded, then the settings are read (step 1)', async () => {
    // Arrange
    const { service } = fakeSessions();
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: true, settings: DEFAULTS, loadProblem: null });
  });

  it('given values typed, when saved, then they are saved as whole numbers, what changed is said, and what offers a break is told (step 2)', async () => {
    // Arrange
    const { service, changeSettings } = fakeSessions();
    const onChanged = vi.fn();
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null, onChanged });

    // Act
    const saved = await store.getState().save({ ...FORM, focusMinutes: ' 50 ' });

    // Assert
    expect(saved).toBe(true);
    expect(changeSettings).toHaveBeenCalledWith({
      focusMinutes: 50,
      shortBreakMinutes: 10,
      longBreakMinutes: 15,
      sessionsBeforeLongBreak: 4,
    });
    expect(store.getState()).toMatchObject({
      settings: { ...DEFAULTS, focusMinutes: 50, shortBreakMinutes: 10 },
      saved: ['focusMinutes', 'shortBreakMinutes'],
      problems: {},
      saving: false,
    });
    expect(onChanged).toHaveBeenCalledOnce();
  });

  it('given the values saved already, when saved, then nothing changed is said and nothing is told', async () => {
    // Arrange
    const { service } = fakeSessions((changes) =>
      Promise.resolve({ settings: { ...DEFAULTS, ...changes }, changed: [] }),
    );
    const onChanged = vi.fn();
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null, onChanged });

    // Act
    await store
      .getState()
      .save({ focusMinutes: '25', shortBreakMinutes: '5', longBreakMinutes: '15', sessionsBeforeLongBreak: '4' });

    // Assert
    expect(store.getState().saved).toEqual([]);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it.each([
    ['focusMinutes', '0', 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['focusMinutes', '241', 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['focusMinutes', '', 'The focus length must be a whole number of minutes, from 1 to 240.'],
    ['shortBreakMinutes', '2.5', 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['shortBreakMinutes', '121', 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['longBreakMinutes', '0', 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['longBreakMinutes', 'ten', 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['sessionsBeforeLongBreak', '0', 'The sessions before a long break must be a whole number, from 1 to 12.'],
    ['sessionsBeforeLongBreak', '13', 'The sessions before a long break must be a whole number, from 1 to 12.'],
    ['sessionsBeforeLongBreak', '-1', 'The sessions before a long break must be a whole number, from 1 to 12.'],
  ] as const)(
    'given %s typed as %j, when saved, then it is refused saying why and nothing is saved (AF-01)',
    async (field, typed, message) => {
      // Arrange
      const { service, changeSettings } = fakeSessions();
      const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });

      // Act
      const saved = await store.getState().save({ ...FORM, [field]: typed });

      // Assert
      expect(saved).toBe(false);
      expect(store.getState().problems).toEqual({ [field]: message });
      expect(changeSettings).not.toHaveBeenCalled();
    },
  );

  it('given two values refused, when saved, then each says why', async () => {
    // Arrange
    const { service } = fakeSessions();
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });

    // Act
    await store.getState().save({ ...FORM, focusMinutes: '0', sessionsBeforeLongBreak: '99' });

    // Assert
    expect(Object.keys(store.getState().problems)).toEqual(['focusMinutes', 'sessionsBeforeLongBreak']);
  });

  it('given a refusal from the vault, when saved, then each value refused says why', async () => {
    // Arrange
    const { service } = fakeSessions(() =>
      Promise.reject(new PomodoroSettingsInvalidError([{ field: 'longBreakMinutes', message: 'Too long.' }])),
    );
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });

    // Act
    const saved = await store.getState().save(FORM);

    // Assert
    expect(saved).toBe(false);
    expect(store.getState()).toMatchObject({ problems: { longBreakMinutes: 'Too long.' }, saving: false });
  });

  it.each([
    [
      new VaultLockedError(),
      "The vault's keys are not on this device: unlock the vault to change the Pomodoro settings.",
    ],
    [
      new AgentDeviceRefusedError('An agent device cannot use Pomodoro. Use a full device.'),
      'An agent device cannot use Pomodoro. Use a full device.',
    ],
    [new Error('disk'), 'The Pomodoro settings cannot be saved right now. Try again.'],
  ])('given %s, when saved, then it says why', async (error, message) => {
    // Arrange
    const { service } = fakeSessions(() => Promise.reject(error));
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });

    // Act
    await store.getState().save(FORM);

    // Assert
    expect(store.getState()).toMatchObject({ saveProblem: message, saved: null, saving: false });
  });

  it.each([
    [new VaultLockedError(), 'locked'],
    [new Error('disk'), 'unavailable'],
  ] as const)('given %s, when loaded, then it says the settings cannot be read', async (error, problem) => {
    // Arrange
    const { service, settings } = fakeSessions();
    settings.mockRejectedValueOnce(error);
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ settings: null, loadProblem: problem });
  });

  it('given the settings shown, when a sync finishes, then they are read again, once per sync', async () => {
    // Arrange
    const { service, settings } = fakeSessions();
    const sync = new FakeProjectsSync();
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync });
    await store.getState().load();
    settings.mockResolvedValueOnce({ ...DEFAULTS, focusMinutes: 40 });
    const at = new Date();

    // Act
    sync.synced(at);
    sync.synced(at);
    await vi.waitFor(() => {
      expect(store.getState().settings?.focusMinutes).toBe(40);
    });

    // Assert
    expect(settings).toHaveBeenCalledTimes(2);
  });

  it('given nothing shown, when a sync finishes, then nothing is read', () => {
    // Arrange
    const { service, settings } = fakeSessions();
    const sync = new FakeProjectsSync();
    createPomodoroSettingsStore({ pomodoro: () => service, sync });

    // Act
    sync.synced(new Date());

    // Assert
    expect(settings).not.toHaveBeenCalled();
  });

  it('given a save said, when the User types again or the device signs out, then it is forgotten', async () => {
    // Arrange
    const { service } = fakeSessions();
    const store = createPomodoroSettingsStore({ pomodoro: () => service, sync: null });
    await store.getState().save(FORM);

    // Act
    store.getState().edit();
    const afterEdit = store.getState().saved;
    store.getState().forget();

    // Assert
    expect(afterEdit).toBeNull();
    expect(store.getState()).toMatchObject({ settings: null, saved: null, problems: {}, saveProblem: null });
  });

  it('given no vault, when loaded or saved, then there is nothing to read or save', async () => {
    // Arrange
    const store = createPomodoroSettingsStore({ pomodoro: null, sync: null });

    // Act
    await store.getState().load();
    const saved = await store.getState().save(FORM);

    // Assert
    expect(store.getState()).toMatchObject({ available: false, settings: null });
    expect(saved).toBe(false);
  });

  it.each([
    ['25', 25],
    [' 7 ', 7],
    ['', Number.NaN],
    ['2.5', Number.NaN],
    ['1e2', Number.NaN],
    ['-3', Number.NaN],
  ])('given %j typed, when read as a value, then it is %d', (typed, value) => {
    // Act
    const read = settingValueOf(typed);

    // Assert
    expect(read).toBe(value);
  });
});
