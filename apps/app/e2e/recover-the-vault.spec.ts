import { randomUUID } from 'node:crypto';

import { expect, test, type Page, type Request } from '@playwright/test';

import { openApp } from './support/first-open';
import { syncStatus } from './support/notes';
import { createVaultFor } from './support/vault';

// UC-13, recovering the vault, through the web app, mosaic-api and the fake Heimdall. The User creates the vault on
// this device (UC-09) and is shown the recovery key; signed out and back in, they have forgotten the passphrase: the
// unlock screen offers the recovery key, which opens the vault on the device with a new passphrase. Signed out and back
// in again, the new passphrase unlocks the vault and the forgotten one does not. A recovery key that is not one, or not
// this vault's, says so and that the vault cannot be recovered without them, and changes nothing (AF-01); an
// unreachable server says recovery needs a connection (AF-03). What the device sends is read only to check that it
// holds neither the recovery key nor a passphrase, compared by inclusion, so no failure message ever shows them.
// Argon2id runs with libsodium's moderate limits, as the app always does, so each step that derives a key takes a
// moment.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const FORGOTTEN = 'a long and quiet river at night';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };
const CANNOT_BE_RECOVERED =
  'Without the vault passphrase or its recovery key, the vault cannot be recovered, by you or by Mosaic.';

async function signIn(page: Page, email: string, landing: RegExp) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/** UC-09 on this device: the account's vault, with FORGOTTEN; answers the recovery key it shows. */
async function createVault(page: Page, email: string): Promise<string> {
  await signIn(page, email, /\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(FORGOTTEN);
  await page.getByLabel('Repeat the vault passphrase').fill(FORGOTTEN);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  const shown = page.getByLabel('Recovery key', { exact: true });
  await expect(shown).toBeVisible(KEYS_MADE);
  const recoveryKey = (await shown.textContent()) ?? '';
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  // Its first sync uploads the vault's Inbox (FR-PJ-03), which waits on the device until then.
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  return recoveryKey;
}

async function signOutAndBackIn(page: Page, email: string) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/u);
  await signIn(page, email, /\/vault\/unlock$/u);
}

async function enterPassphrase(page: Page, passphrase: string) {
  await page.getByLabel('Vault passphrase', { exact: true }).fill(passphrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

async function openRecovery(page: Page) {
  await page
    .getByRole('region', { name: 'Forgot the passphrase?' })
    .getByRole('link', { name: 'Use the recovery key' })
    .click();
  await expect(page).toHaveURL(/\/vault\/recover$/u);
  await expect(page.getByRole('heading', { name: 'Recover your vault' })).toBeVisible();
}

async function recover(page: Page, recoveryKey: string, next: string) {
  await page.getByLabel('Recovery key', { exact: true }).fill(recoveryKey);
  await page.getByLabel('New vault passphrase', { exact: true }).fill(next);
  await page.getByLabel('Repeat the new vault passphrase', { exact: true }).fill(next);
  await page.getByRole('button', { name: 'Recover the vault' }).click();
}

function isReplacement(request: Request): boolean {
  return request.method() === 'PUT' && new URL(request.url()).pathname === '/api/vault/passphrase-envelope';
}

test("given a forgotten passphrase, when the User recovers the vault with the recovery key shown at its creation, then the device goes on to the vault's home and the new passphrase unlocks it after signing back in (main flow)", async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const recoveryKey = await createVault(page, email);
  await signOutAndBackIn(page, email);
  await enterPassphrase(page, 'a long and quiet river at noon');
  await expect(
    page.getByText('This passphrase does not open the vault. Check it and try again, or use the recovery key.'),
  ).toBeVisible(KEYS_MADE);
  await openRecovery(page);
  await expect(page.getByText(/If you lose both the vault passphrase and the recovery key/u)).toBeVisible();
  const sent: Request[] = [];
  page.on('request', (request) => {
    sent.push(request);
  });
  const replaced = page.waitForResponse((response) => isReplacement(response.request()));

  // Act: typed back in lower case with spaces, as read from paper.
  await recover(page, recoveryKey.toLowerCase().replaceAll('-', ' '), NEW_PASSPHRASE);

  // Assert
  expect((await replaced).status()).toBe(200);
  await expect(page.getByRole('status')).toHaveText(
    'Your vault is recovered: this device holds its keys, and the new passphrase unlocks it on a new device.',
    KEYS_MADE,
  );
  await expect(page.getByText(/^Keep your recovery key safe/u)).toBeVisible();
  const compact = recoveryKey.replaceAll('-', '');
  const leaked = sent.filter((request) => {
    const body = `${request.url()} ${request.postData() ?? ''}`;
    return [recoveryKey, compact, compact.toLowerCase(), FORGOTTEN, NEW_PASSPHRASE].some((secret) =>
      body.includes(secret),
    );
  });
  expect(leaked).toHaveLength(0);
  await page.getByRole('link', { name: 'Go to your vault' }).click();
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  // The device holds the keys now: the passphrase is not asked (FR-VK-08).
  await openApp(page, '/vault/unlock');
  await expect(page).toHaveURL(/\/$/u);
  await signOutAndBackIn(page, email);
  await enterPassphrase(page, FORGOTTEN);
  await expect(page.getByText('This passphrase does not open the vault.', { exact: false })).toBeVisible(KEYS_MADE);
  await enterPassphrase(page, NEW_PASSPHRASE);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
});

test('given a recovery key that is not one, or not this vault’s, or no connection, when the User recovers the vault, then the app says so, nothing changes, and the passphrase still unlocks (AF-01, AF-03)', async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, FORGOTTEN);
  await signIn(page, email, /\/vault\/unlock$/u);
  await openRecovery(page);

  // Act and assert: text that cannot be a recovery key.
  await recover(page, 'not my recovery key', NEW_PASSPHRASE);
  await expect(
    page.getByText('This is not a recovery key: it has 32 letters and digits, in eight groups of four.'),
  ).toBeVisible();
  await expect(page.getByLabel('Recovery key', { exact: true })).toHaveAttribute('aria-invalid', 'true');

  // A well-formed recovery key of no vault of this account.
  await recover(page, '7K2Q-XM4D-0000-1111-2222-3333-4444-5555', NEW_PASSPHRASE);
  await expect(page.getByText(CANNOT_BE_RECOVERED, { exact: false })).toBeVisible(KEYS_MADE);
  await expect(page.getByText('This recovery key does not open the vault.', { exact: false })).toBeVisible();

  // No connection.
  await page.route('**/api/vault', (route) => route.abort('internetdisconnected'));
  await recover(page, '7K2Q-XM4D-0000-1111-2222-3333-4444-5555', NEW_PASSPHRASE);
  await expect(page.getByRole('alert')).toHaveText(
    'Recovering the vault needs a connection to the server, and this device cannot reach it. Nothing changed.',
  );
  await page.unroute('**/api/vault');

  // Nothing changed: the passphrase still unlocks.
  await page.getByRole('link', { name: 'Unlock with the passphrase' }).click();
  await enterPassphrase(page, FORGOTTEN);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
});
