import { expect, test, type Page } from '@playwright/test';

import { anyHolds, createNote, fileTree, oneDevice, openNotes, twoDevices, uploadsOf } from './support/notes';

// UC-51, restoring from the Trash, through the web app: a note and a folder with a note in it are deleted on one device
// (UC-50); the Trash, from the header, lists both on each device with their deletion date and the days left before the
// purge; one device restores the note and the other the folder, with no confirmation, and both come back on both
// devices, in the file tree and in search, through sync. The server holds only ciphertext: no note's name or text is in
// what the devices upload. A note made at a deleted one's path since makes it come back numbered (AF-01). An issue whose
// issue project is in the Trash brings that project back with it, keeping its number (AF-04); one whose project is gone
// for good goes into the issue project the User picks, numbered there by its sync (AF-05): never into the Inbox.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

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

function card(page: Page, title: string) {
  return page.getByRole('article', { name: title, exact: true });
}

/** Deletes the issue `title` from its card's detail, then the open board's project `name`, both to the Trash. */
async function deleteIssueAndProject(page: Page, title: string, name: string) {
  await card(page, title).getByRole('button', { name: title, exact: true }).click();
  const detail = page.getByRole('dialog', { name: `Task ${title}`, exact: true });
  await detail.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(detail).toHaveCount(0);
  await expect(card(page, title)).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const question = page.getByRole('alertdialog', { name: `Delete the project “${name}”?`, exact: true });
  await question.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(question).toHaveCount(0);
}

/** Goes to the Trash from the header, as the User does. */
async function openTrash(page: Page) {
  await page.getByRole('link', { name: 'Trash', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Trash', level: 1 })).toBeVisible();
}

function trashed(page: Page, path: string) {
  return page.getByRole('list', { name: 'Trash', exact: true }).getByRole('listitem', { name: path, exact: true });
}

function searchBox(page: Page) {
  return page.getByRole('searchbox', { name: 'Search notes', exact: true });
}

/** Searches the notes for `word`, waits for what is found, and clears the search again. */
async function expectSearch(page: Page, word: string, said: string) {
  await searchBox(page).fill(word);
  await expect(page.getByRole('status').filter({ hasText: new RegExp(`^${said}$`, 'u') })).toBeVisible(LIVE);
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(fileTree(page)).toBeVisible();
}

const DELETED = /Deleted [A-Z][a-z]+ \d{1,2}, \d{4} · (?:30|29) days left/u;

test('given a note and a folder deleted, when each is restored from the Trash on a different device, then both are back in the tree and search on both (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  const bUploads = uploadsOf(b);
  await createNote(a, 'Plan', 'the roadmap\n');
  await createNote(a, 'Idea', 'a harbour idea\n', 'Work');
  await expect(fileTree(b).getByRole('button', { name: 'Idea', exact: true })).toBeVisible(LIVE);
  await fileTree(a).getByRole('button', { name: 'Delete Plan.md', exact: true }).click();
  await expect(fileTree(a).getByRole('status')).toHaveText('Moved “Plan.md” to the Trash.');
  await fileTree(a).getByRole('button', { name: 'Delete Work', exact: true }).click();
  await expect(fileTree(a).getByRole('status')).toHaveText('Moved the folder “Work” to the Trash with 1 file in it.');
  await expect(fileTree(b).getByRole('button', { name: 'Idea', exact: true })).toHaveCount(0, LIVE);
  await expect(fileTree(b).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(0, LIVE);

  // Act: the Trash on each device.
  await openTrash(a);
  await openTrash(b);

  // Assert
  for (const device of [a, b]) {
    await expect(trashed(device, 'Work')).toContainText('Folder with 1 file', LIVE);
    await expect(trashed(device, 'Work')).toContainText(DELETED);
    await expect(trashed(device, 'Plan.md')).toContainText('Note');
    await expect(trashed(device, 'Plan.md')).toContainText(DELETED);
    await expect(device.getByRole('list', { name: 'Trash', exact: true }).getByRole('listitem')).toHaveCount(2);
  }

  // Act: the note restored on one device, the folder on the other, with no confirmation.
  await trashed(a, 'Plan.md').getByRole('button', { name: 'Restore Plan.md', exact: true }).click();
  await expect(a.getByRole('status').filter({ hasText: 'Restored “Plan.md”.' })).toBeVisible();
  await expect(trashed(b, 'Plan.md')).toHaveCount(0, LIVE);
  await trashed(b, 'Work').getByRole('button', { name: 'Restore Work', exact: true }).click();

  // Assert
  await expect(
    b.getByRole('status').filter({ hasText: 'Restored the folder “Work” with 1 file in it.' }),
  ).toBeVisible();
  await expect(a.getByRole('dialog')).toHaveCount(0);
  for (const device of [a, b]) {
    await expect(device.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);
  }
  for (const device of [a, b]) {
    await openNotes(device);
    await expect(fileTree(device).getByRole('button', { name: 'Plan', exact: true })).toBeVisible(LIVE);
    await expect(fileTree(device).getByRole('button', { name: 'Idea', exact: true })).toBeVisible(LIVE);
    await expectSearch(device, 'harbour', '1 note matches\\.');
    await expectSearch(device, 'roadmap', '1 note matches\\.');
  }
  expect(anyHolds([...uploads, ...bUploads], 'Plan', 'Idea', 'Work/', 'roadmap', 'harbour')).toBe(false);
  await bContext.close();
});

test('given a note deleted and another made with its name since, when it is restored, then it comes back with a numbered name, and the Trash says so (AF-01)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createNote(page, 'Plan', 'the old plan\n');
  await fileTree(page).getByRole('button', { name: 'Delete Plan.md', exact: true }).click();
  await expect(fileTree(page).getByRole('status')).toHaveText('Moved “Plan.md” to the Trash.');
  await createNote(page, 'Plan', 'the new plan\n');
  await openTrash(page);

  // Act
  await trashed(page, 'Plan.md').getByRole('button', { name: 'Restore Plan.md', exact: true }).click();

  // Assert
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Restored “Plan.md” as “Plan 1.md”: a file named “Plan.md” is there now.' }),
  ).toBeVisible();
  await expect(page.getByText('The Trash is empty.', { exact: true })).toBeVisible();
  await openNotes(page);
  await expect(fileTree(page).getByRole('button', { name: 'Plan 1', exact: true })).toBeVisible();
  await expect(fileTree(page).getByRole('button', { name: 'Plan', exact: true })).toBeVisible();
  await expectSearch(page, 'old', '1 note matches\\.');
});

