import { VaultLockedError, type PomodoroSettings, type PomodoroSettingsChange } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { createPomodoroSettingsStore, type PomodoroSettingsService } from '../stores/pomodoro-settings-store';
import { describeSaved, PomodoroSettingsScreen } from './PomodoroSettingsScreen';

// UC-49 in the app: the Pomodoro settings, from the Pomodoro view, a form of four labelled fields showing the vault's
// settings, 25, 5, 15 and 4 until changed (step 1), each with its range. Save checks and saves them (step 2); a value
// that is no whole number from 1 to its most says why under its field, which takes the focus, and nothing is saved
// (AF-01). Everything is reached by keyboard.

const DEFAULTS: PomodoroSettings = {
  focusMinutes: 25,
  shortBreakMinutes: 5,
  longBreakMinutes: 15,
  sessionsBeforeLongBreak: 4,
};

function show({
  read = () => Promise.resolve({ ...DEFAULTS }),
  change,
  available = true,
}: {
  read?: () => Promise<PomodoroSettings>;
  change?: (changes: Partial<PomodoroSettings>) => Promise<PomodoroSettingsChange>;
  available?: boolean;
} = {}) {
  let held = { ...DEFAULTS };
  const settings = vi.fn(read);
  const changeSettings = vi.fn(
    change ??
      ((changes: Partial<PomodoroSettings>) => {
        const before = held;
        held = { ...held, ...changes };
        const changed = (Object.keys(changes) as (keyof PomodoroSettings)[]).filter(
          (field) => before[field] !== held[field],
        );
        return Promise.resolve({ settings: held, changed });
      }),
  );
  const service: PomodoroSettingsService = { settings, changeSettings };
  const store = createPomodoroSettingsStore({ pomodoro: available ? () => service : null, sync: null });
  render(
    <MemoryRouter>
      <PomodoroSettingsScreen store={store} />
    </MemoryRouter>,
  );
  return { store, settings, changeSettings };
}

const field = (label: string) => screen.getByRole('textbox', { name: label });

/** What assistive technology reads with `element`: the texts its `aria-describedby` names, in order. */
function descriptionOf(element: HTMLElement): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

