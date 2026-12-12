import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-61, creating an issue, through the web app: New issue on an issue project's board opens the issue form; the
// issue, a draft without a number, is numbered on its first sync, and both devices show its card at the end of the
// first column with #1, then #2 for the next, made on the other device (steps 1 to 4). The server holds only
// ciphertext. Added to today, the dashboard shows it with its reference across projects, app#1, and its New task makes
// an issue when an issue project is picked. Each refusal is said under its field (AF-01, AF-02). Two devices creating
// issues offline at once show them as drafts, and once back online each issue has a number of its own (AF-03, AF-04).
// No step depends on the day or the hour: a work item planned on an earlier day stays planned.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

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

/** Creates the issue project App with the key `app` from the projects, and opens its board. */
async function createIssueProject(page: Page) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByRole('radio', { name: 'Issue project', exact: true }).check();
  await form.getByLabel('Name', { exact: true }).fill('Mosaic app');
  // The key suggested from the name comes a moment later: typed before it lands, it would be written over.
  const key = form.getByLabel('Key', { exact: true });
  await expect(key).toHaveValue('mosaic-app');
  await key.fill('app');
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/app$/u);
}

/** Opens the issue form of the issue board open. */
async function openIssueForm(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New issue', exact: true }).click();
  return page.getByRole('form', { name: 'New issue' });
}

/** Creates an issue titled `title` from the issue board open. */
async function createIssue(page: Page, title: string) {
  const form = await openIssueForm(page);
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByRole('button', { name: 'Create issue', exact: true }).click();
  await expect(form).toHaveCount(0);
}

function cardsIn(page: Page, column: string): Locator {
  return page
    .getByRole('list', { name: 'Board', exact: true })
    .getByRole('listitem', { name: column, exact: true })
    .getByRole('article');
}

function card(page: Page, title: string): Locator {
  return page.getByRole('article', { name: title, exact: true });
}

/** What the field `label` of `form` says of it: its refusal. */
function refusalOf(form: Locator, label: string): Locator {
  return form
    .locator('.field')
    .filter({ has: form.page().getByLabel(label, { exact: true }) })
    .locator('.field-error');
}

