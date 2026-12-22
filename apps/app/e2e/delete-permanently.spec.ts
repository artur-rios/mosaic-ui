import { expect, test, type Page } from '@playwright/test';

import {
  anyHolds,
  createNote,
  expectNoteText,
  fileTree,
  oneDevice,
  openNote,
  openNotes,
  syncStatus,
  twoDevices,
  uploadsOf,
  write,
} from './support/notes';

// UC-52, deleting permanently, through the web app: a note deleted to the Trash (UC-50) is deleted permanently from the
// Trash on one device, once the User confirms, and is gone from the Trash of both devices through sync; emptying the
// Trash, confirmed too, deletes every entry. Offline, the entry leaves the Trash at once and the deletion waits among
// the changes the sync status counts, then runs once the connection returns, and the other device's Trash follows
// (AF-01). A note edited on a device offline while the other deletes it permanently is kept as a new note once that
// device reconnects (FR-SY-27): it stays open there, says it came back, and the other device has it again. The server
// never sees a note's name or text.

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

/** Deletes the note `name` to the Trash from the file tree (UC-50). */
async function deleteToTrash(page: Page, name: string) {
  await fileTree(page)
    .getByRole('button', { name: `Delete ${name}.md`, exact: true })
    .click();
  await expect(fileTree(page).getByRole('status')).toHaveText(`Moved “${name}.md” to the Trash.`);
}

/** Deletes the entry at `path` permanently, answering the question the Trash asks first. */
async function deletePermanently(page: Page, path: string) {
  await trashed(page, path)
    .getByRole('button', { name: `Delete ${path} permanently`, exact: true })
    .click();
  const dialog = page.getByRole('alertdialog', { name: `Delete “${path}” permanently?`, exact: true });
  await expect(dialog).toContainText('It is deleted from every device, and cannot be restored.');
  await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(dialog).toHaveCount(0);
}

test('given a note in the Trash of two devices, when one deletes it permanently and confirms, then it is gone from the Trash of both (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(a);
  await createNote(a, 'Plan', 'the roadmap\n');
  await createNote(a, 'Kept', 'kept\n');
  await deleteToTrash(a, 'Plan');
  await openTrash(a);
  await openTrash(b);
  await expect(trashed(b, 'Plan.md')).toBeVisible(LIVE);

  // Act: asked first, and Cancel deletes nothing.
  await trashed(a, 'Plan.md').getByRole('button', { name: 'Delete Plan.md permanently', exact: true }).click();
  await a.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(trashed(a, 'Plan.md')).toBeVisible();
  await deletePermanently(a, 'Plan.md');

  // Assert
  await expect(a.getByRole('status').filter({ hasText: 'Deleted “Plan.md” permanently.' })).toBeVisible();
  for (const device of [a, b]) {
    await expect(device.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);
  }
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await openNotes(b);
  await expect(fileTree(b).getByRole('button', { name: 'Kept', exact: true })).toBeVisible(LIVE);
  await expect(fileTree(b).getByRole('button', { name: 'Plan', exact: true })).toHaveCount(0);
  expect(anyHolds(uploads, 'Plan', 'roadmap')).toBe(false);
  await bContext.close();
});

test('given notes and a folder in the Trash, when the Trash is emptied and confirmed, then it is empty, and stays so once read again from the server', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createNote(page, 'Plan', 'the plan\n');
  await createNote(page, 'Idea', 'an idea\n', 'Work');
  await deleteToTrash(page, 'Plan');
  await fileTree(page).getByRole('button', { name: 'Delete Work', exact: true }).click();
  await expect(fileTree(page).getByRole('status')).toHaveText(
    'Moved the folder “Work” to the Trash with 1 file in it.',
  );
  await openTrash(page);
  await expect(page.getByRole('list', { name: 'Trash', exact: true }).getByRole('listitem')).toHaveCount(2);

  // Act
  await page.getByRole('button', { name: 'Empty the Trash', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Empty the Trash?', exact: true });
  await expect(dialog).toContainText('The 2 items in it are deleted from every device, and cannot be restored.');
  await dialog.getByRole('button', { name: 'Empty the Trash', exact: true }).click();

  // Assert
  await expect(
    page.getByRole('status').filter({ hasText: 'Emptied the Trash: 2 items deleted permanently.' }),
  ).toBeVisible();
  await expect(page.getByText('The Trash is empty.', { exact: true })).toBeVisible();
  await expect(syncStatus(page)).toContainText('Synced.', LIVE);
  await page.reload();
  await openTrash(page);
  await expect(page.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);
});

test('given a device offline, when it deletes a note permanently, then the entry leaves its Trash at once, the deletion waits, and runs once it is back online (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'Plan', 'the plan\n');
  await deleteToTrash(a, 'Plan');
  await openTrash(a);
  await openTrash(b);
  await expect(trashed(b, 'Plan.md')).toBeVisible(LIVE);
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await a.context().setOffline(true);

  // Act
  await deletePermanently(a, 'Plan.md');

  // Assert: gone here at once, waiting; the other device still holds it.
  await expect(a.getByText('The Trash is empty.', { exact: true })).toBeVisible();
  await expect(syncStatus(a)).toContainText('Offline: 1 change waits to upload.', LIVE);
  await expect(trashed(b, 'Plan.md')).toBeVisible();

  // Act: back online.
  await a.context().setOffline(false);

  // Assert
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);
  await expect(b.getByText('The Trash is empty.', { exact: true })).toBeVisible(LIVE);
  await bContext.close();
});

test('given a note edited on a device offline while the other deletes it permanently, when it reconnects, then the edit is kept as a new note, still open, on both devices', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  const uploads = uploadsOf(b);
  await createNote(a, 'Plan', 'the plan\n');
  await openNote(b, 'Plan', LIVE.timeout);
  await expectNoteText(b, 'Plan', 'the plan\n', LIVE.timeout);
  await bContext.setOffline(true);
  await write(b, 'Plan', 'the plan, edited offline\n');
  await expect(syncStatus(b)).toContainText('Offline: 1 change waits to upload.', LIVE);
  await deleteToTrash(a, 'Plan');
  await openTrash(a);
  await deletePermanently(a, 'Plan.md');
  await expect(a.getByText('The Trash is empty.', { exact: true })).toBeVisible();
  await expect(syncStatus(a)).toContainText('Synced.', LIVE);

  // Act
  await bContext.setOffline(false);

  // Assert
  await expect(
    fileTree(b).getByText('“Plan” came back: you changed it after it was deleted.', { exact: true }),
  ).toBeVisible(LIVE);
  await expectNoteText(b, 'Plan', 'the plan, edited offline\n');
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);
  await openNotes(a);
  await openNote(a, 'Plan', LIVE.timeout);
  await expectNoteText(a, 'Plan', 'the plan, edited offline\n', LIVE.timeout);
  await openTrash(a);
  await expect(a.getByText('The Trash is empty.', { exact: true })).toBeVisible();
  expect(anyHolds(uploads, 'Plan', 'edited offline')).toBe(false);
  await bContext.close();
});
