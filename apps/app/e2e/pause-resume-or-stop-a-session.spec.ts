import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-46, pausing, resuming and stopping a Pomodoro session, through the web app on two devices: the first starts a
// session from its dashboard and pauses it there, which records the pause and keeps the time left (step 1); the second,
// on the Pomodoro view, shows it paused with the same time left as sync brings it (step 4), and resumes it, which the
// first shows counting down again (step 2). The second then stops it while offline: the first still shows it running
// until the second reconnects, then shows none on (step 3, AF-02).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** The session shown on the dashboard. */
function focusOf(page: Page) {
  return page.getByRole('region', { name: 'Focus session', exact: true });
}

test('given a session on two devices, when one pauses it and the other resumes it, then both follow; stopped offline, it stops on both once back online (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: the first on its dashboard, the second on the Pomodoro view.
  const { a, b, bContext } = await twoDevices(page, browser);
  await a.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await expect(a.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await b.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await b.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Pomodoro', exact: true }).click();
  await expect(b.getByRole('heading', { name: 'Pomodoro', level: 1 })).toBeVisible();
  await a.getByRole('button', { name: 'Focus', exact: true }).click();
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  await expect(b.getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u, LIVE);

  // Act: the first pauses it (step 1).
  await focusOf(a).getByRole('button', { name: 'Pause', exact: true }).click();

  // Assert: paused on both, with the same time left, which no longer counts down (step 4).
  await expect(focusOf(a)).toContainText('Paused,');
  await expect(focusOf(a).getByRole('button', { name: 'Resume', exact: true })).toBeFocused();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(b.getByText(/^Paused,/u)).toBeVisible(LIVE);
  const left = await focusOf(a).getByRole('timer', { name: 'Time left' }).textContent();
  await expect(b.getByRole('timer', { name: 'Time left' })).toHaveText(left ?? '');
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toHaveText(left ?? '');

  // Act: the second resumes it (step 2).
  await b.getByRole('button', { name: 'Resume', exact: true }).click();

  // Assert: it counts down again on both, to its new end.
  await expect(b.getByText(/left, until/u)).toBeVisible();
  await expect(b.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await expect(focusOf(a)).toContainText('left, until', LIVE);
  await expect(focusOf(a).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();

  // Act: the second, offline, stops it (step 3, AF-02).
  await bContext.setOffline(true);
  await b.getByRole('button', { name: 'Stop', exact: true }).click();

  // Assert: stopped there at once; the first still shows it running until the second is back online.
  await expect(b.getByText('No focus session is on.')).toBeVisible();
  await expect(syncStatus(b)).toContainText('Offline: 1 change waits to upload.', LIVE);
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toBeVisible();
  await bContext.setOffline(false);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  await expect(focusOf(a)).toContainText('No focus session is on.', LIVE);
  await expect(focusOf(a).getByRole('button', { name: 'Stop', exact: true })).toBeHidden();
  await bContext.close();
});
