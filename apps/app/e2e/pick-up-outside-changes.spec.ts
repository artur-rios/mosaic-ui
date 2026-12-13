import { expect, test, type Page } from '@playwright/test';

import { createNote, oneDevice, openNotes, syncStatus } from './support/notes';

// UC-17 in the web app. Its vault is in the browser's storage, which no other app reaches, so it never compares it with
// the index and the sync region shows no vault folder's state; Settings still rebuilds the index on request (AF-01,
// FR-NO-19), its progress announced, and the notes are found as before, none of them twice.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

function searchBox(page: Page) {
  return page.getByRole('searchbox', { name: 'Search notes', exact: true });
}

test('given notes in the web app, when the index is rebuilt in Settings, then it says so and the notes are found as before, once each (AF-01)', async ({
  page,
}) => {
  // Arrange
  await oneDevice(page);
  await createNote(page, 'Harbour', '# Harbour\n\nThe lighthouse plan. #trip\n');
  await createNote(page, 'Groceries', 'Milk and bread.\n');
  await expect(syncStatus(page)).toContainText('Synced.', { timeout: 15_000 });

  // Act: the index rebuilt from Settings.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  const rebuild = page.getByRole('button', { name: 'Rebuild the index', exact: true });
  await rebuild.click();

  // Assert: announced once done; the browser's vault is never compared, so no folder's state shows.
  await expect(page.getByRole('status').filter({ hasText: /^Index rebuilt\.$/u })).toBeVisible({ timeout: 15_000 });
  await expect(rebuild).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Choose the vault folder' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Files that could not be read' })).toHaveCount(0);

  // Act: the notes searched after it.
  await openNotes(page);
  await searchBox(page).fill('lighthouse');

  // Assert: found as before, once.
  await expect(page.getByRole('status').filter({ hasText: /^1 note matches\.$/u })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Search results', exact: true }).getByRole('button')).toHaveCount(1);
  await expect(syncStatus(page)).toContainText('Synced.');
});
