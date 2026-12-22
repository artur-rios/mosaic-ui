import { expect, test, type Locator, type Page } from '@playwright/test';

import { dragOnto } from './support/drag';
import { anyHolds, oneDevice, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-63, closing and reopening an issue, through the web app. On one device an issue's detail closes it as not planned,
// to the end of the last column, and the other device shows it closed so; there its reason is changed to completed,
// which the first shows, and its card reopens it, to the first column, open on both and still #1 (steps 1 to 3, AF-01).
// On one device, a card dragged into the last column is closed as completed, moved out of it by the keys it is open
// again where it lands, and a column moved to the end closes its issues as completed (AF-01, AF-02, UC-30 AF-04). One
// device reopens an issue offline while the other changes its reason; back online, it is open on both. Nothing depends
// on the day or the hour: no dates are set. The server holds only ciphertext.

test.use({ serviceWorkers: 'block' });

const LIVE = { timeout: 15_000 };
const TITLE = 'Fix the login';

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

/** Creates the issue project Mosaic app with the key `app` from the projects, and opens its board. */
async function createIssueProject(page: Page) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByRole('radio', { name: 'Issue project', exact: true }).check();
  await form.getByLabel('Name', { exact: true }).fill('Mosaic app');
  // The key suggested from the name comes a moment later: typed before it lands, it would be written over.
  const field = form.getByLabel('Key', { exact: true });
  await expect(field).toHaveValue('mosaic-app');
  await field.fill('app');
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/app$/u);
}

/** Creates the issue TITLE from the issue board open, and waits for its first sync to number it #1. */
async function createIssue(page: Page) {
  await page.getByRole('button', { name: 'New issue', exact: true }).click();
  const form = page.getByRole('form', { name: 'New issue' });
  await form.getByLabel('Title', { exact: true }).fill(TITLE);
  await form.getByRole('button', { name: 'Create issue', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(card(page)).toContainText('#1', LIVE);
}

function column(page: Page, name: string): Locator {
  return page.getByRole('list', { name: 'Board', exact: true }).getByRole('listitem', { name, exact: true });
}

function cardsIn(page: Page, name: string): Locator {
  return column(page, name).getByRole('article');
}

function card(page: Page): Locator {
  return page.getByRole('article', { name: TITLE, exact: true });
}

/** Opens the issue from its card: its detail, the screen's one dialog. */
async function openIssue(page: Page): Promise<Locator> {
  await card(page).getByRole('button', { name: TITLE, exact: true }).click();
  const detail = page.getByRole('dialog', { name: `Task ${TITLE}`, exact: true });
  await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(TITLE);
  return detail;
}

function stateIn(detail: Locator): Locator {
  return detail.getByRole('region', { name: 'State', exact: true });
}

/** What the board said of the last move: its status. */
function said(page: Page, text: string): Locator {
  return page.getByRole('status').filter({ hasText: text });
}

test('given two devices, when one closes an issue as not planned, the other changes its reason and reopens it from its card, then each shows every change (main flow, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createIssueProject(a);
  await createIssue(a);
  await openBoard(b, 'Mosaic app');
  await expect(card(b)).toContainText('#1', LIVE);
  await expect(card(b)).toContainText('Open');

  // Act: closed as not planned from its detail (steps 1 and 2).
  const detail = await openIssue(a);
  await expect(stateIn(detail)).toContainText('Open');
  await stateIn(detail).getByRole('button', { name: 'Close as not planned', exact: true }).click();

  // Assert: in the last column, closed so, on both devices.
  await expect(stateIn(detail)).toContainText('Closed — not planned');
  await expect(detail).toContainText('In Mosaic app, column Closed.');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(cardsIn(a, 'Closed')).toHaveCount(1);
  await expect(cardsIn(b, 'Closed')).toHaveCount(1, LIVE);
  await expect(card(b)).toContainText('Closed — not planned');

  // Act: its reason changed on the other device, without a move (AF-01).
  const elsewhere = await openIssue(b);
  await stateIn(elsewhere).getByRole('button', { name: 'Change the reason to completed', exact: true }).click();
  await expect(stateIn(elsewhere)).toContainText('Closed — completed');
  await elsewhere.getByRole('button', { name: 'Close', exact: true }).click();

  // Assert
  await expect(card(a)).toContainText('Closed — completed', LIVE);
  await expect(cardsIn(a, 'Closed')).toHaveCount(1);

  // Act: reopened from its card (step 3).
  await card(b)
    .getByRole('button', { name: `Reopen “${TITLE}”`, exact: true })
    .click();

  // Assert: open in the first column on both, still #1.
  await expect(cardsIn(b, 'To do')).toHaveCount(1);
  await expect(said(b, `Moved “${TITLE}” to To do, 1 of 1. It is open again.`)).toBeVisible();
  await expect(cardsIn(a, 'To do')).toHaveCount(1, LIVE);
  await expect(card(a)).toContainText('Open');
  await expect(card(a)).toContainText('#1');
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, TITLE)).toBe(false);
  await bContext.close();
});

