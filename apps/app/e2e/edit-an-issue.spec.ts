import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-62, editing an issue, through the web app: an issue's detail changes its title, dates, due time (the owner's
// decision of 2026-12-12), labels and checklist, and the other device shows each change (steps 1 and 2); moved to
// another issue project, it is at the end of that board's first column, a draft until its sync numbers it there, and its
// old project's next issue never takes its old number (step 3). Each refusal is said under its field (AF-01). Moved on a
// device that is offline, it is a draft there while the other device still shows it in its old project, numbered, and
// changes its title; back online, both show it numbered in its new project with that title (AF-03). No step depends on
// the day or the hour: the dates are fixed days, and nothing is planned for today.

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

/** Creates the issue project `name` with the key `key` from the projects, and opens its board. */
async function createIssueProject(page: Page, name: string, key: string) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByRole('radio', { name: 'Issue project', exact: true }).check();
  await form.getByLabel('Name', { exact: true }).fill(name);
  // The key suggested from the name comes a moment later: typed before it lands, it would be written over.
  const field = form.getByLabel('Key', { exact: true });
  await expect(field).toHaveValue(name.toLowerCase().replaceAll(' ', '-'));
  await field.fill(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

/** Creates an issue titled `title` from the issue board open, and waits for its first sync to number it `#number`. */
async function createIssue(page: Page, title: string, number: number) {
  await page.getByRole('button', { name: 'New issue', exact: true }).click();
  const form = page.getByRole('form', { name: 'New issue' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByRole('button', { name: 'Create issue', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(card(page, title)).toContainText(`#${String(number)}`, LIVE);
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

/** Opens the issue `title` from its card: its detail, the screen's one dialog, once it shows the issue's title. */
async function openIssue(page: Page, title: string): Promise<Locator> {
  await card(page, title).getByRole('button', { name: title, exact: true }).click();
  await expect(page.getByRole('dialog', { name: `Task ${title}`, exact: true })).toBeVisible();
  // The dialog is named by the issue's title, which the journey changes: it is the only dialog.
  const detail = page.getByRole('dialog');
  await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(title);
  return detail;
}

/** What the field `label` of `form` says of it: its refusal. */
function refusalOf(form: Locator, label: string): Locator {
  return form
    .locator('.field')
    .filter({ has: form.page().getByLabel(label, { exact: true }) })
    .locator('.field-error');
}

/** The number the detail shows: `#12`, or that it is a draft. */
function numberIn(detail: Locator): Locator {
  return detail.locator('.task-detail-number');
}

test('given two devices, when one edits an issue, its checklist and its project, then the other shows each change, and the issue is numbered anew there (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createIssueProject(a, 'Mosaic web', 'web');
  await createIssueProject(a, 'Mosaic app', 'app');
  await createIssue(a, 'Fix the login', 1);
  await openBoard(b, 'Mosaic app');
  await expect(card(b, 'Fix the login')).toContainText('#1', LIVE);

  // Act: its details, its due time among them, saved (steps 1 and 2).
  const detail = await openIssue(a, 'Fix the login');
  await expect(numberIn(detail)).toHaveText('#1');
  await detail.getByLabel('Title', { exact: true }).fill('Fix the login page');
  await detail.getByLabel('Start date', { exact: true }).fill('2026-12-14');
  await detail.getByLabel('Due date', { exact: true }).fill('2026-12-20');
  await detail.getByLabel('Due time', { exact: true }).fill('18:00');
  await detail.getByLabel('Labels', { exact: true }).fill('bug, UI');
  await detail.getByLabel('Estimate', { exact: true }).fill('3');
  await detail.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(detail.getByRole('status')).toHaveText('Saved.');
  // Its checklist: a line added, then ticked once the change is saved.
  await detail.getByLabel('New subtask', { exact: true }).fill('Reproduce');
  await detail.getByRole('button', { name: 'Add subtask', exact: true }).click();
  await detail.getByRole('checkbox', { name: 'Reproduce', exact: true }).click();
  await expect(detail.getByRole('checkbox', { name: 'Reproduce', exact: true })).toBeChecked();

  // Assert: the other device shows every change, still #1.
  const there = card(b, 'Fix the login page');
  await expect(there).toContainText('1/1 subtasks', LIVE);
  await expect(there).toContainText('#1');
  await expect(there).toContainText('Due 2026-12-20 18:00');
  await expect(there.getByRole('list', { name: 'Tags' }).getByRole('listitem')).toHaveText(['bug', 'UI']);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Fix the login page', 'Reproduce')).toBe(false);

  // Act: moved to Mosaic web (step 3), among the issue projects the detail offers.
  const project = detail.getByLabel('Project', { exact: true });
  await expect(project.getByRole('option')).toHaveText(['Mosaic app (app)', 'Mosaic web (web)']);
  await project.selectOption({ label: 'Mosaic web (web)' });
  await detail.getByRole('button', { name: 'Save', exact: true }).click();

  // Assert: at the end of Mosaic web's first column, numbered there by its sync; gone from Mosaic app on both devices.
  await expect(detail).toContainText('In Mosaic web, column To do.');
  await expect(numberIn(detail)).toHaveText('#1', LIVE);
  await expect(cardsIn(a, 'To do')).toHaveCount(0);
  await expect(cardsIn(b, 'To do')).toHaveCount(0, LIVE);
  await openBoard(b, 'Mosaic web');
  await expect(cardsIn(b, 'To do')).toHaveText([/Fix the login page/u], LIVE);
  await expect(card(b, 'Fix the login page')).toContainText('#1');
  await expect(card(b, 'Fix the login page')).toContainText('Due 2026-12-20 18:00');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();

  // Act & Assert: the next issue of Mosaic app never takes the number the moved one had there.
  await createIssue(a, 'Add dark mode', 2);
  await bContext.close();
});

test('given an issue, when its detail is given an empty title, a start after its due date or a due time without a due date, then it says why under the field (AF-01)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createIssueProject(page, 'Mosaic app', 'app');
  await createIssue(page, 'Fix the login', 1);
  const detail = await openIssue(page, 'Fix the login');
  const save = detail.getByRole('button', { name: 'Save', exact: true });

  // Act & Assert: no title.
  await detail.getByLabel('Title', { exact: true }).fill('');
  await save.click();
  await expect(refusalOf(detail, 'Title')).toHaveText('A task needs a title.');

  // A start date after the due date.
  await detail.getByLabel('Title', { exact: true }).fill('Fix the login page');
  await detail.getByLabel('Start date', { exact: true }).fill('2026-12-21');
  await detail.getByLabel('Due date', { exact: true }).fill('2026-12-20');
  await save.click();
  await expect(refusalOf(detail, 'Start date')).toHaveText(
    'The start date is after the due date: start on the due date or before.',
  );

  // A due time without a due date.
  await detail.getByLabel('Start date', { exact: true }).fill('');
  await detail.getByLabel('Due date', { exact: true }).fill('');
  await detail.getByLabel('Due time', { exact: true }).fill('18:00');
  await save.click();
  await expect(refusalOf(detail, 'Due date')).toHaveText('A due time needs a due date: set the date it is due.');
  await expect(card(page, 'Fix the login')).toHaveCount(1);

  // Fixed, it is saved.
  await detail.getByLabel('Due date', { exact: true }).fill('2026-12-20');
  await save.click();
  await expect(detail.getByRole('status')).toHaveText('Saved.');
  await expect(card(page, 'Fix the login page')).toContainText('Due 2026-12-20 18:00');
});

test('given one device offline, when it moves an issue, then it is a draft there while the other still shows it numbered in its old project and changes its title; back online, both show it numbered in the new project with that title (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createIssueProject(a, 'Mosaic web', 'web');
  await createIssueProject(a, 'Mosaic app', 'app');
  await createIssue(a, 'Fix the login', 1);
  await openBoard(b, 'Mosaic app');
  await expect(card(b, 'Fix the login')).toContainText('#1', LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await page.context().setOffline(true);

  // Act: moved while offline.
  const detail = await openIssue(a, 'Fix the login');
  await expect(detail.getByLabel('Project', { exact: true }).getByRole('option')).toHaveCount(2);
  await detail.getByLabel('Project', { exact: true }).selectOption({ label: 'Mosaic web (web)' });
  await detail.getByRole('button', { name: 'Save', exact: true }).click();

  // Assert: a draft of Mosaic web here; still #1 in Mosaic app on the other device.
  await expect(detail).toContainText('In Mosaic web, column To do.');
  await expect(numberIn(detail)).toHaveText('Draft — no number yet');
  await expect(cardsIn(a, 'To do')).toHaveCount(0);
  await expect(syncStatus(a)).toContainText('Offline', LIVE);
  await expect(card(b, 'Fix the login')).toContainText('#1');

  // Act: meanwhile, the other device changes its title.
  const elsewhere = await openIssue(b, 'Fix the login');
  await elsewhere.getByLabel('Title', { exact: true }).fill('Fix the login page');
  await elsewhere.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(elsewhere.getByRole('status')).toHaveText('Saved.');
  await elsewhere.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);

  // Act: back online.
  await page.context().setOffline(false);

  // Assert: numbered in Mosaic web, with the other device's title, on both; gone from Mosaic app.
  await expect(numberIn(detail)).toHaveText('#1', LIVE);
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(cardsIn(b, 'To do')).toHaveCount(0, LIVE);
  for (const device of [a, b]) {
    await openBoard(device, 'Mosaic web');
    await expect(cardsIn(device, 'To do')).toHaveText([/Fix the login page/u], LIVE);
    await expect(card(device, 'Fix the login page')).toContainText('#1', LIVE);
  }
  await bContext.close();
});
