import { expect, test, type Locator, type Page } from '@playwright/test';

import { dragOnto } from './support/drag';
import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-34, moving a work item across columns, through the web app: on one device a task's card is dragged into the
// board's last column, which makes it done, and the other device shows it there, done; on the other, it is moved back
// with the keyboard alone, from its focused card, which reopens it on both (FR-TK-10 to FR-TK-12). A column moved to the
// end makes its tasks done, as which column is last changed (UC-30 AF-04), on both devices. The server holds only
// ciphertext: the task's title is in none of what the devices upload.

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

function board(page: Page): Locator {
  return page.getByRole('list', { name: 'Board', exact: true });
}

function column(page: Page, name: string): Locator {
  return board(page).getByRole('listitem', { name, exact: true });
}

/** The cards in the column `name` of the board open. */
function cardsIn(page: Page, name: string): Locator {
  return column(page, name).getByRole('article');
}

/** Expects the board's columns, first to last. */
async function expectColumns(page: Page, names: string[], options = {}) {
  const columns = board(page).locator(':scope > li');
  await expect(columns).toHaveCount(names.length, options);
  for (const [index, name] of names.entries()) {
    await expect(columns.nth(index)).toHaveAccessibleName(name, options);
  }
}

const TITLE = 'Paint the hall';

function doneBox(page: Page): Locator {
  return page.getByRole('checkbox', { name: `Done: ${TITLE}`, exact: true });
}

test('given two devices with a board open, when a card is dragged into the last column, moved back by keyboard and its column made last, then both show it done, open, then done (main flow, UC-30 AF-04)', async ({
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
  await expect(cardsIn(a, 'To do')).toHaveText([new RegExp(`^${TITLE}`, 'u')]);
  await openBoard(b, 'Home');
  await expect(cardsIn(b, 'To do')).toHaveText([new RegExp(`^${TITLE}`, 'u')], LIVE);

  // Act: dragged by its card onto Done, the last column.
  await dragOnto(a.getByRole('article', { name: TITLE, exact: true }), column(a, 'Done'), {
    sourcePosition: { x: 3, y: 3 },
  });

  // Assert: done on both devices.
  await expect(cardsIn(a, 'Done')).toHaveCount(1);
  await expect(
    a.getByRole('status').filter({ hasText: `Moved “${TITLE}” to Done, 1 of 1. It is done.` }),
  ).toBeVisible();
  await expect(doneBox(a)).toBeChecked();
  await expect(cardsIn(b, 'Done')).toHaveCount(1, LIVE);
  await expect(doneBox(b)).toBeChecked(LIVE);
  await expect(cardsIn(b, 'To do')).toHaveCount(0);

  // Act: on the other device, moved left by keyboard alone, from its focused card.
  await b.getByRole('article', { name: TITLE, exact: true }).getByRole('button', { name: TITLE, exact: true }).focus();
  await b.keyboard.press('Alt+ArrowLeft');

  // Assert: open again in Doing on both, the focus kept on its card.
  await expect(cardsIn(b, 'Doing')).toHaveCount(1);
  await expect(
    b.getByRole('status').filter({ hasText: `Moved “${TITLE}” to Doing, 1 of 1. It is open again.` }),
  ).toBeVisible();
  await expect(b.getByRole('button', { name: TITLE, exact: true })).toBeFocused();
  await expect(doneBox(b)).not.toBeChecked();
  await expect(cardsIn(a, 'Doing')).toHaveCount(1, LIVE);
  await expect(doneBox(a)).not.toBeChecked(LIVE);

  // Act: Doing moved to the end, by keyboard, on the first device: it is the last column now (UC-30 AF-04).
  await a.getByRole('button', { name: 'Move Doing right', exact: true }).focus();
  await a.keyboard.press('Enter');

  // Assert: the task in Doing is done on both devices.
  await expectColumns(a, ['To do', 'Done', 'Doing']);
  await expect(doneBox(a)).toBeChecked();
  await expectColumns(b, ['To do', 'Done', 'Doing'], LIVE);
  await expect(doneBox(b)).toBeChecked(LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  expect(uploads.some((sent) => anyHolds(sent, TITLE))).toBe(false);
  await bContext.close();
});
