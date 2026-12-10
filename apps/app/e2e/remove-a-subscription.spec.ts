import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { oneEventFeed, publishedFeed } from './support/fake-calendar';
import { syncStatus, twoDevices } from './support/notes';

// UC-44, removing a subscription, through the web app on two devices: both show the event of a calendar the first one
// subscribed to (UC-43). The first opens its Subscribed calendars and removes it; the question names it and says it is
// not kept in the Trash, and Cancel changes nothing (AF-01). Removing it, confirmed, takes its event off the first
// device's calendar at once, and nothing of it is in the Trash (the owner's decision of 2026-12-10); once sync brings
// the removal, the second device's calendar and its Subscribed calendars no longer show it (step 2).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** The day `ahead` days from today on the device's calendar: YYYY-MM-DD. */
function dayFromToday(page: Page, ahead: number): Promise<string> {
  return page.evaluate((days) => {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  }, ahead);
}

/** Opens the calendar from the dashboard's links, in its agenda: the days with entries from today through 30 more. */
async function openAgenda(page: Page) {
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await page.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Calendar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Agenda', exact: true }).click();
  await expect(page).toHaveURL(/\/calendar\?view=agenda$/u);
}

/** The subscribed events of the day `date` in the view shown. */
function subscribedOn(page: Page, date: string) {
  return page.locator(`.calendar-body [data-date="${date}"]`).getByRole('button', { name: /^Subscribed event, /u });
}

/** Opens the calendar's Subscribed calendars. */
async function openSubscriptions(page: Page) {
  await page.getByRole('button', { name: 'Subscribed calendars', exact: true }).click();
  return page.getByRole('dialog', { name: 'Subscribed calendars', exact: true });
}

test('given a calendar both devices show, when one removes it and confirms, then its events leave both calendars, nothing of it in the Trash; cancelling first changes nothing (main flow, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange: the first device subscribes to a feed with one event tomorrow; both devices show it.
  const { a, b } = await twoDevices(page, browser);
  await openAgenda(a);
  await openAgenda(b);
  const tomorrow = await dayFromToday(a, 1);
  const feed = await publishedFeed(
    oneEventFeed({
      uid: `${randomUUID()}@calendar.example`,
      title: 'Planning',
      date: tomorrow,
      start: '14:00',
      end: '15:00',
      place: 'Room 9',
      description: 'Bring the roadmap',
    }),
  );
  const subscribing = await openSubscriptions(a);
  const form = subscribing.getByRole('form', { name: 'Subscribe to a calendar', exact: true });
  await form.getByLabel('Name', { exact: true }).fill('Team');
  await form.getByLabel('Address (https://…)', { exact: true }).fill(feed.serverAddress);
  await form.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(subscribing.getByRole('status').filter({ hasText: 'Subscribed to “Team”.' })).toBeVisible(LIVE);
  await subscribing.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  const planning = 'Subscribed event, Team: Planning, Room 9, from 14:00 to 15:00';
  await expect(subscribedOn(a, tomorrow)).toHaveAccessibleName(planning, LIVE);
  await expect(subscribedOn(b, tomorrow)).toHaveAccessibleName(planning, LIVE);

  // Act: the first device asks to remove it, and cancels (AF-01).
  const dialog = await openSubscriptions(a);
  const list = dialog.getByRole('list', { name: 'Subscribed calendars' });
  await expect(list).toContainText('Team');
  await dialog.getByRole('button', { name: 'Remove “Team”', exact: true }).click();
  const question = a.getByRole('alertdialog', { name: 'Remove the subscribed calendar “Team”?', exact: true });
  await expect(question).toContainText('It is not kept in the Trash, and cannot be restored');
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Assert: nothing changed.
  await expect(question).toBeHidden();
  await expect(list).toContainText('Team');
  await expect(dialog.getByRole('button', { name: 'Remove “Team”', exact: true })).toBeFocused();

  // Act: it removes it, confirmed (step 1).
  await dialog.getByRole('button', { name: 'Remove “Team”', exact: true }).click();
  await question.getByRole('button', { name: 'Remove the calendar', exact: true }).click();

  // Assert: it is gone from the first device at once, its event off the calendar, and the Trash holds nothing of it.
  await expect(dialog.getByRole('status').filter({ hasText: 'Removed “Team” and its events.' })).toBeVisible(LIVE);
  await expect(dialog.getByText('No calendar is subscribed yet.', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(subscribedOn(a, tomorrow)).toHaveCount(0);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await a.getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(a.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
  await expect(a.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);

  // Assert: once sync brings the removal, the second device shows it no more (step 2).
  await expect(subscribedOn(b, tomorrow)).toHaveCount(0, LIVE);
  const other = await openSubscriptions(b);
  await expect(other.getByText('No calendar is subscribed yet.', { exact: true })).toBeVisible(LIVE);
});