test('given two devices, when each creates an issue on its board, then each is numbered on its first sync and both show #1 and #2; the dashboard shows app#1 and makes issues too (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createIssueProject(a);
  await openBoard(b, 'Mosaic app');

  // Act
  const form = await openIssueForm(a);
  await form.getByLabel('Title', { exact: true }).fill('Fix the login');
  await form.getByLabel('Description', { exact: true }).fill('Since the last release');
  // Far ahead: never due today or overdue, whatever day this runs, so it is added to today below.
  await form.getByLabel('Due date', { exact: true }).fill('2099-12-20');
  await form.getByLabel('Labels', { exact: true }).fill('bug, auth');
  await form.getByLabel('Subtasks', { exact: true }).fill('Reproduce\nFix');
  await form.getByRole('button', { name: 'Create issue', exact: true }).click();

  // Assert: the first sync numbers it; both devices show #1 at the end of the first column.
  await expect(form).toHaveCount(0);
  for (const device of [a, b]) {
    await expect(cardsIn(device, 'To do')).toHaveCount(1, LIVE);
    await expect(card(device, 'Fix the login')).toContainText('#1', LIVE);
    await expect(card(device, 'Fix the login')).toContainText('Due 2099-12-20');
    await expect(card(device, 'Fix the login').getByRole('list', { name: 'Tags' }).getByRole('listitem')).toHaveText([
      'auth',
      'bug',
    ]);
  }
  await expect(card(a, 'Fix the login')).not.toContainText('Draft — no number yet');

  // Act: the other device creates the next.
  await createIssue(b, 'Add dark mode');

  // Assert
  for (const device of [a, b]) {
    await expect(cardsIn(device, 'To do')).toHaveCount(2, LIVE);
    await expect(card(device, 'Add dark mode')).toContainText('#2', LIVE);
  }
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Fix the login', 'Since the last release', 'Reproduce')).toBe(false);

  // Act & Assert: its detail says its number, and offers the issue projects and a due time, but no repeat (UC-62).
  await card(a, 'Fix the login').getByRole('button', { name: 'Fix the login', exact: true }).click();
  const detail = a.getByRole('dialog', { name: 'Task Fix the login', exact: true });
  await expect(detail.getByRole('heading', { name: 'Edit issue', exact: true })).toBeVisible();
  await expect(detail).toContainText('#1');
  await expect(detail.getByLabel('Project', { exact: true }).getByRole('option')).toHaveText(['Mosaic app (app)']);
  await expect(detail.getByLabel('Due time', { exact: true })).toBeVisible();
  await expect(detail.getByRole('region', { name: 'Repeat', exact: true })).toHaveCount(0);
  await detail.getByRole('button', { name: 'Close', exact: true }).click();

  // Act & Assert: added to today, the dashboard shows its reference across projects.
  await card(a, 'Fix the login').getByRole('button', { name: 'Add to today: Fix the login', exact: true }).click();
  await expect(card(a, 'Fix the login')).toContainText('Planned');
  await a.getByRole('link', { name: 'Mosaic', exact: true }).click();
  const planned = a.getByRole('region', { name: 'Planned for today', exact: true });
  await expect(planned.getByRole('link', { name: /^Fix the login, Mosaic app, app#1/u })).toBeVisible(LIVE);

  // Act: the dashboard's New task, with the issue project picked, makes an issue there.
  await a.getByRole('button', { name: 'New task', exact: true }).click();
  const fromToday = a.getByRole('form', { name: 'New task' });
  await fromToday.getByLabel('Project', { exact: true }).selectOption({ label: 'Mosaic app (app)' });
  const issueForm = a.getByRole('form', { name: 'New issue' });
  await expect(issueForm.getByRole('button', { name: 'Create issue', exact: true })).toBeVisible();
  await issueForm.getByLabel('Title', { exact: true }).fill('Faster sync');
  await issueForm.getByRole('button', { name: 'Create issue', exact: true }).click();

  // Assert
  const placed = a.getByRole('status').filter({ hasText: 'The issue is in Mosaic app, column To do.' });
  await expect(placed).toBeVisible();
  await placed.getByRole('button', { name: 'Open Mosaic app', exact: true }).click();
  await expect(a).toHaveURL(/\/projects\/app$/u);
  await expect(card(a, 'Faster sync')).toContainText('#3', LIVE);
  await expect(card(b, 'Faster sync')).toContainText('#3', LIVE);
  await bContext.close();
});

test('given an issue project, when an issue is created with no title or a start after its due date, then the form says why under the field (AF-01, AF-02)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createIssueProject(page);
  const form = await openIssueForm(page);
  const create = form.getByRole('button', { name: 'Create issue', exact: true });

  // Act & Assert: no title (AF-01).
  await create.click();
  await expect(refusalOf(form, 'Title')).toHaveText('A task needs a title.');

  // A start date after the due date (AF-02).
  await form.getByLabel('Title', { exact: true }).fill('Fix the login');
  await form.getByLabel('Start date', { exact: true }).fill('2026-12-21');
  await form.getByLabel('Due date', { exact: true }).fill('2026-12-20');
  await create.click();
  await expect(refusalOf(form, 'Start date')).toHaveText(
    'The start date is after the due date: start on the due date or before.',
  );
  await expect(cardsIn(page, 'To do')).toHaveCount(0);

  // Fixed, it is created.
  await form.getByLabel('Start date', { exact: true }).fill('');
  await create.click();
  await expect(form).toHaveCount(0);
  await expect(card(page, 'Fix the login')).toContainText('#1', LIVE);
});

test('given two devices offline, when each creates an issue, then both are drafts with no number; back online, each takes a number of its own (AF-03, AF-04)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createIssueProject(a);
  await openBoard(b, 'Mosaic app');
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  await page.context().setOffline(true);
  await bContext.setOffline(true);

  // Act
  await createIssue(a, 'Fix the login');
  await createIssue(b, 'Add dark mode');

  // Assert: offline, each is a draft.
  await expect(card(a, 'Fix the login')).toContainText('Draft — no number yet');
  await expect(card(b, 'Add dark mode')).toContainText('Draft — no number yet');
  await expect(syncStatus(a)).toContainText('Offline', LIVE);

  // Act: back online.
  await page.context().setOffline(false);
  await bContext.setOffline(false);

  // Assert: both devices show both issues, numbered #1 and #2 between them, never the same number twice.
  for (const device of [a, b]) {
    await expect(cardsIn(device, 'To do')).toHaveCount(2, LIVE);
    for (const title of ['Fix the login', 'Add dark mode']) {
      await expect(card(device, title)).toContainText(/#[12]/u, LIVE);
    }
  }
  const numberOf = async (device: Page, title: string) =>
    (await card(device, title).locator('.task-card-number').textContent()) ?? '';
  const numbers = [await numberOf(a, 'Fix the login'), await numberOf(a, 'Add dark mode')];
  expect([...numbers].sort()).toEqual(['#1', '#2']);
  expect([await numberOf(b, 'Fix the login'), await numberOf(b, 'Add dark mode')]).toEqual(numbers);
  await bContext.close();
});
