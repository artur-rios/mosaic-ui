import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-40, browsing the calendar, through the web app on two devices: the second opens the calendar from its dashboard's
// links, on today's month; the first gives two tasks of the Inbox today's date, one at a time and one it then ticks
// done. The second device's calendar shows both on today, as sync brings them (step 2, FR-CA-06): in the month, in the
// week (the one at its time, the other in the all-day row) and in the agenda, the done one marked; the view is kept in
// the address through a reload. Following one opens its dialog on its board (AF-02).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Today on the device's calendar, the one the calendar marks: YYYY-MM-DD. */
function todayOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  });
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

/** Creates the task `title` on the board open, due `due`, at `time` when given, and waits for its card. */
async function createTask(page: Page, title: string, due: string, time?: string) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel('Due date', { exact: true }).fill(due);
  if (time !== undefined) {
    await form.getByLabel('Due time', { exact: true }).fill(time);
  }
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(page.getByRole('article', { name: title, exact: true })).toBeVisible();
}

/** The day `date` of the view shown. */
function dayOf(page: Page, date: string) {
  return page.locator(`.calendar-body [data-date="${date}"]`);
}

const RENT = 'Task: Pay rent, Inbox, at 18:00, open';
const TAP = 'Task: Fix the tap, Inbox, all day, done';

test('given two devices, when one gives tasks today’s date, then the other’s calendar shows them in the month, the week and the agenda, and following one opens its dialog (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: the second device on its calendar, opened from its dashboard's links.
  const { a, b } = await twoDevices(page, browser);
  await b.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await b.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Calendar', exact: true }).click();
  await expect(b.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  await expect(b).toHaveURL(/\/calendar$/u);
  const today = await todayOf(b);
  await expect(b.locator('.calendar-month [aria-current="date"]')).toHaveAttribute('data-date', today);

  // Act: the first device dates two tasks today, one at a time, and ticks the other done.
  await openInbox(a);
  await createTask(a, 'Pay rent', today, '18:00');
  await createTask(a, 'Fix the tap', today);
  await a
    .getByRole('article', { name: 'Fix the tap', exact: true })
    .getByRole('checkbox', { name: 'Done: Fix the tap', exact: true })
    .click();
  await expect(a.getByRole('status').filter({ hasText: 'Moved' })).toContainText('It is done.');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Assert: the month shows both on today, as sync brings them (step 2, FR-CA-06).
  const month = dayOf(b, today);
  await expect(month.getByRole('link', { name: TAP, exact: true })).toBeVisible(LIVE);
  await expect(month.getByRole('link', { name: RENT, exact: true })).toBeVisible(LIVE);

  // Act: the week (FR-CA-01).
  await b.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Week', exact: true }).click();

  // Assert: the one at its time in the hours, the other in the all-day row; the view in the address, through a reload.
  await expect(b).toHaveURL(/\/calendar\?view=week$/u);
  const week = dayOf(b, today);
  await expect(
    week.getByRole('list', { name: 'By time' }).getByRole('link', { name: RENT, exact: true }),
  ).toContainText('18:00');
  await expect(week.getByRole('list', { name: 'All day' }).getByRole('link', { name: TAP, exact: true })).toBeVisible();
  await b.reload();
  await expect(b.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-pressed', 'true', LIVE);
  await expect(dayOf(b, today).getByRole('link', { name: RENT, exact: true })).toBeVisible(LIVE);

  // Act: the agenda.
  await b.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Agenda', exact: true }).click();

  // Assert: today heads its entries, the all-day one first, the done one ticked.
  const agenda = dayOf(b, today);
  await expect(agenda.getByRole('heading', { level: 3 })).toContainText('Today');
  await expect(agenda.getByRole('link')).toHaveText(['All day✓Fix the tapInbox', '18:00Pay rentInbox']);

  // Act: following one (AF-02).
  await agenda.getByRole('link', { name: RENT, exact: true }).click();

  // Assert: its board opens with its dialog.
  await expect(b).toHaveURL(/\/projects\/inbox\?task=/u);
  await expect(b.getByRole('dialog', { name: 'Task Pay rent', exact: true })).toBeVisible(LIVE);
});