describe('PomodoroSettingsScreen (UC-49 step 1)', () => {
  it('given settings never changed, when shown, then each field shows its default and its range', async () => {
    // Act
    show();

    // Assert
    expect(await screen.findByRole('form', { name: 'Pomodoro settings' })).toBeTruthy();
    expect((field('Focus length') as HTMLInputElement).value).toBe('25');
    expect((field('Short break') as HTMLInputElement).value).toBe('5');
    expect((field('Long break') as HTMLInputElement).value).toBe('15');
    expect((field('Sessions before a long break') as HTMLInputElement).value).toBe('4');
    expect(field('Focus length').getAttribute('inputmode')).toBe('numeric');
    expect(descriptionOf(field('Focus length'))).toBe('Minutes, from 1 to 240.');
    expect(descriptionOf(field('Short break'))).toBe('Minutes, from 1 to 120.');
    expect(descriptionOf(field('Sessions before a long break'))).toBe('Focus sessions, from 1 to 12.');
    expect(screen.getByRole('link', { name: 'Back to Pomodoro' }).getAttribute('href')).toBe('/pomodoro');
  });

  it('given no vault, when shown, then it says the settings need the vault', () => {
    // Act
    show({ available: false });

    // Assert
    expect(screen.getByText('The Pomodoro settings need the vault: sign in and unlock it first.')).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('given a locked vault, when shown, then it says why the settings cannot be read', async () => {
    // Act
    show({ read: () => Promise.reject(new VaultLockedError()) });

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(
      "The vault's keys are not on this device: unlock the vault to see the Pomodoro settings.",
    );
  });
});

describe('PomodoroSettingsScreen saving (UC-49 step 2)', () => {
  it('given new values typed by keyboard, when saved, then they are saved and it says so', async () => {
    // Arrange
    const user = userEvent.setup();
    const { changeSettings } = show();
    await user.click(await screen.findByRole('textbox', { name: 'Focus length' }));
    await user.clear(field('Focus length'));
    await user.keyboard('50');
    await user.tab();
    await user.keyboard('{Control>}a{/Control}10');

    // Act
    await user.keyboard('{Enter}');

    // Assert
    expect(changeSettings).toHaveBeenCalledWith({
      focusMinutes: 50,
      shortBreakMinutes: 10,
      longBreakMinutes: 15,
      sessionsBeforeLongBreak: 4,
    });
    expect((await screen.findByRole('status')).textContent).toBe(
      'Saved the focus length and the short break. Every device takes them for its next session; a session on keeps its end.',
    );
    expect((field('Focus length') as HTMLInputElement).value).toBe('50');
  });

  it('given the values unchanged, when saved, then it says there was nothing to save', async () => {
    // Arrange
    const user = userEvent.setup();
    show();

    // Act
    await user.click(await screen.findByRole('button', { name: 'Save' }));

    // Assert
    expect((await screen.findByRole('status')).textContent).toBe('Nothing to save: the settings already say so.');
  });

  it('given a save said, when the User types again, then it is no longer said', async () => {
    // Arrange
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    await screen.findByRole('status');

    // Act
    await user.type(field('Long break'), '0');

    // Assert
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('given the vault cannot save, when saved, then it says why', async () => {
    // Arrange
    const user = userEvent.setup();
    show({ change: () => Promise.reject(new VaultLockedError()) });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Save' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(
      "The vault's keys are not on this device: unlock the vault to change the Pomodoro settings.",
    );
  });
});

describe('PomodoroSettingsScreen refusing a value (UC-49 AF-01)', () => {
  it('given a focus length of 0 and 13 sessions, when saved, then each says why under its field, the first takes the focus, and nothing is saved', async () => {
    // Arrange
    const user = userEvent.setup();
    const { changeSettings } = show();
    await user.clear(await screen.findByRole('textbox', { name: 'Focus length' }));
    await user.type(field('Focus length'), '0');
    await user.clear(field('Sessions before a long break'));
    await user.type(field('Sessions before a long break'), '13');

    // Act
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Assert
    expect(changeSettings).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field('Focus length'));
    expect(field('Focus length').getAttribute('aria-invalid')).toBe('true');
    expect(descriptionOf(field('Focus length'))).toBe(
      'The focus length must be a whole number of minutes, from 1 to 240. Minutes, from 1 to 240.',
    );
    expect(descriptionOf(field('Sessions before a long break'))).toBe(
      'The sessions before a long break must be a whole number, from 1 to 12. Focus sessions, from 1 to 12.',
    );
    expect(field('Short break').getAttribute('aria-invalid')).toBeNull();
  });

  it.each([
    ['Short break', '2.5', 'The short break must be a whole number of minutes, from 1 to 120.'],
    ['Long break', '121', 'The long break must be a whole number of minutes, from 1 to 120.'],
    ['Long break', '', 'The long break must be a whole number of minutes, from 1 to 120.'],
  ])('given %s typed as %j, when saved, then it says why and takes the focus', async (label, typed, message) => {
    // Arrange
    const user = userEvent.setup();
    const { changeSettings } = show();
    await user.clear(await screen.findByRole('textbox', { name: label }));
    if (typed !== '') {
      await user.type(field(label), typed);
    }

    // Act
    await user.click(screen.getByRole('button', { name: 'Save' }));

    // Assert
    expect(changeSettings).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field(label));
    expect(screen.getByText(message)).toBeTruthy();
  });
});

describe('describeSaved', () => {
  it('given every value changed, when said, then it names them all', () => {
    // Act
    const said = describeSaved(['focusMinutes', 'shortBreakMinutes', 'longBreakMinutes', 'sessionsBeforeLongBreak']);

    // Assert
    expect(said).toBe(
      'Saved the focus length, the short break, the long break and the sessions before a long break. Every device takes them for its next session; a session on keeps its end.',
    );
  });

  it('given one value changed, when said, then it names it', () => {
    // Act
    const said = describeSaved(['sessionsBeforeLongBreak']);

    // Assert
    expect(said).toMatch(/^Saved the sessions before a long break\. /u);
  });
});

describe('the look of the Pomodoro settings', () => {
  it('given the settings, when shown, then they are a column of steps, and without the vault a state line', async () => {
    // Act
    show();
    const form = await screen.findByRole('form', { name: 'Pomodoro settings' });
    show({ available: false });

    // Assert
    expect([...(form.closest('section')?.classList ?? [])]).toContain('screen-steps');
    expect([
      ...screen.getByText('The Pomodoro settings need the vault: sign in and unlock it first.').classList,
    ]).toContain('state-note');
  });
});
