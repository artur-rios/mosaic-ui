import { expect, test, type Locator, type Page } from '@playwright/test';

import { dragOnto } from './support/drag';
import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-42, rescheduling a work item on the calendar, through the web app on two devices, in next month's view: the first
// device drags a task due at 18:00 onto another day, and the second shows it on that day, still at 18:00 (main flow,
// FR-CA-07). Then an occurrence of a task repeating every 3 days is dragged a day later and completed: its next
// occurrence lands on the original 3-day schedule, not 3 days after the day it was moved to (AF-02). The server holds
// only ciphertext: the titles are in none of what the devices upload.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

const RENT = 'Pay rent';
const PLANTS = 'Water the plants';

/** Today on the device's calendar: YYYY-MM-DD. */
function todayOf(page: Page): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(now.getFullYear())}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  });
}

/** The day `day` of the month after the one of `today`: YYYY-MM-DD. */
function nextMonthDay(today: string, day: number): string {
  const [year = 2026, month = 1] = today.split('-').map(Number);
  const next = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return `${String(next.year)}-${String(next.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The day `date` in words, as the calendar says it: "Sunday, January 17, 2027". */
function dayLabel(date: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'full', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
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

/** Makes the task `title` on the board open repeat every 3 days, from its Repeat setting (UC-35). */
async function repeatEveryThreeDays(page: Page, title: string) {
  await page
    .getByRole('article', { name: title, exact: true })
    .getByRole('button', { name: title, exact: true })
    .click();
  const detail = page.getByRole('dialog', { name: `Task ${title}`, exact: true });
  const repeat = detail.getByRole('region', { name: 'Repeat', exact: true });
  await repeat.getByRole('radio', { name: 'On a schedule', exact: true }).check();
  await repeat.getByLabel('Schedule', { exact: true }).selectOption('interval');
  await repeat.getByLabel('Every', { exact: true }).fill('3');
  await repeat.getByLabel('Unit', { exact: true }).selectOption('days');
  await repeat.getByRole('button', { name: 'Save repeat', exact: true }).click();
  await expect(repeat).toContainText('Repeats every 3 days.');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
}

/** Opens the calendar from the dashboard's links, on next month. */
async function openNextMonth(page: Page, month: string) {
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await page.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Calendar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Next month', exact: true }).click();
  await expect(page.getByRole('heading', { name: month, level: 2 })).toBeVisible();
}

/** The day `date` of the view shown. */
function dayOf(page: Page, date: string): Locator {
  return page.locator(`.calendar-body [data-date="${date}"]`);
}

/** The entry of the task `title` on the day `date`, its time and done state in its name. */
function entryOn(page: Page, date: string, title: string, when: string, state = 'open'): Locator {
  return dayOf(page, date).getByRole('link', { name: `Task: ${title}, Inbox, ${when}, ${state}`, exact: true });
}

test('given two devices on the calendar, when one drags a task to another day and an occurrence of a repeating one a day later, then the other shows each moved, its time kept, and the next occurrence keeps to the schedule (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: in the Inbox, a task due on the 10th of next month at 18:00, and one due that day repeating every 3 days.
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = [uploadsOf(a), uploadsOf(b)];
  const today = await todayOf(a);
  const tenth = nextMonthDay(today, 10);
  const eleventh = nextMonthDay(today, 11);
  const thirteenth = nextMonthDay(today, 13);
  const seventeenth = nextMonthDay(today, 17);
  const month = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${tenth}T12:00:00Z`),
  );
  await openInbox(a);
  await createTask(a, RENT, tenth, '18:00');
  await createTask(a, PLANTS, tenth);
  await repeatEveryThreeDays(a, PLANTS);
  await openNextMonth(b, month);
  await expect(entryOn(b, tenth, PLANTS, 'all day')).toBeVisible(LIVE);
  await expect(entryOn(b, tenth, RENT, 'at 18:00')).toBeVisible(LIVE);
  await openNextMonth(a, month);

  // Act: the first device drags the task due at 18:00 onto the 17th (step 1).
  await dragOnto(entryOn(a, tenth, RENT, 'at 18:00'), dayOf(a, seventeenth));

  // Assert: it is due the 17th, said, and the other device shows it there at 18:00 (step 2, FR-CA-07).
  await expect(a.getByRole('status').filter({ hasText: 'Moved' })).toHaveText(
    `Moved “${RENT}” to ${dayLabel(seventeenth)}.`,
  );
  await expect(entryOn(a, seventeenth, RENT, 'at 18:00')).toBeVisible();
  await expect(entryOn(b, seventeenth, RENT, 'at 18:00')).toBeVisible(LIVE);
  await expect(entryOn(b, tenth, RENT, 'at 18:00')).toHaveCount(0);

  // Act: the repeating task's occurrence dragged a day later, then completed on its board (AF-02).
  await dragOnto(entryOn(a, tenth, PLANTS, 'all day'), dayOf(a, eleventh));
  await expect(entryOn(a, eleventh, PLANTS, 'all day')).toBeVisible();
  await openInbox(a);
  await a
    .getByRole('article', { name: PLANTS, exact: true })
    .getByRole('checkbox', { name: `Done: ${PLANTS}`, exact: true })
    .click();

  // Assert: the next occurrence is on the 13th, the original schedule (the 10th plus 3 days), not the 14th; the other
  // device shows the moved occurrence done on the 11th and the next one open on the 13th.
  await expect(a.getByRole('status').filter({ hasText: 'Moved' })).toContainText(`Next on ${thirteenth}.`);
  await expect(entryOn(b, thirteenth, PLANTS, 'all day')).toBeVisible(LIVE);
  await expect(entryOn(b, eleventh, PLANTS, 'all day', 'done')).toBeVisible(LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  expect(uploads.some((sent) => anyHolds(sent, RENT) || anyHolds(sent, PLANTS))).toBe(false);
  await bContext.close();
});
