import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-33, editing a task, through the web app: on one device the task's card opens its detail, where its fields are
// changed and saved, its subtasks ticked, added and renamed, and the other device shows each change; each refusal is said
// under its field and changes nothing (AF-01). Its project picked, it leaves the board for the end of that project's
// first column, on both devices. Deleted, it is in the other device's Trash on its own, under its title and project, and
// restored there, it is back in its column on both. The server holds only ciphertext: the task's new title and
// subtask are in none of what the device uploads.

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

/** The cards in the column `column` of the board open. */
function cardsIn(page: Page, column: string): Locator {
  return page
    .getByRole('list', { name: 'Board', exact: true })
    .getByRole('listitem', { name: column, exact: true })
    .getByRole('article');
}

/** Opens the task `title` from its card: its detail, the screen's one dialog. */
async function openTask(page: Page, title: string): Promise<Locator> {
  await page
    .getByRole('article', { name: title, exact: true })
    .getByRole('button', { name: title, exact: true })
    .click();
  await expect(page.getByRole('dialog', { name: `Task ${title}`, exact: true })).toBeVisible();
  // The dialog is named by the task's title, which the journey changes: it is the only dialog.
  return page.getByRole('dialog');
}

/** What the field `label` of `form` says of it: its refusal. */
function refusalOf(form: Locator, label: string): Locator {
  return form
    .locator('.field')
    .filter({ has: form.page().getByLabel(label, { exact: true }) })
    .locator('.field-error');
}

/** Goes to the Trash from the header, as the User does. */
async function openTrash(page: Page) {
  await page.getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
}

test('given two devices, when one edits a task, its subtasks and its project, then the other shows each change; deleted, the other restores it from its Trash (main flow, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createProject(a, 'Garden', 'garden');
  await createProject(a, 'Home', 'home');
  await a.getByRole('button', { name: 'New task', exact: true }).click();
  const form = a.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill('Paint the hall');
  await form.getByLabel('Due date', { exact: true }).fill('2026-12-12');
  await form.getByLabel('Subtasks', { exact: true }).fill('Buy paint\nTape the edges');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(cardsIn(a, 'To do')).toHaveText([/^Paint the hall/u]);
  await openBoard(b, 'Home');
  await expect(cardsIn(b, 'To do')).toHaveText([/^Paint the hall/u], LIVE);

  // Act & Assert: an empty title, and a start after the due date, are refused under their fields (AF-01).
  const detail = await openTask(a, 'Paint the hall');
  await expect(detail).toContainText('In Home, column To do.');
  const save = detail.getByRole('button', { name: 'Save', exact: true });
  await detail.getByLabel('Title', { exact: true }).fill('');
  await save.click();
  await expect(refusalOf(detail, 'Title')).toHaveText('A task needs a title.');
  await detail.getByLabel('Title', { exact: true }).fill('Paint the hall twice');
  await detail.getByLabel('Start date', { exact: true }).fill('2026-12-13');
  await save.click();
  await expect(refusalOf(detail, 'Start date')).toHaveText(
    'The start date is after the due date: start on the due date or before.',
  );

  // Act: the fields saved, a subtask ticked, one added and one renamed (steps 1 and 2).
  await detail.getByLabel('Start date', { exact: true }).fill('2026-12-10');
  await detail.getByLabel('Tags', { exact: true }).fill('diy');
  await detail.getByLabel('Estimate', { exact: true }).fill('2');
  await save.click();
  await expect(detail.getByRole('status')).toHaveText('Saved.');
  // The box is ticked once the change is saved, not on the click: clicked, then awaited.
  await detail.getByRole('checkbox', { name: 'Buy paint', exact: true }).click();
  await expect(detail.getByRole('checkbox', { name: 'Buy paint', exact: true })).toBeChecked();
  await detail.getByLabel('New subtask', { exact: true }).fill('Sand the walls');
  await detail.getByRole('button', { name: 'Add subtask', exact: true }).click();
  await expect(detail.getByRole('checkbox', { name: 'Sand the walls', exact: true })).toBeVisible();
  await detail.getByRole('button', { name: 'Rename Tape the edges', exact: true }).click();
  await detail.getByLabel('Subtask Tape the edges', { exact: true }).fill('Tape');
  await detail.getByLabel('Subtask Tape the edges', { exact: true }).press('Enter');
  await expect(detail.getByRole('checkbox', { name: 'Tape', exact: true })).toBeVisible();

  // Assert: the other device shows every change on the card, and in the task's detail.
  const card = b.getByRole('article', { name: 'Paint the hall twice', exact: true });
  await expect(card).toContainText('1/3 subtasks', LIVE);
  await expect(card).toContainText('2 sessions');
  await expect(card.getByRole('list', { name: 'Tags' })).toHaveText('diy');
  const there = await openTask(b, 'Paint the hall twice');
  await expect(there.getByLabel('Start date', { exact: true })).toHaveValue('2026-12-10');
  await expect(there.getByRole('list', { name: 'Subtasks' }).getByRole('checkbox')).toHaveCount(3);
  await expect(there.getByRole('checkbox', { name: 'Buy paint', exact: true })).toBeChecked();
  await there.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Paint the hall twice', 'Sand the walls')).toBe(false);

  // Act: moved to Garden (step 3).
  await detail.getByLabel('Project', { exact: true }).selectOption({ label: 'Garden (garden)' });
  await save.click();

  // Assert: it is at the end of Garden's first column on both devices, and gone from Home's board.
  await expect(detail).toContainText('In Garden, column To do.');
  await expect(cardsIn(a, 'To do')).toHaveCount(0);
  await expect(cardsIn(b, 'To do')).toHaveCount(0, LIVE);
  await openBoard(b, 'Garden');
  await expect(cardsIn(b, 'To do')).toHaveText([/^Paint the hall twice/u], LIVE);

  // Act: deleted on the first device.
  await detail.getByRole('button', { name: 'Delete', exact: true }).click();

  // Assert: the other device's board shows it no more, and its Trash holds it on its own, with its project.
  await expect(detail).toHaveCount(0);
  await expect(cardsIn(b, 'To do')).toHaveCount(0, LIVE);
  await openTrash(b);
  const entry = b
    .getByRole('list', { name: 'Trash', exact: true })
    .getByRole('listitem', { name: 'Paint the hall twice', exact: true });
  await expect(entry).toContainText('Task in Garden (garden)', LIVE);

  // Act: restored there.
  await entry.getByRole('button', { name: 'Restore Paint the hall twice', exact: true }).click();

  // Assert: back in Garden's first column on both devices, with its subtasks.
  await expect(
    b.getByRole('status').filter({ hasText: 'Restored the task “Paint the hall twice” to Garden, column To do.' }),
  ).toBeVisible();
  await openBoard(b, 'Garden');
  await expect(cardsIn(b, 'To do')).toHaveText([/^Paint the hall twice/u]);
  await openBoard(a, 'Garden');
  await expect(cardsIn(a, 'To do')).toHaveText([/^Paint the hall twice/u], LIVE);
  await expect(a.getByRole('article', { name: 'Paint the hall twice', exact: true })).toContainText('1/3 subtasks');
  await bContext.close();
});
