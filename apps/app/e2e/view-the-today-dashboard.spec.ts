import { expect, test, type Page } from '@playwright/test';

import { createNote, openNote, syncStatus, twoDevices, write } from './support/notes';

// UC-38, the Today dashboard, through the web app: the second device opens on it, then the first creates a task due
// today in the Inbox, an overdue one and one due tomorrow in a project, and writes two notes, editing the first again;
// the second device's dashboard shows the two due tasks as each sync brings them, the overdue first and marked so in
// words, and the edited note first among the recent ones; the task due tomorrow is not there. Followed, a task opens on
// its board with its detail open. The dashboard keeps the device's version, server and data status.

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

/** Creates the task `title` on the board open, due on `dueDate` (and at `dueTime`), and waits for its card. */
async function createTask(page: Page, title: string, dueDate: string, dueTime?: string) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel('Due date', { exact: true }).fill(dueDate);
  if (dueTime !== undefined) {
    await form.getByLabel('Due time', { exact: true }).fill(dueTime);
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

test('given two devices, when one adds due tasks and edits a note, then the other’s dashboard shows them as they sync, the overdue marked, and opens a task on its board (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange: the second device on its dashboard, which says the day is clear (AF-01).
  const { a, b } = await twoDevices(page, browser);
  await openToday(b);
  const due = b.getByRole('region', { name: 'Due today and overdue' });
  await expect(due).toContainText('Nothing is due or planned: the day is clear.');
  const device = b.getByRole('region', { name: 'This device' });
  await expect(device).toContainText('Version ');
  await expect(device.getByRole('status', { name: 'Server' })).toContainText('answers', LIVE);
  await expect(device).toContainText('The data on this device is ready');
  const today = await dayOf(a, 0);
  const yesterday = await dayOf(a, -1);
  const tomorrow = await dayOf(a, 1);

  // Act: tasks due today, overdue and tomorrow, and two notes, the first edited after the second (step 1).
  await openBoard(a, 'Inbox');
  await createTask(a, 'Pay rent', today, '18:00');
  await createProject(a, 'Home', 'home');
  await createTask(a, 'Fix the tap', yesterday);
  await createTask(a, 'Plan the trip', tomorrow);
  await a.getByRole('link', { name: 'Notes', exact: true }).click();
  await createNote(a, 'Shopping', 'Milk');
  await createNote(a, 'Journal', 'A quiet day');
  await (await openNote(a, 'Shopping')).click();
  await write(a, 'Shopping', 'Milk and bread');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Assert: the second device's dashboard follows each sync, overdue first and marked in words (steps 2 and 3).
  const tasks = due.getByRole('listitem');
  await expect(tasks).toHaveCount(2, LIVE);
  await expect(tasks.nth(0).getByRole('link')).toHaveAccessibleName(`Fix the tap, Home, overdue, due ${yesterday}`);
  await expect(tasks.nth(1).getByRole('link')).toHaveAccessibleName(`Pay rent, Inbox, due ${today} 18:00`);
  await expect(tasks.first()).toContainText('Overdue');
  await expect(tasks.last()).not.toContainText('Overdue');
  await expect(due).not.toContainText('Plan the trip');
  const recent = b.getByRole('region', { name: 'Recent notes' });
  await expect(recent.getByRole('button')).toHaveText(['Shopping', 'Journal'], LIVE);

  // Act: the overdue task followed.
  await tasks.getByRole('link', { name: `Fix the tap, Home, overdue, due ${yesterday}` }).click();

  // Assert: its board, with its detail open.
  await expect(b).toHaveURL(/\/projects\/home\?task=[0-9a-f-]+$/u);
  await expect(b.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(b.getByRole('dialog', { name: 'Task Fix the tap', exact: true })).toBeVisible();
});
