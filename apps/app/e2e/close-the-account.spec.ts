import { randomUUID } from 'node:crypto';

import { expect, test, type Page, type Request } from '@playwright/test';

import { protectedStatus } from './support/device-session';
import { openApp } from './support/first-open';

// UC-08, closing the account, through the web app, mosaic-api and the fake Heimdall: a device signs in with a password,
// re-authenticates with it (and its code) and confirms, and mosaic-api deletes the account. A second device of the same
// account, in a browser context of its own, is told through its hub connection that the account was closed, signs out
// at once and asks to sign in again (UC-14 made the browser keep that connection while signed in).
// Access tokens are read from the requests only to be checked against the server, compared by status, so no failure
// message ever shows one. The service worker is kept out, so the offline journey's interception sees the app's request.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const CODE = '246810';
const ACCOUNT_PATH = '/api/accounts/me';

async function signIn(page: Page, email: string) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (email.startsWith('two-factor.')) {
    await page.getByLabel('Code', { exact: true }).fill(CODE);
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await expect(page).toHaveURL(/\/vault\/new$/u);
}

/** Opens the closure from the account screen, as the User does (step 1). */
async function openTheClosure(page: Page) {
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Close the account' }).click();
  await expect(page).toHaveURL(/\/account\/close$/u);
}

/** Types the password and asks to close (step 2): the confirmation follows. */
async function askWithPassword(page: Page, password = PASSWORD) {
  // Exact: the form itself is labelled "Confirm with your password".
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Close the account', exact: true }).click();
  return page.getByRole('alertdialog', { name: 'Close the account for good?' });
}

function isClosure(request: Request): boolean {
  return request.method() === 'DELETE' && new URL(request.url()).pathname === ACCOUNT_PATH;
}

/** The access token a closure request carried, read from its Authorization header. */
async function accessTokenOf(request: Request): Promise<string> {
  const authorization = (await request.headerValue('authorization')) ?? '';
  expect(authorization.startsWith('Bearer ')).toBe(true);
  return authorization.slice('Bearer '.length);
}

test('given two devices of one account, when the User closes it from one with the password, then the account is gone and the other device is asked to sign in again (main flow)', async ({
  page,
  browser,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await signIn(page, email);
  const otherContext = await browser.newContext({ serviceWorkers: 'block' });
  const other = await otherContext.newPage();
  await signIn(other, email);
  await openTheClosure(page);
  await expect(page.getByText(/deletes everything Mosaic's server keeps for it/u)).toBeVisible();
  await expect(page.getByText(/the vault folders on your devices, as plain files/u)).toBeVisible();
  const dialog = await askWithPassword(page);
  const closure = page.waitForRequest(isClosure);

  // Act
  await dialog.getByRole('button', { name: 'Close the account' }).click();

  // Assert
  await expect(page).toHaveURL(/\/sign-in$/u);
  await expect(page.getByRole('status').filter({ hasText: /^The account is closed/u })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Account', exact: true })).toHaveCount(0);
  // The closing device's token, not expired yet, no longer works.
  expect(await protectedStatus(await accessTokenOf(await closure))).toBe(401);
  // Step 5: the other device is told live, through its hub connection, and asks to sign in again.
  await expect(
    other.getByRole('alert').filter({
      hasText: 'The account was closed on another device: this device is signed out, and holds nothing of it any more.',
    }),
  ).toBeVisible();
  await expect(other).toHaveURL(/\/sign-in$/u);
  await other.reload();
  await expect(other.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await otherContext.close();
});

test('given two-factor authentication, when the User closes the account with the password and the code, then it is closed', async ({
  page,
}) => {
  // Arrange
  await signIn(page, `two-factor.${randomUUID()}@example.com`);
  await openTheClosure(page);
  await (await askWithPassword(page)).getByRole('button', { name: 'Close the account' }).click();
  await page.getByLabel('Code', { exact: true }).fill('000000');
  await page.getByRole('button', { name: 'Close the account', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('The code is wrong or was already used. Nothing was deleted.');

  // Act
  await page.getByLabel('Code', { exact: true }).fill(CODE);
  await page.getByRole('button', { name: 'Close the account', exact: true }).click();

  // Assert
  await expect(page).toHaveURL(/\/sign-in$/u);
  await expect(page.getByRole('status').filter({ hasText: /^The account is closed/u })).toBeVisible();
});

test('given a wrong password, when the User confirms, then nothing is deleted and the app says why (AF-01)', async ({
  page,
}) => {
  // Arrange
  await signIn(page, `known.${randomUUID()}@example.com`);
  await openTheClosure(page);
  const dialog = await askWithPassword(page, 'not the password');

  // Act
  await dialog.getByRole('button', { name: 'Close the account' }).click();

  // Assert
  await expect(page.getByRole('alert')).toHaveText('The password is wrong. Nothing was deleted.');
  await expect(page).toHaveURL(/\/account\/close$/u);
  await page.getByRole('link', { name: 'Keep the account' }).click();
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  await expect(page.locator('dt', { hasText: 'Email' })).toBeVisible();
});

test('given the confirmation, when the User cancels, then nothing is sent (AF-02)', async ({ page }) => {
  // Arrange
  await signIn(page, `known.${randomUUID()}@example.com`);
  await openTheClosure(page);
  const dialog = await askWithPassword(page);
  let sent = false;
  page.on('request', (request) => {
    sent ||= isClosure(request);
  });

  // Act
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Assert
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/account\/close$/u);
  expect(sent).toBe(false);
});

test('given the device offline, when the User confirms, then the app says closing needs a connection (AF-04)', async ({
  page,
}) => {
  // Arrange
  await signIn(page, `known.${randomUUID()}@example.com`);
  await openTheClosure(page);
  const dialog = await askWithPassword(page);
  await page.route(`**${ACCOUNT_PATH}`, (route) =>
    route.request().method() === 'DELETE' ? route.abort('internetdisconnected') : route.continue(),
  );

  // Act
  await dialog.getByRole('button', { name: 'Close the account' }).click();

  // Assert
  await expect(page.getByRole('alert')).toHaveText(
    'Closing the account needs a connection to the server, and this device cannot reach it. Nothing was deleted.',
  );
  await page.unroute(`**${ACCOUNT_PATH}`);
  await page.getByRole('link', { name: 'Keep the account' }).click();
  await expect(page.locator('dt', { hasText: 'Email' })).toBeVisible();
});
