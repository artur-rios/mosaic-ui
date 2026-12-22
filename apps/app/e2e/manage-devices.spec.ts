import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';

import { openApp } from './support/first-open';
import { createVaultFor } from './support/vault';

// UC-14, managing devices, through the web app, mosaic-api and the fake Heimdall: an account whose vault another device
// created has two browser devices signed in, each in a browser context of its own. One opens its devices from the
// account screen, sees the others with this one marked, and removes the second: it says the device is signed out and
// that the vault's keys it held are to be replaced now, with the vault passphrase (UC-59), and reminds of the password. The removed device learns it live, through its hub connection, without doing anything: it says
// why, shows the sign-in, and holds nothing of the account after a reload (step 5). The device in use cannot remove
// itself: it is pointed to signing out (AF-01). The service worker is kept out, as the other journeys do.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
const REMOVED =
  'Another device of your account removed this one: it is signed out, and its keys and the account details it kept are removed from it. Sign in again to use it.';

async function signIn(page: Page, email: string) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/unlock$/u);
}

async function anotherDevice(browser: Browser, email: string) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, email);
  return { context, page };
}

/** Step 1: the devices, from the account screen. */
async function openTheDevices(page: Page) {
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  await expect(page).toHaveURL(/\/devices$/u);
  return page.getByRole('list', { name: 'Devices' });
}

test('given two browser devices of an account with a vault, when one removes the other, then it says what that means and the other is signed out live (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  await signIn(page, email);
  const other = await anotherDevice(browser, email);
  const devices = await openTheDevices(page);
  await expect(devices.getByRole('listitem')).toHaveCount(3);
  await expect(devices.getByRole('listitem').filter({ hasText: /This device/u })).toHaveCount(1);
  const removed = devices
    .getByRole('listitem')
    .filter({ hasText: 'Mosaic app' })
    .filter({ hasNotText: /This device/u });
  await expect(removed).toHaveCount(1);
  await removed.getByRole('button', { name: 'Remove' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();

  // Act
  await dialog.getByRole('button', { name: 'Remove the device' }).click();

  // Assert
  const said = page.getByRole('status').filter({ hasText: 'is removed: it is signed out.' });
  await expect(said).toBeVisible();
  await expect(said).toContainText(
    "The removed device held the vault's keys. Replace them now, with the vault passphrase, so that it cannot open what changes from now on.",
  );
  await expect(said.getByRole('link', { name: 'Replace the keys' })).toBeVisible();
  await expect(said).toContainText('If the device was lost or stolen, also change your account password');
  await expect(devices.getByRole('listitem')).toHaveCount(2);
  // Step 5: the removed device is told through its hub connection, and signs out without doing anything.
  await expect(other.page.getByRole('alert').filter({ hasText: REMOVED })).toBeVisible();
  await expect(other.page).toHaveURL(/\/sign-in$/u);
  await other.page.reload();
  await expect(other.page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(other.page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await other.context.close();
});

test('given the device in use, when the User asks to remove it, then it is pointed to signing out and nothing is removed (AF-01)', async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  await signIn(page, email);
  const devices = await openTheDevices(page);
  const current = devices.getByRole('listitem').filter({ hasText: /This device/u });

  // Act
  await current.getByRole('button', { name: 'Remove' }).click();

  // Assert
  await expect(page.getByRole('alert')).toContainText(
    "This is the device you are using. Sign it out instead: removing is for the account's other devices.",
  );
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(devices.getByRole('listitem')).toHaveCount(2);
});