test('given an issue deleted, then its issue project, when it is restored, then the project comes back with it; its project gone for good, it goes into the issue project picked, numbered there (AF-04, AF-05)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createIssueProject(page, 'Mosaic web', 'web');
  await createIssueProject(page, 'Mosaic app', 'app');
  await page.getByRole('button', { name: 'New issue', exact: true }).click();
  const form = page.getByRole('form', { name: 'New issue' });
  await form.getByLabel('Title', { exact: true }).fill('Fix the login');
  await form.getByRole('button', { name: 'Create issue', exact: true }).click();
  await expect(card(page, 'Fix the login')).toContainText('#1', LIVE);
  await deleteIssueAndProject(page, 'Fix the login', 'Mosaic app');
  await openTrash(page);
  const entry = trashed(page, 'Fix the login');
  await expect(entry).toContainText('Issue in Mosaic app (app), restored with its project');

  // Act: its project in the Trash (AF-04).
  await entry.getByRole('button', { name: 'Restore Fix the login', exact: true }).click();

  // Assert: the project is back with it, and the issue is #1 there.
  await expect(
    page.getByRole('status').filter({
      hasText: 'Restored the issue “Fix the login” to Mosaic app, column To do, with its project from the Trash.',
    }),
  ).toBeVisible();
  await expect(trashed(page, 'Mosaic app')).toHaveCount(0);
  await openBoard(page, 'Mosaic app');
  await expect(card(page, 'Fix the login')).toContainText('#1');

  // Act: deleted again, its project deleted for good this time (AF-05).
  await deleteIssueAndProject(page, 'Fix the login', 'Mosaic app');
  await openTrash(page);
  await trashed(page, 'Mosaic app').getByRole('button', { name: 'Delete Mosaic app permanently', exact: true }).click();
  await page
    .getByRole('alertdialog', { name: 'Delete the project “Mosaic app” permanently?', exact: true })
    .getByRole('button', { name: 'Delete permanently', exact: true })
    .click();
  await expect(trashed(page, 'Mosaic app')).toHaveCount(0);
  await expect(entry).toContainText('its issue project gone: restored into an issue project you pick');
  await entry.getByRole('button', { name: 'Restore Fix the login', exact: true }).click();
  const pick = page.getByRole('dialog', { name: 'Restore “Fix the login” into an issue project', exact: true });
  const choice = pick.getByRole('combobox', { name: 'Issue project', exact: true });
  await expect(choice.getByRole('option')).toHaveText(['Mosaic web (web)']);
  await pick.getByRole('button', { name: 'Restore', exact: true }).click();

  // Assert: it is at the end of Mosaic web's first column, numbered there by its sync.
  await expect(pick).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({
      hasText:
        'Restored the issue “Fix the login” to Mosaic web, column To do: its issue project is gone, so it is a draft there until the next sync numbers it.',
    }),
  ).toBeVisible();
  await expect(trashed(page, 'Fix the login')).toHaveCount(0);
  await openBoard(page, 'Mosaic web');
  await expect(card(page, 'Fix the login')).toContainText('#1', LIVE);
});
