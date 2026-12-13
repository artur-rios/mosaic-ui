import { randomUUID } from 'node:crypto';

import { expect, test, type Page, type Request } from '@playwright/test';

import { openApp } from './support/first-open';
import { createVaultFor } from './support/vault';

// UC-12, changing the vault passphrase, through the web app, mosaic-api and the fake Heimdall: the vault is created
// on another device of the account (UC-09); this device signs in, unlocks it (UC-10), and changes the passphrase from
// the account screen. Signed out and back in, it no longer opens the vault with the old passphrase and opens it with
// the new one. A wrong current passphrase says so and nothing changes (AF-01). What the device sends is read only to
// check that it holds no passphrase, compared by inclusion, so no failure message ever shows it. Argon2id runs with
// libsodium's moderate limits, as the app always does, so each step that derives a key takes a moment.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };

async function signIn(page: Page, email: string) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/unlock$/u);
}

async function enterPassphrase(page: Page, passphrase: string) {
  await page.getByLabel('Vault passphrase', { exact: true }).fill(passphrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

/** This device, signed in to `email`'s account and unlocked with PASSPHRASE, on the change screen. */
async function unlockedOnTheChangeScreen(page: Page, email: string) {
  await signIn(page, email);
  await enterPassphrase(page, PASSPHRASE);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await page
    .getByRole('navigation', { name: 'Account' })
    .getByRole('link', { name: 'Change the vault passphrase' })
    .click();
  await expect(page).toHaveURL(/\/vault\/passphrase$/u);
  await expect(page.getByRole('heading', { name: 'Change the vault passphrase' })).toBeVisible();
}

async function change(page: Page, current: string, next: string) {
  await page.getByLabel('Current vault passphrase', { exact: true }).fill(current);
  await page.getByLabel('New vault passphrase', { exact: true }).fill(next);
  await page.getByLabel('Repeat the new vault passphrase', { exact: true }).fill(next);
  await page.getByRole('button', { name: 'Change the passphrase' }).click();
}

async function signOutAndBackIn(page: Page, email: string) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/u);
  await signIn(page, email);
}

function isReplacement(request: Request): boolean {
  return request.method() === 'PUT' && new URL(request.url()).pathname === '/api/vault/passphrase-envelope';
}

test('given an unlocked device, when the User changes the passphrase, then the new one unlocks the vault after signing back in and the old one no longer does (main flow)', async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  await unlockedOnTheChangeScreen(page, email);
  const sent: Request[] = [];
  page.on('request', (request) => {
    sent.push(request);
  });
  const replaced = page.waitForResponse((response) => isReplacement(response.request()));

  // Act
  await change(page, PASSPHRASE, NEW_PASSPHRASE);

  // Assert
  expect((await replaced).status()).toBe(200);
  await expect(page.getByRole('status')).toHaveText(
    'The vault passphrase changed on every device. Your devices keep their keys, so none of them asks for it: use the new passphrase to unlock the vault on a new device.',
    KEYS_MADE,
  );
  const leaked = sent.filter((request) => {
    const body = request.postData() ?? '';
    return body.includes(PASSPHRASE) || body.includes(NEW_PASSPHRASE);
  });
  expect(leaked).toHaveLength(0);
  await signOutAndBackIn(page, email);
  await enterPassphrase(page, PASSPHRASE);
  await expect(page.getByText('This passphrase does not open the vault.', { exact: false })).toBeVisible(KEYS_MADE);
  await enterPassphrase(page, NEW_PASSPHRASE);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
});

test('given a wrong current passphrase, when the User changes the passphrase, then the app says so, nothing changes, and the old passphrase still unlocks (AF-01)', async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  await unlockedOnTheChangeScreen(page, email);

  // Act
  await change(page, 'a long and quiet river at noon', NEW_PASSPHRASE);

  // Assert
  await expect(page.getByText('This is not the current vault passphrase. Nothing changed.')).toBeVisible(KEYS_MADE);
  await expect(page.getByLabel('Current vault passphrase', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await signOutAndBackIn(page, email);
  await enterPassphrase(page, PASSPHRASE);
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
});
