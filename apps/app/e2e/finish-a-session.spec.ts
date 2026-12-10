import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-47, finishing a Pomodoro session, through the web app on two devices. The first device's clock is the test's, so
// its session's end comes when the test moves it on; the second's runs as it is. The first starts a session for a task
// estimated at two sessions; at its end the first device marks it completed and says the task's count, 1 of 2, with a
// short break offered (steps 1 to 4); the second, once synced, offers the same. The first starts the break, which the
// second shows; at the break's end, both offer the next focus session (AF-02). The second skips it, which only it stops
// offering. Both boards show the task's count beside its estimate (step 3).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Today on the device's calendar, the one the dashboard reads: YYYY-MM-DD. */
function todayOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  });
}

/** Goes to the dashboard from the header's title, as the User does. */
async function openToday(page: Page) {
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
}

/** Goes to the Inbox's board from the projects, as the User does. */
async function openInbox(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page
    .getByRole('list', { name: 'Projects', exact: true })
    .getByRole('link', { name: 'Inbox', exact: true })
    .click(LIVE);
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
}

/** The dashboard's session on, or what comes next. */
function focusOf(page: Page) {
  return page.getByRole('region', { name: 'Focus session', exact: true });
}

test('given a session for a task estimated at two, when its end comes, then it is completed with the count and a break offered on both devices; the break’s end offers the next focus session (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: a task due today, estimated at two sessions; the first device's clock is the test's.
  const { a, b } = await twoDevices(page, browser);
  await openInbox(a);
  await a.getByRole('button', { name: 'New task', exact: true }).click();
  const form = a.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill('Write the report');
  await form.getByLabel('Due date', { exact: true }).fill(await todayOf(a));
  await form.getByLabel('Estimate', { exact: true }).fill('2');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(a.getByRole('article', { name: 'Write the report' })).toContainText('0 of 2 sessions');
  await a.clock.install();
  await openToday(a);
  await openToday(b);
  await a
    .getByRole('region', { name: 'Due today and overdue', exact: true })
    .getByRole('button', { name: 'Focus on: Write the report', exact: true })
    .click();
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  await expect(focusOf(b)).toContainText('On “Write the report”', LIVE);

  // Act: the session's end comes on the first device (steps 1 and 2).
  await a.clock.fastForward('25:01');

  // Assert: completed there, with the task's count and a short break offered (steps 3 and 4); the second offers the same.
  await expect(focusOf(a).getByRole('status')).toHaveText(/^The focus session ended at \d{2}:\d{2}\.$/u, LIVE);
  await expect(focusOf(a)).toContainText('“Write the report”: 1 of 2 sessions.');
  await expect(focusOf(a)).toContainText('Time for a 5-minute short break.');
  await expect(focusOf(a).getByRole('timer')).toBeHidden();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(focusOf(b)).toContainText('“Write the report”: 1 of 2 sessions.', LIVE);
  await expect(focusOf(b).getByRole('button', { name: 'Start the break', exact: true })).toBeVisible();

  // Act: the first starts the break (step 4).
  await focusOf(a).getByRole('button', { name: 'Start the break', exact: true }).click();

  // Assert: a 5-minute break counts down there, and shows on the second once synced.
  await expect(focusOf(a)).toContainText('Short break');
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toHaveText(/^[45]:\d\d$/u);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(focusOf(b)).toContainText('Short break', LIVE);
  await expect(focusOf(b).getByRole('button', { name: 'Start the break', exact: true })).toBeHidden();

  // Act: the break's end comes on the first device (AF-02).
  await a.clock.fastForward('05:01');

  // Assert: both offer the next focus session.
  await expect(focusOf(a).getByRole('status')).toHaveText(/^The break ended at \d{2}:\d{2}\.$/u, LIVE);
  await expect(focusOf(a)).toContainText('Time for the next focus session.');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(focusOf(b)).toContainText('Time for the next focus session.', LIVE);

  // Act: the second skips it.
  await focusOf(b).getByRole('button', { name: 'Skip', exact: true }).click();

  // Assert: only the second stops offering it: an offer is each device's own.
  await expect(focusOf(b)).toContainText('No focus session is on.');
  await expect(focusOf(a).getByRole('button', { name: 'Start focusing', exact: true })).toBeVisible();

  // Assert: both boards count the completed focus session beside the estimate (step 3); the break counts toward nothing.
  await openInbox(a);
  await expect(a.getByRole('article', { name: 'Write the report' })).toContainText('1 of 2 sessions', LIVE);
  await openInbox(b);
  await expect(b.getByRole('article', { name: 'Write the report' })).toContainText('1 of 2 sessions', LIVE);
});
