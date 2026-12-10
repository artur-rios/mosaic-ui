import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-45, starting a Pomodoro session, through the web app on two devices: the first presses ▶ on a task due today on its
// dashboard, and a 25-minute session for it counts down there (steps 1 and 2); the second's dashboard shows it, as sync
// brings it (step 3). The second presses Focus with that session on: the app asks first, Keep it changes nothing, and
// Stop it and start stops it and starts one on its own (AF-01), which both dashboards then show. The test's browser does
// not allow notifications: the countdown shows anyway, saying its end will not ring there (AF-03). The Pomodoro view
// shows the same session.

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

/** Creates the task `title` in the Inbox, due `due`, from its board. */
async function createDueTask(page: Page, title: string, due: string) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page
    .getByRole('list', { name: 'Projects', exact: true })
    .getByRole('link', { name: 'Inbox', exact: true })
    .click(LIVE);
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel('Due date', { exact: true }).fill(due);
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('article', { name: title, exact: true })).toBeVisible();
}

/** The dashboard's session on. */
function focusOf(page: Page) {
  return page.getByRole('region', { name: 'Focus session', exact: true });
}

test('given two devices, when one starts a session on a task due today, then the other shows it; Focus there asks before stopping it, and starts one on its own that both show (main flow, AF-01, AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange: a task due today.
  const { a, b } = await twoDevices(page, browser);
  await createDueTask(a, 'Pay rent', await todayOf(a));
  await openToday(a);
  await openToday(b);
  await expect(focusOf(a)).toContainText('No focus session is on.');

  // Act: ▶ on the task (steps 1 and 2).
  await a
    .getByRole('region', { name: 'Due today and overdue', exact: true })
    .getByRole('button', { name: 'Focus on: Pay rent', exact: true })
    .click();

  // Assert: a 25-minute session for it counts down on the first device, and on the second once synced (step 3).
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  await expect(focusOf(a)).toContainText('On “Pay rent”');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(focusOf(b)).toContainText('On “Pay rent”', LIVE);
  await expect(focusOf(b).getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);

  // Act: the second presses Focus with it on, and keeps it (AF-01).
  await b.getByRole('button', { name: 'Focus', exact: true }).click();
  const question = b.getByRole('alertdialog', { name: 'Stop the focus session on?', exact: true });
  await expect(question).toContainText('on “Pay rent”');
  await expect(question.getByRole('button', { name: 'Keep it', exact: true })).toBeFocused();
  await question.getByRole('button', { name: 'Keep it', exact: true }).click();

  // Assert: nothing changed.
  await expect(question).toBeHidden();
  await expect(focusOf(b)).toContainText('On “Pay rent”');

  // Act: it presses Focus again, and stops it to start one on its own.
  await b.getByRole('button', { name: 'Focus', exact: true }).click();
  await question.getByRole('button', { name: 'Stop it and start', exact: true }).click();

  // Assert: a session on its own counts down on both; the second says its end will not ring there (AF-03).
  await expect(question).toBeHidden();
  await expect(focusOf(b).getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  await expect(focusOf(b)).not.toContainText('Pay rent');
  await expect(focusOf(b)).toContainText(
    'Notifications are not allowed on this device: its end will not ring here. The countdown shows anyway.',
  );
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  await expect(focusOf(a)).not.toContainText('Pay rent', LIVE);
  await expect(focusOf(a).getByRole('timer', { name: 'Time left' })).toBeVisible();

  // Assert: the Pomodoro view, from the dashboard's links (FR-TD-08), shows the same session.
  await a.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Pomodoro', exact: true }).click();
  await expect(a.getByRole('heading', { name: 'Pomodoro', level: 1 })).toBeVisible();
  await expect(a.getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  await expect(
    a
      .getByRole('region', { name: 'Focus on a work item for today', exact: true })
      .getByRole('button', { name: 'Focus on: Pay rent', exact: true }),
  ).toBeVisible();
});
