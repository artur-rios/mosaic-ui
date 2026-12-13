import { expect, test, type Locator, type Page } from '@playwright/test';

import { anyHolds, syncStatus, twoDevices, uploadsOf } from './support/notes';

// UC-69, reviewing and undoing an item's history, through the web app. On one device a task is created and renamed;
// its detail's History lists both changes, newest first, each with its device and its fields old → new (step 1). The
// rename is undone with the Undo button named for it, said done, and the old title is back on both devices (steps 2
// and 3); the undo is listed as undoing it. The other device renames the task again; undoing the first rename once more
// asks about the title changed since, with its value now and the one restored: Cancel keeps it, Restore anyway restores
// it (AF-01). The other device's entry opens its changes, each naming its item (FR-HI-03). Undoing the creation asks
// first, then puts the task in the Trash. Nothing depends on the day or the hour: no time is compared. The server holds
// only ciphertext.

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

async function createProject(page: Page, name: string, key: string) {
  await openProjects(page);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const form = page.getByRole('form', { name: 'New project' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  await expect(form.getByLabel('Key', { exact: true })).toHaveValue(key);
  await form.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${key}$`, 'u'));
}

function card(page: Page, title: string): Locator {
  return page.getByRole('article', { name: title, exact: true });
}

/** Opens the task `title` from its card: its detail, once its fields are read; named by a title the journey changes. */
async function openTask(page: Page, title: string): Promise<Locator> {
  await card(page, title).getByRole('button', { name: title, exact: true }).click(LIVE);
  const detail = page.getByRole('dialog', { name: /^Task(?: |$)/u });
  await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(title);
  return detail;
}

/** Gives the task open in `detail` the title `title`, saved. */
async function rename(detail: Locator, title: string) {
  await detail.getByLabel('Title', { exact: true }).fill(title);
  await detail.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(detail.getByRole('status')).toHaveText('Saved.');
}

/** Opens the history of the task open in `detail`, titled `title`: the panel, once its entries are read. */
async function openHistory(page: Page, detail: Locator, title: string): Promise<Locator> {
  await detail.getByRole('button', { name: `History of ${title}`, exact: true }).click();
  const panel = page.getByRole('dialog', { name: `History of “${title}”`, exact: true });
  await expect(entriesOf(panel).first()).toBeVisible(LIVE);
  return panel;
}

/** The entries `panel` lists, newest first. */
function entriesOf(panel: Locator): Locator {
  return panel.getByRole('list', { name: 'Changes, newest first', exact: true }).locator('.history-entry');
}

/** The entry of `panel` that changed the title from `from` to `to`. */
function renameEntry(panel: Locator, from: string, to: string): Locator {
  return entriesOf(panel).filter({ hasText: `Title: ${from} → ${to}` });
}

test('given a task renamed on one device and again on the other, when its history is read and its changes undone, then each undo shows on both devices; a title changed since is asked about (main flow, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createProject(a, 'Home', 'home');
  await a.getByRole('button', { name: 'New task', exact: true }).click();
  const form = a.getByRole('form', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill('Paint');
  await form.getByRole('button', { name: 'Create task', exact: true }).click();
  await expect(card(a, 'Paint')).toBeVisible();
  const detail = await openTask(a, 'Paint');
  await rename(detail, 'Paint the hall');
  await openBoard(b, 'Home');
  await expect(card(b, 'Paint the hall')).toBeVisible(LIVE);

  // Act: the history read (step 1).
  const panel = await openHistory(a, detail, 'Paint the hall');

  // Assert
  await expect(entriesOf(panel)).toHaveCount(2);
  await expect(entriesOf(panel).nth(0)).toContainText('Changed by');
  await expect(entriesOf(panel).nth(0)).toContainText('(this device)');
  await expect(entriesOf(panel).nth(0).getByRole('list', { name: 'Fields changed' })).toHaveText(
    'Title: Paint → Paint the hall',
  );
  await expect(entriesOf(panel).nth(1)).toContainText('Created by');
  await expect(entriesOf(panel).nth(1)).toContainText('Title: none → Paint');

  // Act: the rename undone (steps 2 and 3).
  await renameEntry(panel, 'Paint', 'Paint the hall')
    .getByRole('button', { name: /^Undo Changed Title by /u })
    .click();

  // Assert
  await expect(panel.getByRole('status')).toHaveText(/^Undid “Changed Title by /u);
  await expect(entriesOf(panel)).toHaveCount(3);
  await expect(entriesOf(panel).nth(0)).toContainText('Undoes “Changed Title by');
  await expect(entriesOf(panel).nth(0)).toContainText('Title: Paint the hall → Paint');
  await expect(renameEntry(panel, 'Paint', 'Paint the hall')).toContainText('Undone by');
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(detail.getByLabel('Title', { exact: true })).toHaveValue('Paint');
  await detail.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card(a, 'Paint')).toBeVisible();
  await expect(card(b, 'Paint')).toBeVisible(LIVE);

  // Arrange: the other device renames it again.
  const other = await openTask(b, 'Paint');
  await rename(other, 'Paint the walls');
  await other.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card(a, 'Paint the walls')).toBeVisible(LIVE);

  // Act: the first rename undone again, which the other device's rename changed since (AF-01).
  const walls = await openTask(a, 'Paint the walls');
  const again = await openHistory(a, walls, 'Paint the walls');
  await expect(entriesOf(again)).toHaveCount(4);
  const first = renameEntry(again, 'Paint', 'Paint the hall');
  await first.getByRole('button', { name: /^Undo Changed Title by /u }).click();
  const question = a.getByRole('alertdialog', { name: 'Changed since this change', exact: true });

  // Assert
  await expect(question.getByRole('row', { name: 'Title Paint the walls Paint', exact: true })).toBeVisible();
  await question.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(question).toHaveCount(0);
  await expect(card(a, 'Paint the walls')).toBeVisible();
  await first.getByRole('button', { name: /^Undo Changed Title by /u }).click();
  await question.getByRole('button', { name: 'Restore anyway', exact: true }).click();
  await expect(again.getByRole('status')).toHaveText(/^Undid “Changed Title by /u);
  await expect(card(a, 'Paint')).toBeVisible();
  await expect(card(b, 'Paint')).toBeVisible(LIVE);

  // Act: the other device's changes, from its entry (FR-HI-03).
  const fromOther = entriesOf(again).filter({ hasText: 'Title: Paint → Paint the walls' });
  await fromOther.getByRole('button', { name: /: changes by this device$/u }).click();
  const changes = a.getByRole('dialog', { name: /^Changes by /u });

  // Assert
  await expect(entriesOf(changes)).toHaveCount(1, LIVE);
  await expect(entriesOf(changes).nth(0)).toContainText('Changed Task “Paint”');
  await expect(entriesOf(changes).nth(0)).toContainText('Title: Paint → Paint the walls');
  await changes.getByRole('button', { name: 'Close', exact: true }).click();

  // Act: the creation undone, once confirmed.
  await expect(walls.getByLabel('Title', { exact: true })).toHaveValue('Paint');
  const history = await openHistory(a, walls, 'Paint');
  await entriesOf(history)
    .filter({ hasText: 'Created by' })
    .getByRole('button', { name: /^Undo Created by /u })
    .click();
  const confirm = a.getByRole('alertdialog', { name: 'Undoing this change deletes the task “Paint”', exact: true });
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();

  // Assert
  await expect(history.getByRole('status')).toHaveText(/^Undid “Created by /u);
  await expect(entriesOf(history).nth(0)).toContainText('Trash: Out of the Trash → In the Trash');
  await history.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(walls).toContainText('This task is no longer there');
  await walls.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(card(a, 'Paint')).toHaveCount(0);
  await expect(card(b, 'Paint')).toHaveCount(0, LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  expect(anyHolds(uploads, 'Paint the hall', 'Paint the walls')).toBe(false);
});
