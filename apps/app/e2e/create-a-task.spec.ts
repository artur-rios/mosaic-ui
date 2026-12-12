import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, createNote, editorOf, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-32, creating a task, through the web app: on one device, New task on a normal project's board opens the task
// form; the task, with every detail and a link to a note, shows as a card at the end of the board's first column, and
// the other device shows it too, after the one it created there, counts both in its projects, and opens the linked note
// from the card. The server holds only ciphertext: the task's title is in none of what the device uploads. Deleting the
// project with its tasks moved puts them in the Inbox's first column on both devices. Each refusal is said under its
// field (AF-01 to AF-03, AF-05), and a link to a note that does not exist offers to create the note, then links it
// (AF-04). An issue project offers New issue, not New task (UC-61). The form picks among the projects, the board's
// first; a task created in another one goes to its first column, and the board says where, offering to open it.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

function projectsList(page: Page) {
  return page.getByRole('list', { name: 'Projects', exact: true });
}

/** Opens the board of the project `name` from the projects, once it is listed. */
async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await projectsList(page).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates a project of `kind` with the key suggested from its name, from the projects, and opens its board. */
async function createProject(page: Page, name: string, key: string, kind: 'Normal' | 'Issue' = 'Normal') {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  if (kind === 'Issue') {
    await form.getByRole('radio', { name: 'Issue project', exact: true }).check();
  }
  await form.getByLabel('Name', { exact: true }).fill(name);
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

/** Opens the task form of the board open. */
async function openTaskForm(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  return page.getByRole('form', { name: 'New task' });
}

/** The titles of the cards in the column `column` of the board open. */
function cardsIn(page: Page, column: string): Locator {
  return page
    .getByRole('list', { name: 'Board', exact: true })
    .getByRole('listitem', { name: column, exact: true })
    .getByRole('article');
}

/** What the field `label` of `form` says of it: its refusal. */
function refusalOf(form: Locator, label: string): Locator {
  return form
    .locator('.field')
    .filter({ has: form.page().getByLabel(label, { exact: true }) })
    .locator('.field-error');
}

test('given two devices, when one creates a task with every detail on a board, then both show its card at the end of the first column, and deleting the project moves it to the Inbox (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createNote(a, 'Paint', 'Colours to try.\n', 'House');
  await createProject(a, 'Home', 'home');
  await openBoard(b, 'Home');
  const created = await openTaskForm(b);
  await created.getByLabel('Title', { exact: true }).fill('Call the plumber');
  await created.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(cardsIn(b, 'To do')).toHaveText([/^Call the plumber/u]);
  await expect(cardsIn(a, 'To do')).toHaveCount(1, LIVE);

  // Act
  const form = await openTaskForm(a);
  await form.getByLabel('Title', { exact: true }).fill('Paint the hall');
  await form.getByLabel('Description', { exact: true }).fill('Two coats');
  await form.getByLabel('Start date', { exact: true }).fill('2026-12-10');
  await form.getByLabel('Due date', { exact: true }).fill('2026-12-12');
  await form.getByLabel('Due time', { exact: true }).fill('18:30');
  await form.getByLabel('Tags', { exact: true }).fill('diy, paint');
  await form.getByLabel('Estimate', { exact: true }).fill('3');
  await form.getByLabel('Linked notes', { exact: true }).fill('House/Paint');
  await form.getByLabel('Subtasks', { exact: true }).fill('Buy paint\nTape the edges');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();

  // Assert: the card ends the first column on both devices, with its details, and both count the tasks.
  await expect(form).toHaveCount(0);
  for (const device of [a, b]) {
    await expect(cardsIn(device, 'To do')).toHaveText([/^Call the plumber/u, /^Paint the hall/u], LIVE);
    const card = device.getByRole('article', { name: 'Paint the hall', exact: true });
    await expect(card).toContainText('Due 2026-12-12 18:30');
    await expect(card).toContainText('3 sessions');
    await expect(card).toContainText('0/2 subtasks');
    await expect(card.getByRole('list', { name: 'Tags' }).getByRole('listitem')).toHaveText(['diy', 'paint']);
    await expect(card.getByRole('list', { name: 'Linked notes' })).toHaveText('House/Paint');
  }
  await openProjects(b);
  await expect(projectsList(b).getByRole('listitem', { name: 'Home', exact: true })).toContainText('2 open work items');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Paint the hall', 'Two coats', 'Tape the edges')).toBe(false);

  // Act & Assert: the linked note opens from the card on the other device (FR-TK-06).
  await openBoard(b, 'Home');
  await b
    .getByRole('article', { name: 'Paint the hall', exact: true })
    .getByRole('button', { name: 'House/Paint', exact: true })
    .click();
  await expect(editorOf(b, 'Paint')).toContainText('Colours to try.', LIVE);

  // Act: the project deleted, its tasks moved to the Inbox (UC-31 step 2).
  await a.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = a.getByRole('alertdialog', { name: 'Delete the project “Home”?', exact: true });
  await expect(dialog).toContainText('The project holds 2 tasks');
  await dialog.getByRole('radio', { name: 'Move them to the Inbox', exact: true }).check();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();

  // Assert: the Inbox's first column holds them, in the order they had, on both devices.
  await expect(a).toHaveURL(/\/projects\/inbox$/u);
  await expect(cardsIn(a, 'To do')).toHaveText([/^Call the plumber/u, /^Paint the hall/u]);
  await openBoard(b, 'Inbox');
  await expect(cardsIn(b, 'To do')).toHaveText([/^Call the plumber/u, /^Paint the hall/u], LIVE);
  await bContext.close();
});