test('given an issue, when its card is dragged into the last column, moved out by the keys, and its column moved to the end, then it closes as completed, reopens there, and closes again (AF-01, AF-02)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createIssueProject(page);
  await createIssue(page);

  // Act: dragged onto Closed, the last column.
  await dragOnto(card(page), column(page, 'Closed'), { sourcePosition: { x: 3, y: 3 } });

  // Assert: closed as completed.
  await expect(cardsIn(page, 'Closed')).toHaveCount(1);
  await expect(said(page, `Moved “${TITLE}” to Closed, 1 of 1. It is closed as completed.`)).toBeVisible();
  await expect(card(page)).toContainText('Closed — completed');

  // Act: moved left by the keys alone, from its focused card.
  await card(page).getByRole('button', { name: TITLE, exact: true }).focus();
  await page.keyboard.press('Alt+ArrowLeft');

  // Assert: open in Doing.
  await expect(cardsIn(page, 'Doing')).toHaveCount(1);
  await expect(said(page, `Moved “${TITLE}” to Doing, 1 of 1. It is open again.`)).toBeVisible();
  await expect(card(page)).toContainText('Open');

  // Act: Doing moved to the end: the last column now (UC-30 AF-04).
  await page.getByRole('button', { name: 'Move Doing right', exact: true }).click();

  // Assert
  const columns = page.getByRole('list', { name: 'Board', exact: true }).locator(':scope > li');
  await expect(columns).toHaveCount(3);
  for (const [index, name] of ['To do', 'Closed', 'Doing'].entries()) {
    await expect(columns.nth(index)).toHaveAccessibleName(name);
  }
  await expect(card(page)).toContainText('Closed — completed');
  await expect(card(page).getByRole('button', { name: `Reopen “${TITLE}”`, exact: true })).toBeVisible();
});

test('given one device offline, when it reopens a closed issue while the other changes its reason, then back online it is open in the first column on both', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createIssueProject(a);
  await createIssue(a);
  await card(a)
    .getByRole('button', { name: `Close “${TITLE}” as completed`, exact: true })
    .click();
  await expect(cardsIn(a, 'Closed')).toHaveCount(1);
  await openBoard(b, 'Mosaic app');
  await expect(card(b)).toContainText('Closed — completed', LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await page.context().setOffline(true);

  // Act: reopened offline.
  await card(a)
    .getByRole('button', { name: `Reopen “${TITLE}”`, exact: true })
    .click();
  await expect(cardsIn(a, 'To do')).toHaveCount(1);
  await expect(syncStatus(a)).toContainText('Offline', LIVE);
  await expect(card(b)).toContainText('Closed — completed');

  // Act: meanwhile, the other device changes its reason.
  const elsewhere = await openIssue(b);
  await stateIn(elsewhere).getByRole('button', { name: 'Change the reason to not planned', exact: true }).click();
  await expect(stateIn(elsewhere)).toContainText('Closed — not planned');
  await elsewhere.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);

  // Act: back online.
  await page.context().setOffline(false);

  // Assert: open in To do on both.
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(cardsIn(b, 'To do')).toHaveCount(1, LIVE);
  for (const device of [a, b]) {
    await expect(cardsIn(device, 'Closed')).toHaveCount(0, LIVE);
    await expect(card(device)).toContainText('Open');
    await expect(card(device)).toContainText('#1');
  }
  await bContext.close();
});
