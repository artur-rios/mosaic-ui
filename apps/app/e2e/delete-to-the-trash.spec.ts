import { expect, test, type Page } from '@playwright/test';

import {
  anyHolds,
  createNote,
  expectNoteText,
  fileTree,
  openNote,
  syncStatus,
  twoDevices,
  uploadsOf,
  write,
} from './support/notes';

// UC-50, deleting to the Trash, through the web app's notes area: the User deletes the open note, which is pinned and
// found by search, from its header, then a folder with a note in it from the file tree (AF-01), with no confirmation.
// Each leaves the tree, the search results and the Pinned section at once, the pin released, and leaves the account's
// other device, a second browser context, through sync. The server holds only ciphertext: no note's name or path is in
// what the devices upload. A change wins over a deletion: a note edited on a device offline while the other deletes it
// comes back on both once it reconnects, and the deleting device says which device edited it. The Trash itself, to
// list and restore, comes with UC-51.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };

function pinned(page: Page) {
  return page.getByRole('region', { name: 'Pinned', exact: true });
}

function searchBox(page: Page) {
  return page.getByRole('searchbox', { name: 'Search notes', exact: true });
}

function found(page: Page, text: string) {
  return page.getByRole('status').filter({ hasText: new RegExp(`^${text}$`, 'u') });
}

/** Searches the notes for `word`, waits for what is found, and clears the search again. */
async function expectSearch(page: Page, word: string, said: string) {
  await searchBox(page).fill(word);
  await expect(found(page, said)).toBeVisible();
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(fileTree(page)).toBeVisible();
}

test('given two devices, when a pinned note and a folder with a note are deleted, then they leave the tree, search and pins on both (main flow, AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createNote(a, 'Plan', 'the roadmap\n');
  await createNote(a, 'Idea', 'a harbour idea\n', 'Work');
  await createNote(a, 'Index', 'see [[Plan]] and [[Idea]]\n');
  await fileTree(a).getByRole('button', { name: 'Pin Plan.md', exact: true }).click();
  await expect(pinned(a).getByRole('button')).toHaveText(['Plan']);
  await expect(pinned(b).getByRole('button')).toHaveText(['Plan'], LIVE);
  await expect(fileTree(b).getByRole('button', { name: 'Idea', exact: true })).toBeVisible(LIVE);
  await expectSearch(a, 'roadmap', '1 note matches\\.');

  // Act: the open note deleted from its header, with no confirmation.
  await openNote(a, 'Plan');
  await a.locator('.note-header').getByRole('button', { name: 'Delete', exact: true }).click();

  // Assert
  await expect(fileTree(a).getByRole('status')).toHaveText('Moved “Plan.md” to the Trash.');
  await expect(a.getByRole('heading', { name: 'Plan', level: 2 })).toHaveCount(0);
  await expect(fileTree(a).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(0);
  await expect(pinned(a)).toHaveCount(0);
  await expect(a.getByRole('dialog')).toHaveCount(0);
  await expectSearch(a, 'roadmap', 'No notes match\\.');
  await expect(fileTree(b).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(0, LIVE);
  await expect(pinned(b)).toHaveCount(0, LIVE);
  await expectSearch(b, 'roadmap', 'No notes match\\.');

  // Act: a folder with a note in it deleted from the file tree (AF-01).
  await fileTree(a).getByRole('button', { name: 'Delete Work', exact: true }).click();

  // Assert
  await expect(fileTree(a).getByRole('status')).toHaveText('Moved the folder “Work” to the Trash with 1 file in it.');
  await expect(fileTree(a).getByRole('button', { name: 'Delete Work', exact: true })).toHaveCount(0);
  await expect(fileTree(a).getByRole('button', { name: 'Idea', exact: true })).toHaveCount(0);
  await expectSearch(a, 'harbour', 'No notes match\\.');
  await expect(fileTree(b).getByRole('button', { name: 'Idea', exact: true })).toHaveCount(0, LIVE);
  await expect(fileTree(b).getByRole('button', { name: 'Delete Work', exact: true })).toHaveCount(0, LIVE);
  await expectSearch(b, 'harbour', 'No notes match\\.');
  await expect(fileTree(b).getByRole('button', { name: 'Index', exact: true })).toBeVisible();
  expect(anyHolds(uploads, 'Plan', 'Idea', 'Work/', 'roadmap')).toBe(false);
  await bContext.close();
});

test('given a note edited on a device offline while deleted on the other, when it reconnects, then the edit wins: the note is back on both and the deleting device says who edited it', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'Plan', 'the plan\n');
  await openNote(b, 'Plan', LIVE.timeout);
  await expectNoteText(b, 'Plan', 'the plan\n', LIVE.timeout);
  await bContext.setOffline(true);
  await write(b, 'Plan', 'the plan, edited offline\n');
  await expect(syncStatus(b)).toContainText('Offline: 1 change waits to upload.', LIVE);
  await fileTree(a).getByRole('button', { name: 'Delete Plan.md', exact: true }).click();
  await expect(fileTree(a).getByText('Moved “Plan.md” to the Trash.', { exact: true })).toBeVisible();
  await expect(fileTree(a).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(0);
  await expect(syncStatus(a)).toContainText('Synced.');

  // Act
  await bContext.setOffline(false);

  // Assert
  await expect(
    fileTree(a).getByText(/^“Plan” came back from the Trash: .+ edited it after it was deleted\.$/u),
  ).toBeVisible(LIVE);
  await openNote(a, 'Plan', LIVE.timeout);
  await expectNoteText(a, 'Plan', 'the plan, edited offline\n', LIVE.timeout);
  await expectNoteText(b, 'Plan', 'the plan, edited offline\n');
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  await expect(fileTree(b).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(1);
  await bContext.close();
});
