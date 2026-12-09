import { expect, test, type Page } from '@playwright/test';

import { dragOnto } from './support/drag';
import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-30, managing a board's columns, through the web app: on one device, a project's board gets a new column (before
// its last one), a column renamed in its form, one dragged onto another's place and one moved by keyboard, and an empty
// one removed; the other device, whose board of the project is open, shows the same board once the changes sync. The
// server holds only ciphertext: no column's name is in what the device uploads. Adding is not offered at 8 columns
// (AF-01), removing not at 2 (AF-02), and a name that is empty or another column's is refused by its field (AF-03).

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };

/** Goes to the projects from the header, as the User does. */
async function openProjects(page: Page) {
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible();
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

function board(page: Page) {
  return page.getByRole('list', { name: 'Board', exact: true });
}

function column(page: Page, name: string) {
  return board(page).getByRole('listitem', { name, exact: true });
}

/** Expects the board's columns, first to last. */
async function expectColumns(page: Page, names: string[], options = {}) {
  await expect(board(page).getByRole('listitem')).toHaveCount(names.length, options);
  for (const [index, name] of names.entries()) {
    await expect(board(page).getByRole('listitem').nth(index)).toHaveAccessibleName(name, options);
  }
}

function newColumnForm(page: Page) {
  return page.getByRole('form', { name: 'New column' });
}

/** Opens New column, if it is not open, and submits `name`; the form may then say why not (AF-03). */
async function submitNewColumn(page: Page, name: string) {
  if ((await newColumnForm(page).count()) === 0) {
    await page.getByRole('button', { name: 'New column', exact: true }).click();
  }
  await newColumnForm(page).getByLabel('Name', { exact: true }).fill(name);
  await newColumnForm(page).getByRole('button', { name: 'Add column', exact: true }).click();
}

test('given two devices with a board open, when one adds, renames, drags, moves by keyboard and removes columns, then both show the same board (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createProject(a, 'Home', 'home');
  await openProjects(b);
  await b
    .getByRole('list', { name: 'Projects', exact: true })
    .getByRole('link', { name: 'Home', exact: true })
    .click(LIVE);
  await expectColumns(b, ['To do', 'Doing', 'Done']);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  const uploads = uploadsOf(a);

  // Act: a column added before Done, Doing renamed, Review dragged onto To do's place, then moved right by keyboard,
  // and In progress, empty, removed.
  await submitNewColumn(a, 'Review');
  await expectColumns(a, ['To do', 'Doing', 'Review', 'Done']);
  await expect(newColumnForm(a)).toHaveCount(0);
  await a.getByRole('button', { name: 'Rename column Doing', exact: true }).click();
  const rename = a.getByRole('form', { name: 'Rename column' });
  await rename.getByLabel('Name', { exact: true }).fill('In progress');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();
  await expectColumns(a, ['To do', 'In progress', 'Review', 'Done']);
  await dragOnto(column(a, 'Review').getByRole('heading', { name: 'Review', level: 2 }), column(a, 'To do'));
  await expectColumns(a, ['Review', 'To do', 'In progress', 'Done']);
  await a.getByRole('button', { name: 'Move Review right', exact: true }).focus();
  await a.keyboard.press('Enter');
  await expectColumns(a, ['To do', 'Review', 'In progress', 'Done']);
  await a.getByRole('button', { name: 'Remove column In progress', exact: true }).click();

  // Assert
  await expectColumns(a, ['To do', 'Review', 'Done']);
  await expectColumns(b, ['To do', 'Review', 'Done'], LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Review', 'In progress')).toBe(false);
  await bContext.close();
});

test('given a board, when a column is named empty or as another, added up to 8, and removed down to 2, then the names are refused by their field, adding stops at 8 and removing at 2 (AF-01 to AF-03)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createProject(page, 'Home', 'home');
  const name = newColumnForm(page).getByLabel('Name', { exact: true });

  // Act and assert: no name, and another column's in other letter case (AF-03).
  for (const [given, said] of [
    ['  ', 'A column needs a name.'],
    ['DOING', 'Another column of this board already has this name (names are compared ignoring case).'],
  ] as const) {
    await submitNewColumn(page, given);
    await expect(name).toHaveAccessibleDescription(said);
  }
  await page.getByRole('button', { name: 'Rename column Done', exact: true }).click();
  const rename = page.getByRole('form', { name: 'Rename column' });
  await rename.getByLabel('Name', { exact: true }).fill('to do');
  await rename.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(rename.getByLabel('Name', { exact: true })).toHaveAccessibleDescription(
    'Another column of this board already has this name (names are compared ignoring case).',
  );
  await rename.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Up to 8 columns, when New column is offered no more (AF-01).
  for (const added of ['One', 'Two', 'Three', 'Four', 'Five']) {
    await submitNewColumn(page, added);
    await expect(column(page, added)).toBeVisible();
  }
  await expectColumns(page, ['To do', 'Doing', 'One', 'Two', 'Three', 'Four', 'Five', 'Done']);
  await expect(page.getByRole('button', { name: 'New column', exact: true })).toHaveCount(0);

  // Down to 2 columns, when Remove is offered no more (AF-02).
  for (const removed of ['One', 'Two', 'Three', 'Four', 'Five', 'Doing']) {
    await page.getByRole('button', { name: `Remove column ${removed}`, exact: true }).click();
    await expect(column(page, removed)).toHaveCount(0);
  }
  await expectColumns(page, ['To do', 'Done']);
  await expect(page.getByRole('button', { name: /^Remove column/u })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New column', exact: true })).toBeVisible();
});
