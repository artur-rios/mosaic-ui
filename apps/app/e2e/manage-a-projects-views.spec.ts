import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-66, managing a project's views, through the web app. A new project shows its one view, the Board, pressed, and
// offers no Delete view (AF-02). One device adds a list, whose name again in other case is refused under the name
// (AF-03), filters it by a tag and sorts it by due date (step 3); the other device opens the project on the Board, its
// own last view, and shows the list as the first left it (FR-TK-09). Made a table and renamed on the first, it keeps its
// filter and sorting on both (FR-VW-04). A roadmap draws the dated work items on its timeline and lists the others
// beside it (UC-68). Reloaded, each device opens the project on the view it showed last (FR-VW-08). Deleted once
// confirmed, down to the last, the views leave both, and the Board, left alone, offers no Delete view. Nothing depends
// on the day or the hour: dates are fixed days in 2030, never compared with today. The server holds only ciphertext.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
}

async function openBoard(page: Page, name: string) {
  await openProjects(page);
  await page.getByRole('list', { name: 'Projects', exact: true }).getByRole('link', { name, exact: true }).click(LIVE);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

/** Creates the normal project Home, key `home`, and opens its board. */
async function createHome(page: Page) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByLabel('Name', { exact: true }).fill('Home');
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue('home');
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/home$/u);
}

/** Creates a task on the board open with `title` and, when given, its tags, start and due dates. */
async function createTask(page: Page, title: string, more: { tags?: string; start?: string; due?: string } = {}) {
  await page.getByRole('button', { name: 'New task', exact: true }).click();
  const form = page.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill(title);
  if (more.tags !== undefined) {
    await form.getByLabel('Tags', { exact: true }).fill(more.tags);
  }
  if (more.start !== undefined) {
    await form.getByLabel('Start date', { exact: true }).fill(more.start);
  }
  if (more.due !== undefined) {
    await form.getByLabel('Due date', { exact: true }).fill(more.due);
  }
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(form).toHaveCount(0);
}

function views(page: Page): Locator {
  return page.getByRole('group', { name: 'Views', exact: true });
}

function viewButton(page: Page, name: string): Locator {
  return views(page).getByRole('button', { name, exact: true });
}

/** The titles of the cards in the list `name`. */
function cards(page: Page, name: string): Locator {
  return page.getByRole('list', { name, exact: true }).getByRole('article');
}

async function submitNewView(page: Page, name: string, type: string) {
  await page.getByRole('button', { name: 'New view', exact: true }).click();
  const form = page.getByRole('form', { name: 'New view', exact: true });
  await form.getByLabel('Name', { exact: true }).fill(name);
  await form.getByLabel('Type', { exact: true }).selectOption({ label: type });
  await form.getByRole('button', { name: 'Add view', exact: true }).click();
  return form;
}

async function deleteView(page: Page, name: string) {
  await page.getByRole('button', { name: 'Delete view', exact: true }).click();
  const question = page.getByRole('alertdialog', { name: `Delete the view “${name}”?`, exact: true });
  await question.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(question).toHaveCount(0);
}

