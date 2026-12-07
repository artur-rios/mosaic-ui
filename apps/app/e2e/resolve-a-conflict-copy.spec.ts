import { expect, test, type Page } from '@playwright/test';

import {
  createNote,
  editorOf,
  expectNoteText,
  fileTree,
  openNote,
  syncStatus,
  twoDevices,
  write,
} from './support/notes';

// UC-16, resolving a conflict copy, through the web app, mosaic-api and the fake Heimdall: two browser contexts are two
// devices of one account. Both change the same line of a note while one is offline; once it reconnects, the device
// whose upload was stale keeps its own version in the note and writes the other's beside it as a conflict copy, which
// both devices then hold (FR-SY-05). The note is marked in the tree and when open (step 2); its copy opens side by side
// with it, the note still editable (step 3, FR-SY-19); and deleting the copy sends it to the Trash, the mark going on
// both devices (step 4).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };
const COPY = /^List \(conflict copy from .+, \d{4}-\d{2}-\d{2}\)$/u;

function conflictMarks(page: Page) {
  return fileTree(page).getByTitle('Has a conflict copy beside it');
}

function copyInTree(page: Page) {
  return fileTree(page).getByRole('button', { name: COPY });
}

test('given the same line changed on two devices, when they sync, then a copy appears on both, opens side by side, and deleting it clears the mark on both (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'List', 'milk\nbread\n');
  await openNote(b, 'List', LIVE.timeout);
  await expectNoteText(b, 'List', 'milk\nbread\n', LIVE.timeout);
  await bContext.setOffline(true);
  await write(b, 'List', 'milk\nrye bread\n');
  await write(a, 'List', 'milk\nwhite bread\n');
  await expect(syncStatus(a)).toContainText('Synced.');

  // Act: the offline device comes back, its upload stale.
  await bContext.setOffline(false);

  // Assert: one note and one copy on both, no conflict markers in either, the note marked.
  for (const device of [a, b]) {
    await expectNoteText(device, 'List', 'milk\nrye bread\n', LIVE.timeout);
    await expect(copyInTree(device)).toHaveCount(1, LIVE);
    await expect(conflictMarks(device)).toHaveCount(1, LIVE);
    await expect(fileTree(device).getByRole('button', { name: /^List/u })).toHaveCount(2);
  }
  await expect(syncStatus(b)).toContainText('Synced.', LIVE);

  // Act: the note's mark on the laptop, and its copy side by side with it.
  const marker = a.getByRole('region', { name: 'Conflict copies' });
  await expect(marker).toContainText(/Conflict copy from .+, \d{4}-\d{2}-\d{2}/u);
  await marker.getByRole('button', { name: 'Open side by side' }).click();
  const copy = a.getByRole('region', { name: COPY });
  await expect(copy.getByRole('textbox', { name: /^Text of List \(conflict copy/u })).toHaveValue(
    'milk\nwhite bread\n',
  );
  await expect(editorOf(a, 'List')).toBeVisible();

  // Act: the note edited beside its copy, which is then deleted.
  await editorOf(a, 'List').click();
  await write(a, 'List', 'milk\nrye and white bread\n');
  await copy.getByRole('button', { name: 'Delete the copy' }).click();

  // Assert: the copy closes and goes, its mark with it, on both; the note keeps the edit made beside it.
  await expect(copy).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  for (const device of [a, b]) {
    await expect(copyInTree(device)).toHaveCount(0, LIVE);
    await expect(conflictMarks(device)).toHaveCount(0, LIVE);
  }
  await expectNoteText(b, 'List', 'milk\nrye and white bread\n', LIVE.timeout);
  await bContext.close();
});
