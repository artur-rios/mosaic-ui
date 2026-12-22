import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-49, adjusting the Pomodoro settings, through the web app on two devices. The first starts a focus session, then
// opens the Pomodoro settings from the Pomodoro view by keyboard: 25, 5, 15 minutes and 4 sessions (step 1). Values out
// of range, or not whole numbers, are refused, each saying why under its field, and nothing is saved (AF-01); valid ones
// are saved (step 2). The session on keeps its end (AF-02). The second device shows the new settings once sync brings
// them, and the next session it starts lasts the new focus length (postcondition). No session runs to its end, and the
// end shown is compared with itself, so nothing here depends on the hour the journey runs at.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Goes to the Pomodoro view from the dashboard, as the User does. */
async function openPomodoro(page: Page) {
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await page.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Pomodoro', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pomodoro', level: 1 })).toBeVisible();
}

/** Opens the Pomodoro settings from the Pomodoro view with the keyboard alone. */
async function openSettingsByKeyboard(page: Page) {
  await openPomodoro(page);
  await page.getByRole('link', { name: 'Pomodoro settings', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Pomodoro settings', level: 1 })).toBeVisible();
}

/** The settings' form. */
function settingsForm(page: Page) {
  return page.getByRole('form', { name: 'Pomodoro settings' });
}

/** Types `value` in the field `label` of the settings' form, by keyboard, in place of what it holds. */
async function typeIn(page: Page, label: string, value: string) {
  const field = settingsForm(page).getByRole('textbox', { name: label, exact: true });
  await field.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  if (value !== '') {
    await page.keyboard.type(value);
  }
}

/** The end of the session on, as the Pomodoro view says it: "until HH:MM". */
async function endShown(page: Page): Promise<string> {
  const line = page.getByText(/left, until \d\d:\d\d$/u);
  await expect(line).toBeVisible();
  return /until \d\d:\d\d/u.exec((await line.textContent()) ?? '')?.[0] ?? '';
}

test('given a focus session running, when the Pomodoro settings change by keyboard, then values out of range are refused saying why, the session keeps its end, and the other device’s next session takes the new length (main flow, AF-01, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: a focus session running on the first device.
  const { a, b, bContext } = await twoDevices(page, browser);
  await openPomodoro(a);
  await a.getByRole('button', { name: 'Focus', exact: true }).click();
  await expect(a.getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  const end = await endShown(a);

  // Act: the settings open from the Pomodoro view (step 1).
  await openSettingsByKeyboard(a);

  // Assert: the defaults.
  const form = settingsForm(a);
  await expect(form.getByRole('textbox', { name: 'Focus length', exact: true })).toHaveValue('25', LIVE);
  await expect(form.getByRole('textbox', { name: 'Short break', exact: true })).toHaveValue('5');
  await expect(form.getByRole('textbox', { name: 'Long break', exact: true })).toHaveValue('15');
  await expect(form.getByRole('textbox', { name: 'Sessions before a long break', exact: true })).toHaveValue('4');

  // Act: a focus length of 0, a short break of 2.5 minutes and 13 sessions (AF-01).
  await typeIn(a, 'Focus length', '0');
  await typeIn(a, 'Short break', '2.5');
  await typeIn(a, 'Sessions before a long break', '13');
  await a.keyboard.press('Enter');

  // Assert: each says why under its field, the first takes the focus, and nothing is saved.
  const focusLength = form.getByRole('textbox', { name: 'Focus length', exact: true });
  await expect(focusLength).toBeFocused();
  await expect(focusLength).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByText('The focus length must be a whole number of minutes, from 1 to 240.')).toBeVisible();
  await expect(form.getByText('The short break must be a whole number of minutes, from 1 to 120.')).toBeVisible();
  await expect(form.getByText('The sessions before a long break must be a whole number, from 1 to 12.')).toBeVisible();
  await expect(a.getByRole('status').filter({ hasText: /^Saved/u })).toHaveCount(0);

  // Act: a focus length above its most, then valid values (step 2).
  await typeIn(a, 'Focus length', '241');
  await typeIn(a, 'Short break', '10');
  await typeIn(a, 'Sessions before a long break', '2');
  await a.keyboard.press('Enter');
  await expect(form.getByText('The focus length must be a whole number of minutes, from 1 to 240.')).toBeVisible();
  await expect(form.getByText('The short break must be a whole number of minutes, from 1 to 120.')).toHaveCount(0);
  await typeIn(a, 'Focus length', '50');
  await a.keyboard.press('Enter');

  // Assert: saved, and synced.
  await expect(a.getByRole('status').filter({ hasText: /^Saved/u })).toHaveText(
    'Saved the focus length, the short break and the sessions before a long break. Every device takes them for its next session; a session on keeps its end.',
  );
  await expect(focusLength).not.toHaveAttribute('aria-invalid', 'true');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Assert: the session on keeps its end (AF-02).
  await openPomodoro(a);
  await expect(a.getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  expect(await endShown(a)).toBe(end);

  // Act: the second device shows them once sync brings them.
  await openSettingsByKeyboard(b);

  // Assert
  const theirs = settingsForm(b);
  await expect(theirs.getByRole('textbox', { name: 'Focus length', exact: true })).toHaveValue('50', LIVE);
  await expect(theirs.getByRole('textbox', { name: 'Short break', exact: true })).toHaveValue('10');
  await expect(theirs.getByRole('textbox', { name: 'Long break', exact: true })).toHaveValue('15');
  await expect(theirs.getByRole('textbox', { name: 'Sessions before a long break', exact: true })).toHaveValue('2');

  // Act: the first stops its session; the second starts the next one (postcondition).
  await a.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(a.getByText('No focus session is on.')).toBeVisible();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await openPomodoro(b);
  await expect(b.getByText('No focus session is on.')).toBeVisible(LIVE);
  await b.getByRole('button', { name: 'Focus', exact: true }).click();

  // Assert: it runs for the new focus length.
  await expect(b.getByRole('timer', { name: 'Time left' })).toHaveText(/^(50:00|49:\d\d)$/u);
  await bContext.close();
});
