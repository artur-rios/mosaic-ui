import { expect, test, type Browser, type Page } from '@playwright/test';

import { dropboxPaths, fakeDropboxConsent, newDropboxAccount } from './support/fake-dropbox';
import { FIRST_OPEN_QUESTION } from './support/first-open';
import { createNote, expectNoteText, openNote, openNotes, PASSPHRASE, syncStatus } from './support/notes';

// UC-57, syncing through Dropbox, in the web app against the suite's fake Dropbox (support/fake-dropbox-server.ts): the
// first browser answers the first-open question with Dropbox, connects it through Dropbox's consent page (which the
// journey stands in for) and creates the vault in Mosaic's empty app folder; a second browser connects the same
// account and unlocks the vault there with the passphrase; a note written on one reaches the other in under 5 seconds,
// announced by Dropbox's change feed; and disconnecting Dropbox in the settings stops the sync with the vault kept
// (AF-04). A vault kept in one browser moves to Dropbox, and another browser joins it there (UC-55). Every step waits
// for what it leads to.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 180_000 });

/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };

/** A change reaches the other devices through Dropbox's change feed in under 5 s (UC-57 step 4). */
const UNDER_FIVE_SECONDS = 5_000;

/** Answers the first-open question with Dropbox, and connects `account`'s Dropbox on its consent page. */
async function keepInDropbox(page: Page, account: string): Promise<void> {
  await fakeDropboxConsent(page, account);
  await page.goto('/');
  const asked = page.getByRole('form', { name: FIRST_OPEN_QUESTION });
  await expect(asked.getByRole('heading', { name: FIRST_OPEN_QUESTION, level: 1 })).toBeVisible();
  await asked.getByRole('radio', { name: 'Dropbox' }).check();
  await asked.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Connect your Dropbox' })).toBeVisible();
  await page.getByRole('button', { name: 'Connect Dropbox' }).click();
}

/** A second browser on `account`'s Dropbox, unlocked with the passphrase, on the notes area. */
async function joinWithPassphrase(browser: Browser, account: string): Promise<Page> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await keepInDropbox(page, account);
  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page).toHaveURL(/\/$/u, KEYS_MADE);
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  return page;
}

/** Waits until Dropbox holds more item files than `before`: what a device uploaded is there. */
async function uploadedPast(account: string, before: number): Promise<void> {
  await expect
    .poll(async () => (await dropboxPaths(account)).filter((path) => path.startsWith('/items/')).length, KEYS_MADE)
    .toBeGreaterThan(before);
}

test("given a new browser, when Dropbox is chosen and connected, then the vault is created in Mosaic's app folder, another browser unlocks it, and a note reaches it in under 5 seconds (main flow)", async ({
  page,
  browser,
}) => {
  // Arrange
  const account = await newDropboxAccount();

  // Act: connected from the first-open question, then the vault created in the empty app folder (steps 1 to 3).
  await keepInDropbox(page, account);
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);

  // Assert: the vault is in the app folder, encrypted, and nothing else.
  const paths = await dropboxPaths(account);
  expect(paths).toContain('/vault/envelopes');
  expect(paths.every((path) => /^\/(items|keys|vault|pairing)\//u.test(path))).toBe(true);

  // Act: a second browser joins with the passphrase (step 5), then the first writes a note (step 4).
  const other = await joinWithPassphrase(browser, account);
  await openNotes(page);
  await openNotes(other);
  const before = (await dropboxPaths(account)).filter((path) => path.startsWith('/items/')).length;
  await createNote(page, 'Groceries', 'milk\nbread\n');
  await uploadedPast(account, before);

  // Assert: the other browser has it in under 5 seconds, from Dropbox's change feed.
  await openNote(other, 'Groceries', UNDER_FIVE_SECONDS);
  await expectNoteText(other, 'Groceries', 'milk\nbread\n', 10_000);
  await other.context().close();
});

test('given a browser synced through Dropbox, when Dropbox is disconnected in the settings, then the vault stays and the sync says Dropbox is not connected (AF-04)', async ({
  page,
}) => {
  // Arrange
  const account = await newDropboxAccount();
  await keepInDropbox(page, account);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);

  // Act
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const kept = page.getByRole('region', { name: 'Where the data is kept' });
  await expect(kept).toContainText("Through Dropbox, in Mosaic's own folder there");
  await kept.getByRole('button', { name: 'Disconnect Dropbox' }).click();

  // Assert
  await expect(kept.getByRole('status')).toHaveText(
    'Dropbox is disconnected: this device no longer reaches it. The vault stays here, unsynced, until you connect Dropbox again.',
  );
  await expect(kept).toContainText('Through Dropbox, not connected on this device');
  await syncStatus(page).getByRole('button', { name: 'Sync now' }).click();
  await expect(syncStatus(page)).toContainText('Dropbox is not connected on this device');
  await expect(kept.getByRole('button', { name: 'Connect Dropbox again' })).toBeVisible();
});

test('given a vault kept in this browser, when it moves to Dropbox, then another browser joins it there with the passphrase (UC-55)', async ({
  page,
  browser,
}) => {
  // Arrange: kept in this browser, with a note.
  const account = await newDropboxAccount();
  await fakeDropboxConsent(page, account);
  await page.goto('/');
  await page.getByRole('radio', { name: 'On this device only' }).check();
  await page.getByRole('button', { name: 'Keep it in this browser', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await openNotes(page);
  await createNote(page, 'Plans', 'move to Dropbox\n');

  // Act: moved from the settings, Dropbox connected on its consent page on the way.
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  const section = page.getByRole('region', { name: 'Where the data is kept' });
  await section.getByRole('button', { name: 'Change where the data is kept' }).click();
  await section.getByRole('radio', { name: 'Dropbox' }).check();
  await section.getByRole('button', { name: 'Continue' }).click();
  await section.getByRole('button', { name: 'Connect Dropbox' }).click();
  const moving = page.getByRole('region', { name: 'Where the data is kept' });
  await moving.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await moving.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await moving.getByRole('button', { name: 'Continue' }).click();
  await expect(moving.getByText('Your recovery key, shown once. Write it down and keep it safe:')).toBeVisible(
    KEYS_MADE,
  );
  await moving.getByRole('checkbox', { name: 'I have written down the recovery key' }).check();
  await moving.getByRole('button', { name: 'Continue' }).click();
  await moving.getByRole('button', { name: 'Move the vault' }).click();

  // Assert: the app opens again syncing through Dropbox, and another browser finds the note there.
  await expect(page.getByRole('region', { name: 'Where the data is kept' })).toContainText(
    "Through Dropbox, in Mosaic's own folder there",
    KEYS_MADE,
  );
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  expect(await dropboxPaths(account)).toContain('/vault/envelopes');
  const other = await joinWithPassphrase(browser, account);
  await openNotes(other);
  await openNote(other, 'Plans');
  await expectNoteText(other, 'Plans', 'move to Dropbox\n');
  await other.context().close();
});
