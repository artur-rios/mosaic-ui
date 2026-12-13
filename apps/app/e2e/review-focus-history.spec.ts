import { expect, test, type Page } from '@playwright/test';

import { oneDevice, syncStatus } from './support/notes';

// UC-48, reviewing the focus history, through the web app. The device's clock is the test's, so each session's end comes
// when the test moves it on; it starts in the morning, so the journey stays within one local day whatever the hour it runs
// at. From the Pomodoro view, the User completes a focus session for each of two tasks due today
// and one on its own, then opens the focus history by keyboard: this week, its default, sums them per day, per project
// and per work item, with the total, in tables (steps 1 and 2); the week before has none, which it says (AF-01). One task
// goes to the Trash: it keeps its title, marked "in the Trash"; deleted for good, its time shows under "Deleted work item"
// (AF-02). Today, this month and a range of days sum the same sessions.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Today on the device's calendar, the one the history reads: YYYY-MM-DD. */
function todayOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  });
}

/**
 * Installs the test's clock on the device before it signs in: at 09:00 of the real local day when that is two hours ago
 * or more, at 09:00 of the day before otherwise. The sessions' 75 minutes, and the rest of the journey, then stay within
 * that day whatever the hour the journey runs at, so today, this week and a range of today hold them all; and the
 * device's clock stays behind the server's however far the sessions move it. Ahead of it, the device would find each
 * access token the server issues expired and renew it before every request, and a renewal still under way when the
 * clock moves on would be cut short by its timeout, the server having used its single-use token already: the next
 * renewal, with that token again, would end the device's session.
 */
async function installMorningClock(page: Page) {
  const time = await page.evaluate(() => {
    const now = new Date();
    const morning = new Date(now);
    morning.setHours(9, 0, 0, 0);
    if (morning.getTime() > now.getTime() - 2 * 60 * 60_000) {
      morning.setDate(morning.getDate() - 1);
    }
    return morning.getTime();
  });
  await page.clock.install({ time });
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

/** Creates the task `title` in the Inbox, due `due`, from its board. */
async function createDueTask(page: Page, title: string, due: string) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel('Due date', { exact: true }).fill(due);
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('article', { name: title, exact: true })).toBeVisible();
}

/** Goes to the Pomodoro view from the dashboard, as the User does. */
async function openPomodoro(page: Page) {
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Pomodoro', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pomodoro', level: 1 })).toBeVisible();
}