test('given a board, when a task is created with each refused detail, then the form says why under the field; a missing note is offered, then linked; another project picked takes the task (AF-01 to AF-05)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createProject(page, 'Home', 'home');
  const form = await openTaskForm(page);
  const create = form.getByRole('button', { name: 'Create task', exact: true });

  // Act & Assert: no title (AF-01).
  await create.click();
  await expect(refusalOf(form, 'Title')).toHaveText('A task needs a title.');

  // A due time without a due date (AF-02).
  await form.getByLabel('Title', { exact: true }).fill('Call the plumber');
  await form.getByLabel('Due time', { exact: true }).fill('09:00');
  await create.click();
  await expect(refusalOf(form, 'Due date')).toHaveText('A due time needs a due date: set the date it is due.');

  // An estimate of 0 (AF-03).
  await form.getByLabel('Due date', { exact: true }).fill('2026-12-12');
  await form.getByLabel('Estimate', { exact: true }).fill('0');
  await create.click();
  await expect(refusalOf(form, 'Estimate')).toHaveText(
    'The estimate is a whole number of Pomodoro sessions, at least 1.',
  );

  // A start date after the due date (AF-05).
  await form.getByLabel('Estimate', { exact: true }).fill('');
  await form.getByLabel('Start date', { exact: true }).fill('2026-12-13');
  await create.click();
  await expect(refusalOf(form, 'Start date')).toHaveText(
    'The start date is after the due date: start on the due date or before.',
  );
  await expect(cardsIn(page, 'To do')).toHaveCount(0);

  // A link to a note that does not exist (AF-04): offered, created, and linked.
  await form.getByLabel('Start date', { exact: true }).fill('');
  await form.getByLabel('Linked notes', { exact: true }).fill('House/Plumbers');
  await create.click();
  await expect(refusalOf(form, 'Linked notes')).toHaveText('There is no such note: create it, or link another one.');
  await form.getByRole('button', { name: 'Create the note House/Plumbers', exact: true }).click();
  await expect(form).toHaveCount(0);
  const card = page.getByRole('article', { name: 'Call the plumber', exact: true });
  await expect(card.getByRole('list', { name: 'Linked notes' })).toHaveText('House/Plumbers');
  await expect(card).toContainText('Due 2026-12-12 09:00');

  // An issue project's board offers New issue, not New task (UC-61).
  await createProject(page, 'Mosaic app', 'mosaic-app', 'Issue');
  await expect(page.getByRole('button', { name: 'New issue', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New task', exact: true })).toHaveCount(0);

  // Another project picked (step 2, FR-TK-01): every project is offered, an issue one for an issue (UC-61), the board's
  // picked; the task goes to the Inbox's first column, and the board says so, offering to open it.
  await openBoard(page, 'Home');
  const other = await openTaskForm(page);
  const project = other.getByLabel('Project', { exact: true });
  await expect(project.getByRole('option')).toHaveText(['Inbox (inbox)', 'Home (home)', 'Mosaic app (mosaic-app)']);
  await expect(project.locator('option:checked')).toHaveText('Home (home)');
  await project.selectOption({ label: 'Inbox (inbox)' });
  await other.getByLabel('Title', { exact: true }).fill('Call the bank');
  await other.getByRole('button', { name: 'Create task', exact: true }).click();
  const placed = page.getByRole('status').filter({ hasText: 'The task is in Inbox, column To do.' });
  await expect(placed).toBeVisible();
  await expect(cardsIn(page, 'To do')).toHaveText([/^Call the plumber/u]);
  await placed.getByRole('button', { name: 'Open Inbox', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/inbox$/u);
  await expect(cardsIn(page, 'To do')).toHaveText([/^Call the bank/u]);
});
