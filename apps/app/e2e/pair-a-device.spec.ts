import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';

import { openApp } from './support/first-open';
import { syncStatus } from './support/notes';

// UC-11, pairing a device, through the web app, mosaic-api and the fake Heimdall, in two browser contexts: the first
// signs in and creates the vault (UC-09), then adds a device and shows its code; the second, a new device that never
// signed in, types the code, waits while the first approves it by name and the same security code on both, then goes on to the vault's home signed in and
// holding the vault's keys (UC-10 step 6), without a password or the passphrase. A decline on the first device is said
// on the second (AF-03). The service worker is kept out, as in the other journeys.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };
/** The new device claims every three seconds. */
const CLAIMED = { timeout: 20_000 };

/** UC-09 on the first device, then the screen that adds a device, showing a code for a full device. */
async function showCode(page: Page): Promise<string> {
  const email = `known.${randomUUID()}@example.com`;
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  // Its first sync uploads the vault's Inbox (FR-PJ-03), which waits on the device until then.
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  await openApp(page, '/account');
  await page.getByRole('link', { name: 'Add a device' }).click();
  await expect(page.getByRole('heading', { name: 'Add a device' })).toBeVisible();
  await page.getByRole('button', { name: 'Show the code' }).click();
  await expect(page.getByRole('img', { name: 'QR code to pair the new device' })).toBeVisible();
  return (await page.getByLabel('Code', { exact: true }).textContent()) ?? '';
}

/** A new device in a browser context of its own, never signed in, typing `code` from the sign-in screen's link. */
async function newDevice(browser: Browser, code: string) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await openApp(page, '/sign-in');
  await page.getByRole('link', { name: 'Pair with another device' }).click();
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await page.getByLabel('Pairing code').fill(code);
  await page.getByRole('button', { name: 'Pair' }).click();
  await expect(page.getByText('Approve this device on the other device.', { exact: false })).toBeVisible();
  return { context, page };
}

test("given a full device showing a code, when a new browser types it and is approved, then it goes on to the vault's home signed in and holding the keys (main flow)", async ({
  page,
  browser,
}) => {
  // Arrange
  const code = await showCode(page);
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u);
  const second = await newDevice(browser, code);
  const approval = page.getByRole('region', { name: 'Approve the device' });
  await expect(approval).toContainText('asks to join your vault as a full device', CLAIMED);
  // Both devices show the same security code: the keys the first received are the second's own.
  const shown = await second.page.getByLabel('Security code', { exact: true }).textContent();
  expect(shown).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}( [0-9A-HJKMNP-TV-Z]{4}){3}$/u);
  await expect(approval.getByLabel('Security code', { exact: true })).toHaveText(shown ?? '');
  await expect(approval).toContainText('Approve only if the new device shows the same code.');

  // Act
  await approval.getByRole('button', { name: 'Approve' }).click();

  // Assert
  await expect(page.getByText('is approved as a full device', { exact: false })).toBeVisible();
  await expect(second.page).toHaveURL(/\/$/u, CLAIMED);
  await expect(second.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await expect(second.page.getByRole('link', { name: 'Account' })).toBeVisible();
  // It holds the vault's keys: the passphrase is not asked (FR-VK-08).
  await openApp(second.page, '/vault/unlock');
  await expect(second.page).toHaveURL(/\/$/u);
  await second.context.close();
});

test('given a new browser waiting, when the full device declines it, then the new device says so and stays signed out (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const code = await showCode(page);
  const second = await newDevice(browser, code);
  const approval = page.getByRole('region', { name: 'Approve the device' });
  await expect(approval).toContainText('asks to join your vault', CLAIMED);

  // Act
  await approval.getByRole('button', { name: 'Decline' }).click();

  // Assert
  await expect(page.getByText('The pairing is closed', { exact: false })).toBeVisible();
  await expect(second.page.getByRole('alert')).toHaveText('The pairing was declined on the other device.', CLAIMED);
  await expect(second.page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await second.context.close();
});