/** Opens the focus history from the Pomodoro view with the keyboard alone. */
async function openHistoryByKeyboard(page: Page) {
  await openPomodoro(page);
  await page.getByRole('link', { name: 'Focus history', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Focus history', level: 1 })).toBeVisible();
}

/** Starts a focus session with `start` in the Pomodoro view, and moves the clock past its end, until it is completed. */
async function completeSession(page: Page, start: string) {
  await page.getByRole('button', { name: start, exact: true }).click();
  await expect(page.getByRole('timer', { name: 'Time left' })).toHaveText(/^2[45]:\d\d$/u);
  await page.clock.fastForward('25:01');
  await expect(page.getByRole('status').filter({ hasText: /^The focus session ended at/u })).toBeVisible(LIVE);
}

/** The rows of the history's table captioned `name`, below its head. */
function rowsOf(page: Page, name: string) {
  return page.getByRole('table', { name, exact: true }).locator('tbody tr');
}

test('given focus sessions completed for two tasks and on their own, when the focus history opens by keyboard, then this week sums them per day, project and work item; the week before says it has none; a task in the Trash, then deleted for good, shows so (main flow, AF-01, AF-02)', async ({
  page,
}) => {
  // Arrange: two tasks due today, and three focus sessions completed: one for each, one on its own.
  await installMorningClock(page);
  await oneDevice(page);
  const today = await todayOf(page);
  await openInbox(page);
  await createDueTask(page, 'Write the report', today);
  await createDueTask(page, 'Call the bank', today);
  await openPomodoro(page);
  await completeSession(page, 'Focus on: Write the report');
  await completeSession(page, 'Focus on: Call the bank');
  await completeSession(page, 'Focus');
  await expect(syncStatus(page)).toContainText('Synced.', LIVE);

  // Act: the history opens from the Pomodoro view (step 1).
  await openHistoryByKeyboard(page);

  // Assert: this week, the sums per day, project and work item, and the total (step 2).
  await expect(page).toHaveURL(/\/pomodoro\/history$/u);
  await expect(page.getByRole('button', { name: 'This week', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('1 h 15 min of focus in 3 sessions', { exact: true })).toBeVisible(LIVE);
  await expect(rowsOf(page, 'By day')).toHaveText([/1 h 15 min\s*3$/u]);
  await expect(rowsOf(page, 'By project')).toHaveText([/^Inbox\s*50 min\s*2$/u, /^No project\s*25 min\s*1$/u]);
  await expect(rowsOf(page, 'By work item')).toHaveText([
    /^Call the bank\s*Inbox\s*25 min\s*1$/u,
    /^Write the report\s*Inbox\s*25 min\s*1$/u,
    /^No work item\s*No project\s*25 min\s*1$/u,
  ]);

  // Act: the week before (AF-01), by keyboard, then back to this week.
  await page.getByRole('button', { name: 'Previous week', exact: true }).focus();
  await page.keyboard.press('Enter');

  // Assert
  await expect(page.getByText('No completed focus sessions in this period.', { exact: true })).toBeVisible(LIVE);
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByRole('button', { name: 'This week', exact: true }).click();
  await expect(page.getByText('1 h 15 min of focus in 3 sessions', { exact: true })).toBeVisible(LIVE);

  // Act: today, this month and a range of today alone sum the same.
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page).toHaveURL(/period=day/u);
  await expect(page.getByText('1 h 15 min of focus in 3 sessions', { exact: true })).toBeVisible(LIVE);
  await page.getByRole('button', { name: 'This month', exact: true }).click();
  await expect(page).toHaveURL(/period=month/u);
  await expect(page.getByText('1 h 15 min of focus in 3 sessions', { exact: true })).toBeVisible(LIVE);
  const range = page.getByRole('form', { name: 'Range of days' });
  await range.getByLabel('From', { exact: true }).fill(today);
  await range.getByLabel('To', { exact: true }).fill(today);
  await range.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`period=range&from=${today}&to=${today}`, 'u'));
  await expect(page.getByText('1 h 15 min of focus in 3 sessions', { exact: true })).toBeVisible(LIVE);

  // Act: one task goes to the Trash (AF-02).
  await openInbox(page);
  await page
    .getByRole('article', { name: 'Call the bank', exact: true })
    .getByRole('button', { name: 'Call the bank', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Task Call the bank', exact: true });
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await openHistoryByKeyboard(page);

  // Assert: it keeps its title and project, marked in the Trash.
  await expect(rowsOf(page, 'By work item')).toHaveText(
    [
      /^Call the bank \(in the Trash\)\s*Inbox\s*25 min\s*1$/u,
      /^Write the report\s*Inbox\s*25 min\s*1$/u,
      /^No work item\s*No project\s*25 min\s*1$/u,
    ],
    LIVE,
  );

  // Act: deleted for good from the Trash.
  await expect(syncStatus(page)).toContainText('Synced.', LIVE);
  await page.getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
  await page
    .getByRole('list', { name: 'Trash', exact: true })
    .getByRole('listitem', { name: 'Call the bank', exact: true })
    .getByRole('button', { name: 'Delete Call the bank permanently', exact: true })
    .click(LIVE);
  const question = page.getByRole('alertdialog', { name: 'Delete the task “Call the bank” permanently?', exact: true });
  await question.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(syncStatus(page)).toContainText('Synced.', LIVE);
  await openHistoryByKeyboard(page);

  // Assert: its time shows under "Deleted work item", of no project.
  await expect(rowsOf(page, 'By work item')).toHaveText(
    [
      /^Write the report\s*Inbox\s*25 min\s*1$/u,
      /^Deleted work item\s*No project\s*25 min\s*1$/u,
      /^No work item\s*No project\s*25 min\s*1$/u,
    ],
    LIVE,
  );
  await expect(rowsOf(page, 'By project')).toHaveText([/^Inbox\s*25 min\s*1$/u, /^No project\s*50 min\s*2$/u], LIVE);
});
