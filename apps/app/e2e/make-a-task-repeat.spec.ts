import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-35, making a task repeat, through the web app: on one device a task without a due date is set to repeat every week
// on Monday and Wednesday from its Repeat setting, which sets its first due date (steps 1 to 3), and the other device
// shows the rule on the card and in the task, with the due date; stopped there, the first device shows it stopped, its
// due date kept (AF-02). The server holds only ciphertext: the task's title is in none of what the devices upload.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

const TITLE = 'Water the plants';
const RULE = 'Repeats every week on Monday and Wednesday';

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

function card(page: Page): Locator {
  return page.getByRole('article', { name: TITLE, exact: true });
}

/** The sign on the task's card that it repeats, named by its rule. */
function repeatSign(page: Page): Locator {
  return card(page).getByRole('img');
}

/** Opens the task from its card: its detail, and the Repeat setting in it. */
async function openTask(page: Page): Promise<{ detail: Locator; repeat: Locator }> {
  await card(page).getByRole('button', { name: TITLE, exact: true }).click();
  const detail = page.getByRole('dialog', { name: `Task ${TITLE}`, exact: true });
  await expect(detail).toBeVisible();
  return { detail, repeat: detail.getByRole('region', { name: 'Repeat', exact: true }) };
}

/** The first Monday or Wednesday from today, today included, by this computer's calendar: YYYY-MM-DD. */
function firstMondayOrWednesday(): string {
  const now = new Date();
  for (let ahead = 0; ; ahead++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    if (day.getDay() === 1 || day.getDay() === 3) {
      const two = (value: number) => String(value).padStart(2, '0');
      return `${String(day.getFullYear())}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
    }
  }
}

test('given two devices with a board open, when one makes a task repeat weekly and the other stops it, then each shows the rule and the due date, then no rule (main flow, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = [uploadsOf(a), uploadsOf(b)];
  await createProject(a, 'Home', 'home');
  await a.getByRole('button', { name: 'New task', exact: true }).click();
  const form = a.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(TITLE);
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(card(a)).toBeVisible();
  await openBoard(b, 'Home');
  await expect(card(b)).toBeVisible(LIVE);
  const due = firstMondayOrWednesday();

  // Act: every week on Monday and Wednesday, from the task's Repeat setting (steps 1 and 2).
  const one = await openTask(a);
  await expect(one.repeat).toContainText('Does not repeat.');
  await one.repeat.getByRole('radio', { name: 'On a schedule', exact: true }).check();
  await one.repeat.getByRole('checkbox', { name: 'Monday', exact: true }).check();
  await one.repeat.getByRole('checkbox', { name: 'Wednesday', exact: true }).check();
  await one.repeat.getByRole('button', { name: 'Save repeat', exact: true }).click();

  // Assert: saved with its first due date (step 3), and the other device shows the rule and the date.
  await expect(one.repeat).toContainText(`${RULE}.`);
  await expect(one.detail.getByLabel('Due date', { exact: true })).toHaveValue(due);
  await expect(repeatSign(a)).toHaveAccessibleName(RULE);
  await one.detail.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(repeatSign(b)).toHaveAccessibleName(RULE, LIVE);
  await expect(card(b)).toContainText(`Due ${due}`);
  const other = await openTask(b);
  await expect(other.repeat).toContainText(`${RULE}.`);
  await expect(other.repeat.getByRole('checkbox', { name: 'Wednesday', exact: true })).toBeChecked();
  await expect(other.detail.getByLabel('Due date', { exact: true })).toHaveValue(due);

  // Act: stopped on the other device (AF-02).
  await other.repeat.getByRole('button', { name: 'Stop repeating', exact: true }).click();

  // Assert: no rule on either device; the task and its due date stay.
  await expect(other.repeat).toContainText('Does not repeat.');
  await expect(repeatSign(b)).toHaveCount(0);
  await expect(repeatSign(a)).toHaveCount(0, LIVE);
  await expect(card(a)).toContainText(`Due ${due}`);
  const again = await openTask(a);
  await expect(again.repeat).toContainText('Does not repeat.');
  await expect(again.repeat.getByRole('radio', { name: 'Never', exact: true })).toBeChecked();
  await expect(again.detail.getByLabel('Due date', { exact: true })).toHaveValue(due);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  expect(uploads.some((sent) => anyHolds(sent, TITLE))).toBe(false);
  await bContext.close();
});
