import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type Page, type Request } from '@playwright/test';

import { openApp } from './support/first-open';

// UC-09, creating the vault's keys, through the web app, mosaic-api and the fake Heimdall: a device signed in to an
// account without a vault chooses the passphrase, saves the recovery key and turns on sync, so the server holds the
// envelopes and the personal content key. What the device sends is read only to check that it holds no passphrase and
// no recovery key, compared by inclusion, so no failure message ever shows either. The service worker is kept out, so
// the offline journey's interception sees the app's request. Argon2id runs with libsodium's moderate limits, as the
// app always does, so each step that makes the keys takes a moment.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
const VAULT_PATH = '/api/vault';
/** Two Argon2id derivations of 256 MiB each, in the browser. */
const KEYS_MADE = { timeout: 30_000 };

async function signIn(page: Page, email: string, landing = /\/vault\/new$/u) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/** A second device of the same account, in a browser context of its own. */
async function otherDevice(browser: Browser, email: string, landing?: RegExp) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, email, landing);
  return { context, page };
}

/** Steps 1-3: the passphrase twice, then the recovery key, which this answers. */
async function choosePassphrase(page: Page, repeated = PASSPHRASE): Promise<string> {
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();
  await expect(page.getByText(/If you lose both the vault passphrase and the recovery key/u)).toBeVisible();
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(repeated);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  if (repeated !== PASSPHRASE) {
    return '';
  }
  const shown = page.getByLabel('Recovery key', { exact: true });
  await expect(shown).toBeVisible(KEYS_MADE);
  return (await shown.textContent()) ?? '';
}

async function confirmSaved(page: Page) {
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
}

function isCreation(request: Request): boolean {
  return request.method() === 'POST' && new URL(request.url()).pathname === VAULT_PATH;
}

test("given an account without a vault, when the User chooses a passphrase and confirms the recovery key, then the server holds the vault's wrapped keys and the next sign-in unlocks it (main flow)", async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await signIn(page, email);
  const recoveryKey = await choosePassphrase(page);
  const creation = page.waitForRequest(isCreation);

  // Act
  await confirmSaved(page);

  // Assert
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  await expect(page.getByLabel('Recovery key', { exact: true })).toHaveCount(0);
  const sent = (await creation).postData() ?? '';
  const body = JSON.parse(sent) as { contentKeys: unknown[]; passphraseEnvelope: { opsLimit: number } };
  expect(body.contentKeys).toHaveLength(1);
  expect(body.passphraseEnvelope.opsLimit).toBe(3);
  const leaked = [PASSPHRASE, recoveryKey, recoveryKey.replaceAll('-', '')].filter((secret) => sent.includes(secret));
  expect(leaked).toHaveLength(0);
  // The account has a vault now: another device that signs in goes on to unlock it, not to create one.
  const other = await otherDevice(browser, email, /\/vault\/unlock$/u);
  await expect(other.page.getByRole('heading', { name: 'Unlock your vault' })).toBeVisible();
  await other.context.close();
});

test('given two passphrases that differ, when submitted, then the app asks again and sends nothing (AF-01)', async ({
  page,
}) => {
  // Arrange
  await signIn(page, `known.${randomUUID()}@example.com`);
  let sent = false;
  page.on('request', (request) => {
    sent ||= isCreation(request);
  });

  // Act
  await choosePassphrase(page, 'another river');

  // Assert
  await expect(page.getByText('The two passphrases are not the same. Type it again.')).toBeVisible();
  await expect(page.getByLabel('Repeat the vault passphrase')).toHaveAttribute('aria-invalid', 'true');
  expect(sent).toBe(false);
});

test('given the recovery key shown, when the User does not confirm, then nothing is sent and the account still has no vault (AF-02)', async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await signIn(page, email);
  await choosePassphrase(page);
  let sent = false;
  page.on('request', (request) => {
    sent ||= isCreation(request);
  });

  // Act
  await page.getByRole('button', { name: 'Not now' }).click();

  // Assert
  await expect(page.getByLabel('Recovery key', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Vault passphrase', { exact: true })).toBeVisible();
  expect(sent).toBe(false);
  const other = await otherDevice(browser, email, /\/vault\/new$/u);
  await other.context.close();
});

test('given another device created the vault meanwhile, when the User confirms, then the app goes on to unlock it (AF-03)', async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await signIn(page, email);
  const other = await otherDevice(browser, email);
  await choosePassphrase(page);
  await choosePassphrase(other.page);
  await confirmSaved(other.page);
  await expect(other.page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  const refused = page.waitForResponse((response) => isCreation(response.request()));

  // Act
  await confirmSaved(page);

  // Assert
  expect((await refused).status()).toBe(409);
  await expect(page).toHaveURL(/\/vault\/unlock$/u);
  await expect(
    page.getByRole('status').filter({ hasText: "Another device created this account's vault meanwhile" }),
  ).toHaveText("Another device created this account's vault meanwhile: unlock it with its passphrase.");
  await other.context.close();
});

test('given the device offline, when the User confirms, then the app says turning on sync needs a connection and keeps the recovery key (AF-05)', async ({
  page,
}) => {
  // Arrange
  await signIn(page, `known.${randomUUID()}@example.com`);
  const recoveryKey = await choosePassphrase(page);
  await page.route(`**${VAULT_PATH}`, (route) => route.abort('internetdisconnected'));

  // Act
  await confirmSaved(page);

  // Assert
  await expect(page.getByRole('alert')).toHaveText(
    'Turning on sync needs a connection to the server, and this device cannot reach it. Nothing was sent.',
  );
  await expect(page.getByLabel('Recovery key', { exact: true })).toHaveText(recoveryKey);
  await page.unroute(`**${VAULT_PATH}`);
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
});
