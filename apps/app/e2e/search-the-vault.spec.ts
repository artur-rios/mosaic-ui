import { expect, test, type Page } from '@playwright/test';

import { createNote, cursorLine, editorOf, fileTree, twoDevices } from './support/notes';

// UC-22, searching the vault, through the web app's notes area. The User types a word, without its accent or case, and
// the notes holding it are listed with the match marked in their context; the result opens its note at the line of the
// match. A tag is picked from the vault's tags, nested ones included, and the notes with it are listed; a tag pressed
// in read mode does the same. A search nothing matches says so (AF-01). A note another device writes joins the results
// once synced. The web version says its results cover only the notes the browser has downloaded (AF-02).

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

const LIVE = { timeout: 15_000 };
const DOWNLOADED_ONLY =
  'These results cover only the notes this browser has downloaded: notes changed on other devices since it last synced are not in them yet.';

function searchBox(page: Page) {
  return page.getByRole('searchbox', { name: 'Search notes', exact: true });
}

function results(page: Page) {
  return page.getByRole('list', { name: 'Search results', exact: true });
}

function result(page: Page, name: string) {
  return results(page).getByRole('button', { name: new RegExp(`^${name}`, 'u') });
}

function found(page: Page, text: string) {
  return page.getByRole('status').filter({ hasText: new RegExp(`^${text}$`, 'u') });
}

test('given notes, when a word is searched and a tag picked, then the matches show in context, open at their line, follow another device, and say they cover the downloaded notes (main flow, AF-01, AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext } = await twoDevices(page, browser);
  await createNote(a, 'Launch', '# Launch\n\nIntro.\n\nThe café opens on Monday. #Work/Plan\n', 'Projects');
  await createNote(a, 'Groceries', 'Milk and bread. #home\n');

  // Act: a word typed, without its accent, in capitals (step 1).
  await searchBox(a).fill('CAFE');

  // Assert: the note holding it, its context marked (step 2), and the web version's notice (AF-02).
  await expect(found(a, '1 note matches\\.')).toBeVisible();
  await expect(results(a).getByRole('button')).toHaveCount(1);
  await expect(result(a, 'Launch').locator('mark')).toHaveText(['café']);
  await expect(result(a, 'Launch')).toContainText('Projects/Launch.md');
  await expect(a.getByText(DOWNLOADED_ONLY, { exact: true })).toBeVisible();
  await expect(fileTree(a)).toHaveCount(0);

  // Act: the result opened (step 3).
  await result(a, 'Launch').click();

  // Assert: at the line of the match.
  await expect(editorOf(a, 'Launch')).toBeFocused();
  await expect.poll(() => cursorLine(a, 'Launch')).toBe(5);

  // Act: a search nothing matches (AF-01).
  await searchBox(a).fill('zebra');

  // Assert
  await expect(found(a, 'No notes match\\.')).toBeVisible();
  await expect(results(a).getByRole('button')).toHaveCount(0);
  await expect(a.getByText(DOWNLOADED_ONLY, { exact: true })).toBeVisible();

  // Act: a tag picked, once the vault's tags are there to pick from.
  await searchBox(a).fill('');
  const picker = a.getByRole('combobox', { name: 'Tag', exact: true });
  await expect(picker.getByRole('option', { name: '#work/plan (1)', exact: true })).toBeAttached();
  await picker.selectOption({ label: '#work/plan (1)' });

  // Assert
  await expect(found(a, '1 note matches\\.')).toBeVisible();
  await expect(results(a).getByRole('button')).toHaveCount(1);
  await expect(result(a, 'Launch').locator('mark')).toHaveText(['#Work/Plan']);

  // Act: a word only another device's note will hold.
  await picker.selectOption({ label: 'Any tag' });
  await searchBox(a).fill('harbour');
  await expect(found(a, 'No notes match\\.')).toBeVisible();
  await createNote(b, 'From B', 'Written at the harbour.\n');

  // Assert: it joins the results once synced.
  await expect(result(a, 'From B')).toBeVisible(LIVE);
  await expect(result(a, 'From B').locator('mark')).toHaveText(['harbour']);

  // Act: a tag pressed in read mode.
  await a.getByRole('button', { name: 'Clear search', exact: true }).click();
  await fileTree(a).getByRole('button', { name: 'Groceries', exact: true }).click();
  await a.getByRole('button', { name: 'Read', exact: true }).click();
  await a.getByRole('article', { name: 'Groceries' }).getByRole('link', { name: '#home', exact: true }).click();

  // Assert
  await expect(picker).toHaveValue('home');
  await expect(results(a).getByRole('button')).toHaveCount(1);
  await expect(result(a, 'Groceries')).toBeVisible();
  await bContext.close();
});
