import { expect, test, type Page } from '@playwright/test';

import { anyHolds, createNote, fileTree, oneDevice, openNotes, twoDevices, uploadsOf } from './support/notes';

// UC-51, restoring from the Trash, through the web app: a note and a folder with a note in it are deleted on one device
// (UC-50); the Trash, from the header, lists both on each device with their deletion date and the days left before the
// purge; one device restores the note and the other the folder, with no confirmation, and both come back on both
// devices, in the file tree and in search, through sync. The server holds only ciphertext: no note's name or text is in
// what the devices upload. A note made at a deleted one's path since makes it come back numbered (AF-01).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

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
