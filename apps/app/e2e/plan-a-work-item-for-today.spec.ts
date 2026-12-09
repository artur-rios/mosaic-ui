import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-39, a work item planned for today, through the web app on two devices: the first adds a task to today from its
// card, and another from its dashboard's suggestions, where a task started yesterday is offered (step 1); the second
// device's dashboard shows both as planned, after the due one, as sync brings them (step 2); it removes one from today
// (step 3), and the first device's dashboard follows. A task due today offers no action on its card (AF-01).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** A day `ahead` days from today on the device's calendar, the one the dashboard reads: YYYY-MM-DD. */
function dayOf(page: Page, ahead: number): Promise<string> {
  return page.evaluate((days) => {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  }, ahead);
}

/** Opens the Inbox's board from the projects, once it is listed. */
async function openInbox(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
  await page
    .getByRole('list', { name: 'Projects', exact: true })
    .getByRole('link', { name: 'Inbox', exact: true })
    .click(LIVE);
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
}

/** Creates the task `title` on the board open, with the dates given, and waits for its card. */
async function createTask(page: Page, title: string, dates: { start?: string; due?: string } = {}) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  if (dates.start !== undefined) {
    await form.getByLabel('Start date', { exact: true }).fill(dates.start);
  }
  if (dates.due !== undefined) {
    await form.getByLabel('Due date', { exact: true }).fill(dates.due);
  }
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('article', { name: title, exact: true })).toBeVisible();
}

/** Goes to the dashboard from the header's title, as the User does. */
async function openToday(page: Page) {
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
}

/** The titles the part `name` of the dashboard lists, as their links read. */
function titlesIn(page: Page, name: string) {
  return page.getByRole('region', { name, exact: true }).locator('.today-task-title');
}

test('given two devices, when one adds a task to today from its card and another from its suggestions, then the other’s dashboard shows both planned, and removing one there takes it off the first’s (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange: three tasks in the Inbox, one due today, one started yesterday, one without dates; the second device on its
  // dashboard.
  const { a, b } = await twoDevices(page, browser);
  await openToday(b);
  const today = await dayOf(a, 0);
  await openInbox(a);
  await createTask(a, 'Pay rent', { due: today });
  await createTask(a, 'Paint the hall', { start: await dayOf(a, -1) });
  await createTask(a, 'Sort the post');
  const rent = a.getByRole('article', { name: 'Pay rent', exact: true });
  await expect(rent.getByRole('button', { name: /today/u })).toHaveCount(0);

  // Act: the first device adds one from its card, the other from its dashboard's suggestions (step 1).
  const post = a.getByRole('article', { name: 'Sort the post', exact: true });
  await post.getByRole('button', { name: 'Add to today: Sort the post', exact: true }).click();
  await expect(post).toContainText('Planned for today');
  await openToday(a);
  const suggestions = a.getByRole('region', { name: 'Suggestions', exact: true });
  await expect(suggestions.getByRole('link', { name: /^Paint the hall, Inbox, started /u })).toBeVisible();
  await suggestions.getByRole('button', { name: 'Add to today: Paint the hall', exact: true }).click();
  await expect(titlesIn(a, 'Planned for today')).toHaveText(['Paint the hall', 'Sort the post']);
  await expect(a.getByRole('region', { name: 'Suggestions', exact: true })).toHaveCount(0);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Assert: the second device's dashboard lists both as planned, after the due one (step 2).
  await expect(titlesIn(b, 'Planned for today')).toHaveText(['Paint the hall', 'Sort the post'], LIVE);
  await expect(titlesIn(b, 'Due today and overdue')).toHaveText(['Pay rent']);

  // Act: the second device removes one from today (step 3).
  await b
    .getByRole('region', { name: 'Planned for today', exact: true })
    .getByRole('button', { name: 'Remove from today: Sort the post', exact: true })
    .click();
  await expect(titlesIn(b, 'Planned for today')).toHaveText(['Paint the hall']);

  // Assert: the first device's dashboard follows, as sync brings the removal.
  await expect(titlesIn(a, 'Planned for today')).toHaveText(['Paint the hall'], LIVE);
});
