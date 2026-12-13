import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type Page, type Request } from '@playwright/test';

import { openApp } from './support/first-open';
import { syncStatus } from './support/notes';

// UC-10, unlocking the vault on a device, through the web app, mosaic-api and the fake Heimdall: one browser context
// creates the vault (UC-09), and a second one, another device of the same account, signs in, enters the passphrase and
// goes on to the vault's home holding the same vault; a wrong passphrase says so and offers the recovery key (AF-01),
// and an unreachable server says unlocking needs a connection (AF-04). What the second device sends is read only to
// check that it holds no passphrase, compared by inclusion, so no failure message ever shows it. The service worker is
// kept out, so the offline journey's interception sees the app's request. Argon2id runs with libsodium's moderate
// limits, as the app always does, so each step that derives a key takes a moment.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
/** Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };

async function signIn(page: Page, email: string, landing: RegExp) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/** UC-09 on the first device: the account's vault, with PASSPHRASE. */
async function createVault(page: Page, email: string) {
  await signIn(page, email, /\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  // Its first sync uploads the vault's Inbox (FR-PJ-03), which waits on the device until then.
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
}

/** A second device of the same account, in a browser context of its own, signed in and asked for the passphrase. */
async function secondDevice(browser: Browser, email: string) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const sent: Request[] = [];
  page.on('request', (request) => {
    sent.push(request);
  });
  await signIn(page, email, /\/vault\/unlock$/u);
  await expect(page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  return { context, page, sent };
}

async function enterPassphrase(page: Page, passphrase: string) {
  await page.getByLabel('Vault passphrase').fill(passphrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

function isRead(request: Request, path: string): boolean {
  return request.method() === 'GET' && new URL(request.url()).pathname === path;
}

test("given a vault created on another device, when this device enters the passphrase, then it reads the envelopes and keys and goes on to the vault's home (main flow)", async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVault(page, email);
  const second = await secondDevice(browser, email);
  const envelopes = second.page.waitForResponse((response) => isRead(response.request(), '/api/vault'));
  const keys = second.page.waitForResponse((response) => isRead(response.request(), '/api/keys'));

  // Act
  await enterPassphrase(second.page, PASSPHRASE);

  // Assert
  expect((await envelopes).status()).toBe(200);
  expect((await keys).status()).toBe(200);
  await expect(second.page).toHaveURL(/\/$/u, KEYS_MADE);
  await expect(second.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  const leaked = second.sent.filter(
    (request) => (request.postData() ?? '').includes(PASSPHRASE) || request.url().includes(PASSPHRASE),
  );
  expect(leaked).toHaveLength(0);
  // The device holds the keys now: the passphrase is not asked again (FR-VK-08).
  await openApp(second.page, '/vault/unlock');
  await expect(second.page).toHaveURL(/\/$/u);
  await expect(second.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await second.context.close();
});

test('given a wrong passphrase, when entered, then the app says so and offers the recovery key, and the right one then unlocks (AF-01)', async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVault(page, email);
  const second = await secondDevice(browser, email);

  // Act
  await enterPassphrase(second.page, 'a long and quiet river at noon');

  // Assert
  await expect(
    second.page.getByText('This passphrase does not open the vault. Check it and try again, or use the recovery key.'),
  ).toBeVisible(KEYS_MADE);
  await expect(second.page.getByLabel('Vault passphrase')).toHaveAttribute('aria-invalid', 'true');
  await expect(second.page.getByRole('link', { name: 'Use the recovery key' })).toHaveAttribute(
    'href',
    '/vault/recover',
  );
  await expect(second.page).toHaveURL(/\/vault\/unlock$/u);
  await enterPassphrase(second.page, PASSPHRASE);
  await expect(second.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
  await second.context.close();
});

test('given the device offline, when the passphrase is entered, then the app says unlocking needs a connection the first time (AF-04)', async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVault(page, email);
  const second = await secondDevice(browser, email);
  await second.page.route('**/api/vault', (route) => route.abort('internetdisconnected'));

  // Act
  await enterPassphrase(second.page, PASSPHRASE);

  // Assert
  await expect(second.page.getByRole('alert')).toHaveText(
    'Unlocking the vault on this device the first time needs a connection to the server, and this device cannot reach it.',
  );
  await second.page.unroute('**/api/vault');
  await enterPassphrase(second.page, PASSPHRASE);
  await expect(second.page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible(KEYS_MADE);
  await second.context.close();
});