test("given two devices, when one adds, filters, sorts, retypes, renames and deletes a project's views, then both show each change, and each opens the project on its own last view (steps 1 to 4, AF-02, AF-03, AF-05)", async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createHome(a);
  await createTask(a, 'Paint', { tags: 'house', start: '2030-03-01', due: '2030-03-20' });
  await createTask(a, 'Shop', { due: '2030-03-15' });
  await createTask(a, 'Call', { tags: 'house' });

  // Assert: one view, the Board, and no Delete view (step 1, AF-02).
  await expect(viewButton(a, 'Board')).toHaveAttribute('aria-pressed', 'true');
  await expect(views(a).getByRole('button')).toHaveCount(1);
  await expect(a.getByRole('button', { name: 'Delete view', exact: true })).toHaveCount(0);

  // Act: a list (step 2).
  const added = await submitNewView(a, 'House jobs', 'List');

  // Assert: shown, pressed, with every work item in the board's order.
  await expect(added).toHaveCount(0);
  await expect(viewButton(a, 'House jobs')).toHaveAttribute('aria-pressed', 'true');
  await expect(cards(a, 'Work items')).toHaveText([/^Paint/u, /^Shop/u, /^Call/u]);

  // Act: its name again, in other case (AF-03).
  const refused = await submitNewView(a, 'house JOBS', 'Table');

  // Assert: refused under the name.
  await expect(refused.getByLabel('Name', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(refused).toContainText('Another view of this project already has this name');
  await refused.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(views(a).getByRole('button')).toHaveCount(2);

  // Act: filtered by a tag and sorted by due date, latest first (step 3).
  await a.getByRole('button', { name: 'View settings', exact: true }).click();
  const settings = a.getByRole('form', { name: 'View settings', exact: true });
  await settings.getByLabel('Tags', { exact: true }).fill('HOUSE');
  await settings.getByLabel('Sort by', { exact: true }).selectOption({ label: 'Due date' });
  await settings.getByLabel('Direction', { exact: true }).selectOption({ label: 'Descending' });
  await settings.getByRole('button', { name: 'Save', exact: true }).click();

  // Assert: the tagged ones, the one with no due date last.
  await expect(settings).toHaveCount(0);
  await expect(cards(a, 'Work items')).toHaveText([/^Paint/u, /^Call/u]);

  // Act: the other device opens the project.
  await openBoard(b, 'Home');

  // Assert: on the Board, its own last view, the list among its views as the first left it (FR-TK-09).
  await expect(viewButton(b, 'House jobs')).toBeVisible(LIVE);
  await expect(viewButton(b, 'Board')).toHaveAttribute('aria-pressed', 'true');
  await expect(b.getByRole('list', { name: 'Board', exact: true })).toBeVisible();
  await viewButton(b, 'House jobs').click();
  await expect(cards(b, 'Work items')).toHaveText([/^Paint/u, /^Call/u]);

  // Act: the first makes it a table, then renames it (step 4).
  await a.getByRole('button', { name: 'Change view type', exact: true }).click();
  const retype = a.getByRole('form', { name: 'Change view type', exact: true });
  await retype.getByLabel('Type', { exact: true }).selectOption({ label: 'Table' });
  await retype.getByRole('button', { name: 'Save', exact: true }).click();
  await a.getByRole('button', { name: 'Rename view', exact: true }).click();
  const rename = a.getByRole('form', { name: 'Rename view', exact: true });
  await rename.getByLabel('Name', { exact: true }).fill('Chores');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();

  // Assert: a table of the same work items in the same order, on both (FR-VW-04).
  const table = a.getByRole('grid', { name: 'Chores', exact: true });
  await expect(table.getByRole('row')).toHaveText([
    'TitleStateColumnStartDueTagsDetails',
    'PaintOpenTo do2030-03-012030-03-20houseOpen',
    'CallOpenTo do--houseOpen',
  ]);
  await expect(b.getByRole('grid', { name: 'Chores', exact: true }).getByRole('row')).toHaveCount(3, LIVE);
  await expect(viewButton(b, 'Chores')).toHaveAttribute('aria-pressed', 'true');

  // Act: a roadmap.
  await submitNewView(a, 'Plan', 'Roadmap');

  // Assert: the dated ones on its timeline by their dates, the others beside it (UC-68).
  const timeline = a.getByRole('grid', { name: 'Timeline', exact: true });
  await expect(timeline.getByRole('rowheader')).toHaveText(['Paint', 'Shop']);
  await expect(
    timeline.getByRole('gridcell', { name: 'Paint: Mar 1, 2030 to Mar 20, 2030', exact: true }),
  ).toHaveAttribute('aria-roledescription', 'bar');
  await expect(a.getByRole('list', { name: 'Work items with no dates', exact: true }).getByRole('button')).toHaveText([
    'Call',
  ]);
  await expect(viewButton(b, 'Plan')).toBeVisible(LIVE);

  // Act: both reload.
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await a.reload();
  await b.reload();

  // Assert: each opens the project on the view it showed last (FR-VW-08).
  await expect(viewButton(a, 'Plan')).toHaveAttribute('aria-pressed', 'true', LIVE);
  await expect(viewButton(b, 'Chores')).toHaveAttribute('aria-pressed', 'true', LIVE);

  // Act: the first deletes the roadmap, then the table, once confirmed.
  await deleteView(a, 'Plan');
  await expect(viewButton(a, 'Board')).toHaveAttribute('aria-pressed', 'true');
  await viewButton(a, 'Chores').click();
  await expect(a.getByRole('grid', { name: 'Chores', exact: true })).toBeVisible();
  await deleteView(a, 'Chores');

  // Assert: the Board alone on both, offering no Delete view (AF-02); the work items all there.
  await expect(views(a).getByRole('button')).toHaveText(['Board']);
  await expect(a.getByRole('button', { name: 'Delete view', exact: true })).toHaveCount(0);
  await expect(views(b).getByRole('button')).toHaveText(['Board'], LIVE);
  await expect(viewButton(b, 'Board')).toHaveAttribute('aria-pressed', 'true');
  await expect(
    b
      .getByRole('list', { name: 'Board', exact: true })
      .getByRole('listitem', { name: 'To do', exact: true })
      .getByRole('article'),
  ).toHaveCount(3);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'House jobs', 'Chores')).toBe(false);
  await bContext.close();
});
