import { expect, test, type Page, type Request } from '@playwright/test';

import { createNote, expectNoteText, openNote, openNotes, PASSPHRASE, syncStatus, twoDevices } from './support/notes';
import { signedInDevice } from './support/sync-device';

// UC-59, replacing the keys after removing a device, through the web app, mosaic-api and the fake Heimdall: two
// browser devices of an account hold the vault's keys, and a third device of the account (signed in through the core,
// as the CLI would be) is removed from one of them. That device asks for the vault passphrase, shows the new recovery
// key once, and replaces the vault key and every content key, re-encrypting the items, with the progress said; the
// other browser device takes the new keys live and both go on writing and reading. Not saying the recovery key was
// saved replaces nothing, and the shell keeps offering the replacement (AF-03). Argon2id runs with libsodium's moderate
// limits, as the app always does, so each step that derives a key takes a moment.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 240_000 });

/** Argon2id derivations of 256 MiB each, in the browser: three before the recovery key shows. */
const KEYS_MADE = { timeout: 90_000 };
/** The other device takes the new keys at its next sync, which the hub's KeysChanged starts. */
const FOLLOWED = { timeout: 30_000 };
const THIRD = 'End-to-end syncing device';

function isVaultKeyReplacement(request: Request): boolean {
  return request.method() === 'PUT' && new URL(request.url()).pathname === '/api/vault/envelopes';
}

/** Removes the third device from `page`, from the account screen, and follows the offer to replace its keys. */
async function removeTheThird(page: Page) {
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  const devices = page.getByRole('list', { name: 'Devices' });
  await devices.getByRole('listitem').filter({ hasText: THIRD }).getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove the device' }).click();
  const said = page.getByRole('status').filter({ hasText: 'is removed: it is signed out.' });
  await expect(said).toContainText(
    "The removed device held the vault's keys. Replace them now, with the vault passphrase, so that it cannot open what changes from now on.",
  );
  await said.getByRole('link', { name: 'Replace the keys' }).click();
  await expect(page).toHaveURL(/\/keys\/replace$/u);
}

/** Step 2: the passphrase, then the new recovery key shown once. */
async function startReplacing(page: Page) {
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Replace the keys' }).click();
  const recoveryKey = page.getByLabel('Recovery key', { exact: true });
  await expect(recoveryKey).toBeVisible(KEYS_MADE);
  return recoveryKey;
}

test('given two browser devices and a third, when one removes the third and replaces the keys, then both go on with the new keys (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, b, bContext, email } = await twoDevices(page, browser);
  await createNote(a, 'Plans', 'before the removal');
  await expect(syncStatus(a)).toContainText('Synced.');
  await openNote(b, 'Plans');
  await expectNoteText(b, 'Plans', 'before the removal');
  await signedInDevice(email);
  const sent: Request[] = [];
  a.on('request', (request) => {
    if (isVaultKeyReplacement(request)) {
      sent.push(request);
    }
  });
  await removeTheThird(a);
  const recoveryKey = await startReplacing(a);
  expect((await recoveryKey.textContent())?.trim()).toMatch(/\S{20,}/u);
  expect(sent).toHaveLength(0);
  await a.getByRole('checkbox', { name: 'I saved the new recovery key somewhere safe' }).check();

  // Act
  await a.getByRole('button', { name: 'Replace the keys' }).click();

  // Assert
  const done = a.getByRole('status').filter({ hasText: 'The keys are replaced' });
  await expect(done).toContainText(
    'The keys are replaced: the removed device cannot open what changes from now on.',
    KEYS_MADE,
  );
  await expect(done.getByRole('link', { name: 'Change the vault passphrase' })).toBeVisible();
  await expect(done).toContainText('also change your account password');
  expect(sent).toHaveLength(1);
  // The other device takes the new keys and goes on: what it writes reaches this one, and the other way round.
  await createNote(b, 'After', 'written with the new keys');
  await openNotes(a);
  await openNote(a, 'After', FOLLOWED.timeout);
  await expectNoteText(a, 'After', 'written with the new keys', FOLLOWED.timeout);
  // What the replacement re-encrypted still opens there.
  await openNote(b, 'Plans');
  await expectNoteText(b, 'Plans', 'before the removal');
  await createNote(a, 'Reply', 'read on the other device');
  await openNote(b, 'Reply', FOLLOWED.timeout);
  await expectNoteText(b, 'Reply', 'read on the other device', FOLLOWED.timeout);
  await bContext.close();
});

test('given the new recovery key, when the User does not say it was saved, then nothing is replaced and the shell offers it again (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const { a, bContext, email } = await twoDevices(page, browser);
  await signedInDevice(email);
  const sent: Request[] = [];
  a.on('request', (request) => {
    if (isVaultKeyReplacement(request)) {
      sent.push(request);
    }
  });
  await removeTheThird(a);
  await startReplacing(a);

  // Act
  await a.getByRole('button', { name: 'Not now' }).click();

  // Assert
  await expect(a.getByLabel('Vault passphrase', { exact: true })).toBeVisible();
  expect(sent).toHaveLength(0);
  await openNotes(a);
  const notice = a.getByRole('status').filter({ hasText: 'A removed device held keys that are due to be replaced.' });
  await notice.getByRole('link', { name: 'Replace now' }).click();
  await expect(a).toHaveURL(/\/keys\/replace$/u);
  await expect(a.getByLabel('Vault passphrase', { exact: true })).toBeVisible();
  await bContext.close();
});
