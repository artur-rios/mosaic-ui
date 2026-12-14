import { expect, test, type Page } from '@playwright/test';

import { FIRST_OPEN_QUESTION } from './support/first-open';
import { WEB_ORIGIN } from './support/web-origin';

// UC-54, choosing where to keep the data, through the web app: a browser that never opened Mosaic asks first. Kept on
// this device only, after the warning that clearing the site's data deletes it (AF-01), the vault opens on the Today
// dashboard with its Inbox, no account and no passphrase, and every feature works on it: a task on the Inbox's board, an
// event on the calendar; the header says it does not sync, the settings say where it is kept (AF-04), and the question
// is never asked again. A server that does not answer, or not as Mosaic, keeps the question open (AF-03); one that does
// goes on to sign in. Every answer waits for what it leads to, and the event's day is counted from the browser's today.

test.use({ serviceWorkers: 'block' });

function question(page: Page) {
  return page.getByRole('form', { name: FIRST_OPEN_QUESTION });
}

/** The day `ahead` days from today on the device's calendar: YYYY-MM-DD. */
function dayFromToday(page: Page, ahead: number): Promise<string> {
  return page.evaluate((days) => {
    const now = new Date();
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    const two = (value: number) => String(value).padStart(2, '0');
    return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  }, ahead);
}

test('given a new browser, when the data is kept on this device, then the vault opens with its Inbox and works with no server or account (main flow, AF-01, AF-04)', async ({
  page,
}) => {
  // Arrange
  await page.goto('/');
  const asked = question(page);
  await expect(asked.getByRole('heading', { name: FIRST_OPEN_QUESTION, level: 1 })).toBeVisible();
  // The suite's build names a Dropbox app (UC-57): Dropbox is offered; sync-through-dropbox.spec.ts follows it.
  await expect(asked.getByRole('radio', { name: 'Dropbox' })).toBeEnabled();
  await expect(asked.getByRole('radio', { name: 'OneDrive' })).toBeDisabled();
  await expect(asked.getByRole('radio', { name: 'A folder on this computer' })).toHaveCount(0);

  // Act: kept in this browser, after its warning (AF-01).
  await asked.getByRole('radio', { name: 'On this device only' }).check();
  await expect(asked.getByRole('alert')).toHaveText(
    "Clearing this site's data in your browser deletes the vault, with everything in it. Nothing is kept anywhere else.",
  );
  await asked.getByRole('button', { name: 'Keep it in this browser', exact: true }).click();

  // Assert: the Today dashboard, no account, and the header says it does not sync.
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Sync' })).toHaveText('Kept on this device: it does not sync.');
  await expect(page.getByRole('link', { name: 'Sign in' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Account' })).toHaveCount(0);

  // Act: a task on the Inbox's board.
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page
    .getByRole('list', { name: 'Projects', exact: true })
    .getByRole('link', { name: 'Inbox', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  const board = page.getByRole('list', { name: 'Board', exact: true });
  for (const column of ['To do', 'Doing', 'Done']) {
    await expect(board.getByRole('listitem', { name: column, exact: true })).toBeVisible();
  }
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill('Water the plants');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();

  // Assert: its card in To do.
  await expect(board.getByRole('listitem', { name: 'To do', exact: true }).getByRole('article')).toHaveText([
    /^Water the plants/u,
  ]);

  // Act: an event on the calendar, two days ahead, inside the agenda's month whatever the hour.
  await page.getByRole('link', { name: 'Mosaic', exact: true }).click();
  await page.getByRole('navigation', { name: 'Go to' }).getByRole('link', { name: 'Calendar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Agenda', exact: true }).click();
  const day = await dayFromToday(page, 2);
  await page.getByRole('button', { name: 'New event', exact: true }).click();
  const event = page.getByRole('dialog', { name: 'New event', exact: true });
  await event.getByLabel('Title', { exact: true }).fill('Dentist');
  await event.getByLabel('Start', { exact: true }).fill(`${day}T09:00`);
  await event.getByLabel('End', { exact: true }).fill(`${day}T09:30`);
  await event.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(event).toBeHidden();

  // Assert: on the calendar.
  await expect(
    page.locator(`.calendar-body [data-date="${day}"]`).getByRole('button', { name: /^Event: Dentist/u }),
  ).toBeVisible();

  // Act: the settings, then the app opened again.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const kept = page.getByRole('region', { name: 'Where the data is kept' });

  // Assert: where it is kept, and changing it offered, which moves the vault (AF-04, UC-55).
  await expect(kept).toContainText('On this device only, in this browser: it does not sync.');
  await expect(kept.getByRole('button', { name: 'Change where the data is kept' })).toBeEnabled();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: FIRST_OPEN_QUESTION })).toHaveCount(0);
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page
    .getByRole('list', { name: 'Projects', exact: true })
    .getByRole('link', { name: 'Inbox', exact: true })
    .click();
  await expect(page.getByRole('article', { name: 'Water the plants', exact: true })).toBeVisible();
});

test('given a new browser, when its server does not answer, or not as Mosaic, then the question stays open and says so; answering, it goes on to sign in (AF-03)', async ({
  page,
}) => {
  // Arrange: the server's address, shown read-only on the web.
  await page.goto('/');
  const asked = question(page);
  await asked.getByRole('radio', { name: 'A Mosaic server' }).check();
  await expect(asked.getByLabel('Server address')).toHaveValue(WEB_ORIGIN);
  await expect(asked.getByLabel('Server address')).not.toBeEditable();
  await expect(
    asked.getByText('The web version works with the server it is served from.', { exact: false }),
  ).toBeVisible();
  await page.route('**/api/about', (route) => route.abort('connectionrefused'));

  // Act: no answer.
  await asked.getByRole('button', { name: 'Continue', exact: true }).click();

  // Assert
  await expect(asked.getByRole('alert')).toHaveText(
    `The server at ${WEB_ORIGIN} does not answer. Check the address and your connection, or choose another way to keep your data.`,
  );

  // Act: an answer that is not Mosaic's.
  await page.unroute('**/api/about');
  await page.route('**/api/about', (route) => route.fulfill({ json: { name: 'Something else' } }));
  await asked.getByRole('button', { name: 'Continue', exact: true }).click();

  // Assert
  await expect(asked.getByRole('alert')).toHaveText(
    `${WEB_ORIGIN} answers, but not as a Mosaic server. Check the address, or choose another way to keep your data.`,
  );

  // Act: the server answering.
  await page.unroute('**/api/about');
  await asked.getByRole('button', { name: 'Continue', exact: true }).click();

  // Assert: on to sign in, and the home says where the server is.
  await expect(page).toHaveURL(/\/sign-in$/u);
  await expect(page.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: FIRST_OPEN_QUESTION })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
});
