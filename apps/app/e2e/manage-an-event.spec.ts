import { expect, test, type Page } from '@playwright/test';

import { syncStatus, twoDevices } from './support/notes';

// UC-41, managing an event, through the web app on two devices: the first creates, from its calendar's New event, an
// event repeating weekly for three weeks with a place and a reminder (steps 1 and 2, FR-CA-02, FR-CA-04); the second's
// calendar shows its three occurrences, as sync brings them (FR-CA-05). The second changes the middle occurrence alone
// (AF-03, "this occurrence"): the first shows that occurrence changed and the others as they were. The first deletes the
// whole series (AF-02): it leaves both calendars.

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

/** The event entries of the day `date` in the view shown. */
function eventsOn(page: Page, date: string) {
  return page.locator(`.calendar-body [data-date="${date}"]`).getByRole('button', { name: /^Event: /u });
}

const STANDUP = 'Event: Standup, Room 2, from 09:00 to 09:30, repeats';
const MOVED = 'Event: Standup (late), Room 2, from 10:00 to 10:30, repeats';

test('given two devices, when one creates a weekly event and the other changes one occurrence, then each calendar shows that occurrence changed only, and the series deleted leaves both (main flow, AF-02, AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange: both devices on their calendar's agenda; the event starts tomorrow, so its reminder is not due meanwhile.
  const { a, b } = await twoDevices(page, browser);
  await openAgenda(a);
  await openAgenda(b);
  const days = await Promise.all([1, 8, 15].map((ahead) => dayFromToday(a, ahead)));
  const [first = '', second = '', third = ''] = days;

  // Act: the first device creates it from New event (steps 1 and 2).
  await a.getByRole('button', { name: 'New event', exact: true }).click();
  const form = a.getByRole('dialog', { name: 'New event', exact: true });
  await form.getByLabel('Title', { exact: true }).fill('Standup');
  await form.getByLabel('Start', { exact: true }).fill(`${first}T09:00`);
  await form.getByLabel('End', { exact: true }).fill(`${first}T09:30`);
  await form.getByLabel('Place', { exact: true }).fill('Room 2');
  await form.getByLabel('Add a reminder', { exact: true }).selectOption({ label: '10 minutes before' });
  await expect(form.getByText('10 minutes before', { exact: true })).toBeVisible();
  await expect(
    form.getByText('Reminders appear on Android, and on the desktop and web while Mosaic is open.', { exact: true }),
  ).toBeVisible();
  await form.getByLabel('Repeats', { exact: true }).selectOption({ label: 'Weekly' });
  await form.getByRole('radio', { name: 'After', exact: true }).check();
  await form.getByLabel('Times', { exact: true }).fill('3');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Assert: the first device shows its three occurrences, and the second too, as sync brings them (FR-CA-05).
  for (const page_ of [a, b]) {
    for (const day of days) {
      await expect(eventsOn(page_, day)).toHaveAccessibleName(STANDUP, LIVE);
    }
  }

  // Act: the second device changes the middle occurrence alone (AF-03).
  await eventsOn(b, second).click();
  const opened = b.getByRole('dialog', { name: 'Event Standup', exact: true });
  await expect(opened.getByText('Repeats every week', { exact: false })).toBeVisible();
  await opened.getByLabel('Title', { exact: true }).fill('Standup (late)');
  await opened.getByLabel('Start', { exact: true }).fill(`${second}T10:00`);
  await opened.getByLabel('End', { exact: true }).fill(`${second}T10:30`);
  await opened.getByRole('button', { name: 'Save', exact: true }).click();
  await b
    .getByRole('alertdialog', { name: 'Change this occurrence or the whole series?', exact: true })
    .getByRole('button', { name: 'This occurrence', exact: true })
    .click();
  await expect(opened).toBeHidden();
  await expect(eventsOn(b, second)).toHaveAccessibleName(MOVED);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);

  // Assert: the first device shows that occurrence changed, and the others as they were.
  await expect(eventsOn(a, second)).toHaveAccessibleName(MOVED, LIVE);
  await expect(eventsOn(a, first)).toHaveAccessibleName(STANDUP);
  await expect(eventsOn(a, third)).toHaveAccessibleName(STANDUP);

  // Act: the first device deletes the whole series from its first occurrence (AF-02).
  await eventsOn(a, first).click();
  const deleting = a.getByRole('dialog', { name: 'Event Standup', exact: true });
  await deleting.getByRole('button', { name: 'Delete', exact: true }).click();
  await a
    .getByRole('alertdialog', { name: 'Delete this occurrence or the whole series?', exact: true })
    .getByRole('button', { name: 'The whole series', exact: true })
    .click();
  await expect(deleting).toBeHidden();

  // Assert: it leaves both calendars.
  for (const page_ of [a, b]) {
    for (const day of days) {
      await expect(eventsOn(page_, day)).toHaveCount(0, LIVE);
    }
  }
});
