import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-36, completing a task, through the web app: on one device a task repeating every week on Monday and Wednesday is
// ticked from its card's Done box, which moves it to the last column and makes its next occurrence at the end of the
// first column, due the next of those days, the board saying so (steps 1 to 3); the other device shows both. There the
// done occurrence is reopened (AF-02), the next one staying, and ticked again, which makes no second one (AF-01), on
// either device. The server holds only ciphertext: the task's title is in none of what the devices upload.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

const TITLE = 'Water the plants';

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

/** Opens the board of the project `name` from the projects, once it is listed. */
async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await page.getByRole('list', { name: 'Projects', exact: true }).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates a normal project with the key suggested from its name, from the projects, and opens its board. */
async function createProject(page: Page, name: string, key: string) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

/** The cards of the task in the board's column `name`. */
function cardsIn(page: Page, name: string): Locator {
  return page.getByRole('listitem', { name, exact: true }).getByRole('article', { name: TITLE, exact: true });
}

/** The card in the column `name` due on `due`. */
function cardDue(page: Page, name: string, due: string): Locator {
  return cardsIn(page, name).filter({ hasText: `Due ${due}` });
}

/** The first Monday or Wednesday after `from` (YYYY-MM-DD), or from today, today included, when absent. */
function mondayOrWednesday(from?: string): string {
  const [year, month, day] = (from ?? '').split('-').map(Number);
  const now = from === undefined ? new Date() : new Date(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 1);
  for (let ahead = 0; ; ahead++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    if (date.getDay() === 1 || date.getDay() === 3) {
      const two = (value: number) => String(value).padStart(2, '0');
      return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    }
  }
}

test('given two devices with a weekly task, when one ticks it and the other reopens and ticks it again, then each shows one next occurrence (main flow, AF-01, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange: a task repeating every week on Monday and Wednesday, its first due date set from the rule (UC-35).
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = [uploadsOf(a), uploadsOf(b)];
  await createProject(a, 'Home', 'home');
  await a.getByRole('button', { name: 'New task', exact: true }).click();
  const form = a.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(TITLE);
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await cardsIn(a, 'To do').getByRole('button', { name: TITLE, exact: true }).click();
  const detail = a.getByRole('dialog', { name: `Task ${TITLE}`, exact: true });
  const repeat = detail.getByRole('region', { name: 'Repeat', exact: true });
  await repeat.getByRole('radio', { name: 'On a schedule', exact: true }).check();
  await repeat.getByRole('checkbox', { name: 'Monday', exact: true }).check();
  await repeat.getByRole('checkbox', { name: 'Wednesday', exact: true }).check();
  await repeat.getByRole('button', { name: 'Save repeat', exact: true }).click();
  const due = mondayOrWednesday();
  const next = mondayOrWednesday(due);
  await expect(detail.getByLabel('Due date', { exact: true })).toHaveValue(due);
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await openBoard(b, 'Home');
  await expect(cardDue(b, 'To do', due)).toBeVisible(LIVE);

  // Act: ticked from its card on the first device (steps 1 and 2).
  await cardsIn(a, 'To do')
    .getByRole('checkbox', { name: `Done: ${TITLE}`, exact: true })
    .click();

  // Assert: done in the last column, its next occurrence at the end of the first, said (step 3); and on the other.
  await expect(a.getByRole('status').filter({ hasText: 'Moved' })).toHaveText(
    `Moved “${TITLE}” to Done, 1 of 1. It is done. Next on ${next}.`,
  );
  for (const [on, wait] of [
    [a, {}],
    [b, LIVE],
  ] as const) {
    await expect(cardDue(on, 'Done', due)).toBeVisible(wait);
    await expect(cardDue(on, 'To do', next)).toBeVisible(wait);
    await expect(cardsIn(on, 'To do')).toHaveCount(1);
    await expect(cardsIn(on, 'Done')).toHaveCount(1);
  }
  await expect(cardDue(b, 'To do', next).getByRole('img')).toHaveAccessibleName(
    'Repeats every week on Monday and Wednesday',
  );

  // Act: reopened on the other device (AF-02).
  await cardDue(b, 'Done', due).getByRole('checkbox').click();

  // Assert: open again at the end of the first column; the next occurrence stays.
  await expect(cardDue(b, 'To do', due)).toBeVisible();
  await expect(cardsIn(b, 'To do')).toHaveCount(2);
  await expect(cardsIn(b, 'Done')).toHaveCount(0);

  // Act: ticked again (AF-01).
  await cardDue(b, 'To do', due).getByRole('checkbox').click();

  // Assert: no second next occurrence on either device.
  await expect(b.getByRole('status').filter({ hasText: 'Moved' })).toHaveText(
    `Moved “${TITLE}” to Done, 1 of 1. It is done. Next on ${next}.`,
  );
  for (const [on, wait] of [
    [b, {}],
    [a, LIVE],
  ] as const) {
    await expect(cardDue(on, 'Done', due)).toBeVisible(wait);
    await expect(cardsIn(on, 'To do')).toHaveCount(1);
    await expect(cardDue(on, 'To do', next)).toBeVisible();
    await expect(cardsIn(on, 'Done')).toHaveCount(1);
  }
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  expect(uploads.some((sent) => anyHolds(sent, TITLE))).toBe(false);
  await bContext.close();
});
