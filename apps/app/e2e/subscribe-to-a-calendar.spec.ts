import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { oneEventFeed, publishedFeed } from './support/fake-calendar';
import { syncStatus, twoDevices } from './support/notes';

// UC-43, subscribing to a calendar, through the web app on two devices and mosaic-api's pass-through: the first opens
// its calendar's Subscribed calendars, where the form says the server sees the calendar on its way (FR-CA-12), and
// subscribes to a feed of the fake provider by its name and address (steps 1 to 4); its event shows on the first
// device's calendar. The second device, once sync brings the subscription, fetches the feed too and shows the event,
// read-only, in its calendar's color, named with it (FR-CA-09, FR-CA-10). The provider then moves the event: the second
// device's Refresh shows it moved (step 5).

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

test('given two devices, when one subscribes to a calendar on the web, then both show its events read-only, and a refresh after the calendar changed shows the change (main flow, FR-CA-12)', async ({
  page,
  browser,
}) => {
  // Arrange: both devices on their calendar's agenda; the provider's feed has one event tomorrow.
  const { a, b } = await twoDevices(page, browser);
  await openAgenda(a);
  await openAgenda(b);
  const tomorrow = await dayFromToday(a, 1);
  const uid = `${randomUUID()}@calendar.example`;
  const feed = await publishedFeed(
    oneEventFeed({
      uid,
      title: 'Planning',
      date: tomorrow,
      start: '14:00',
      end: '15:00',
      place: 'Room 9',
      description: 'Bring <b>the roadmap</b>',
    }),
  );

  // Act: the first device subscribes from the calendar's Subscribed calendars (steps 1 to 4).
  await a.getByRole('button', { name: 'Subscribed calendars', exact: true }).click();
  const dialog = a.getByRole('dialog', { name: 'Subscribed calendars', exact: true });
  const form = dialog.getByRole('form', { name: 'Subscribe to a calendar', exact: true });
  await expect(form.getByText(/^On the web, Mosaic fetches the calendar through your Mosaic server/u)).toBeVisible();
  await form.getByLabel('Name', { exact: true }).fill('Team');
  await form.getByLabel('Address (https://…)', { exact: true }).fill(feed.serverAddress);
  await expect(form.getByLabel('Color', { exact: true })).toHaveValue('blue');
  await form.getByLabel('Color', { exact: true }).selectOption({ label: 'Green' });
  await form.getByRole('button', { name: 'Subscribe', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'Subscribed to “Team”.' })).toBeVisible(LIVE);
  await expect(dialog.getByRole('list', { name: 'Subscribed calendars' })).toContainText('TeamGreenRefreshed');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Assert: the event is on the first device's calendar, named with its calendar, in its color.
  const planning = 'Subscribed event, Team: Planning, Room 9, from 14:00 to 15:00';
  await expect(subscribedOn(a, tomorrow)).toHaveAccessibleName(planning, LIVE);
  await expect(subscribedOn(a, tomorrow)).toHaveCSS('border-left-color', 'rgb(47, 133, 90)');

  // Assert: the second device shows it too, once sync brings the subscription and it fetched the feed; it opens
  // read-only, its description as plain text.
  await expect(subscribedOn(b, tomorrow)).toHaveAccessibleName(planning, LIVE);
  await subscribedOn(b, tomorrow).click();
  const opened = b.getByRole('dialog', { name: 'Planning', exact: true });
  await expect(opened.getByText('Bring <b>the roadmap</b>', { exact: true })).toBeVisible();
  await expect(opened.getByText(/read-only in Mosaic/u)).toBeVisible();
  await expect(opened.getByRole('button')).toHaveText(['Close']);
  await opened.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(opened).toBeHidden();

  // Act: the provider moves the event and renames it; the second device refreshes its calendars (step 5).
  await feed.publish(
    oneEventFeed({
      uid,
      title: 'Planning (moved)',
      date: tomorrow,
      start: '16:00',
      end: '17:00',
      place: 'Room 9',
      description: 'Bring the roadmap',
    }),
  );
  await b.getByRole('button', { name: 'Subscribed calendars', exact: true }).click();
  const refreshing = b.getByRole('dialog', { name: 'Subscribed calendars', exact: true });
  await refreshing.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(refreshing.getByRole('status').filter({ hasText: 'Refreshed the calendar.' })).toBeVisible(LIVE);
  await refreshing.getByRole('button', { name: 'Close', exact: true }).click();

  // Assert: the second device shows the event moved.
  await expect(subscribedOn(b, tomorrow)).toHaveAccessibleName(
    'Subscribed event, Team: Planning (moved), Room 9, from 16:00 to 17:00',
    LIVE,
  );
});
