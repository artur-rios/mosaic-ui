import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openApp } from './support/first-open';

// UC-07, viewing the account, through the web app, mosaic-api and the fake Heimdall: the device signs in with a
// password, mosaic-api copies the identity's name and email from Heimdall, and the account screen shows them with the
// creation date and the storage against the self-hosted quota (the server runs without payments: no plan). Offline,
// the screen shows the details it last received and says they may be out of date (AF-01). The service worker is kept
// out, so the offline journey's interception sees the app's own request.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const ACCOUNT_PATH = '/api/accounts/me';

async function signIn(page: Page): Promise<string> {
  const email = `known.${randomUUID()}@example.com`;
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
  return email;
}

/** The value of the account screen's detail named `term`. */
function detail(page: Page, term: string) {
  return page.locator('dt', { hasText: new RegExp(`^${term}$`, 'u') }).locator('xpath=following-sibling::dd[1]');
}

test('given a signed-in device, when the User opens the account screen, then it shows the name, email, creation date and storage (main flow)', async ({
  page,
}) => {
  // Arrange
  const email = await signIn(page);
  const today = new Intl.DateTimeFormat('en', { dateStyle: 'long' }).format(new Date());

  // Act
  await page.getByRole('link', { name: 'Account', exact: true }).click();

  // Assert
  await expect(page).toHaveURL(/\/account$/u);
  await expect(page.getByRole('heading', { name: 'Your account' })).toBeVisible();
  await expect(detail(page, 'Name')).toHaveText('Ada Lovelace');
  await expect(detail(page, 'Email')).toHaveText(email);
  await expect(detail(page, 'Created')).toHaveText(today);
  await expect(detail(page, 'Storage')).toHaveText('0 B of 5 GB stored');
  // A server without payments has no plans (FR-BL-14).
  await expect(page.locator('dt', { hasText: 'Plan' })).toHaveCount(0);
  await expect(page.getByText(/may be out of date/u)).toHaveCount(0);
  const links = page.getByRole('navigation', { name: 'Account' });
  await expect(links.getByRole('link', { name: 'Devices' })).toHaveAttribute('href', '/devices');
  await expect(links.getByRole('link', { name: 'Change the vault passphrase' })).toBeVisible();
  await expect(links.getByRole('link', { name: 'Close the account' })).toBeVisible();
  // The privacy notice is linked from the account screen (FR-AC-16).
  await links.getByRole('link', { name: 'Privacy notice' }).click();
  await expect(page).toHaveURL(/\/privacy$/u);
  await expect(page.getByRole('heading', { name: 'Privacy notice' })).toBeVisible();
});

test('given details received before, when the device is offline and the account screen opens, then it shows them and says they may be out of date (AF-01)', async ({
  page,
}) => {
  // Arrange
  const email = await signIn(page);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(detail(page, 'Email')).toHaveText(email);
  await page.route(`**${ACCOUNT_PATH}`, (route) => route.abort('internetdisconnected'));
  await page.getByRole('link', { name: 'Mosaic' }).click();

  // Act
  await page.getByRole('link', { name: 'Account', exact: true }).click();

  // Assert
  await expect(page).toHaveURL(/\/account$/u);
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: /^You are offline\. These details were received on .+ and may be out of date\.$/u }),
  ).toBeVisible();
  await expect(detail(page, 'Name')).toHaveText('Ada Lovelace');
  await expect(detail(page, 'Email')).toHaveText(email);
});

test('given details received before, when the User signs out, then nothing of the account is shown offline after the next sign-in', async ({
  page,
}) => {
  // Arrange
  await signIn(page);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(detail(page, 'Name')).toHaveText('Ada Lovelace');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/u);
  // Offline from the sign-in on: the app reads the account's details once signed in, which would keep them again.
  await page.route(`**${ACCOUNT_PATH}`, (route) => route.abort('internetdisconnected'));
  await signIn(page);

  // Act
  await page.getByRole('link', { name: 'Account', exact: true }).click();

  // Assert
  await expect(page.getByRole('alert')).toHaveText(
    'The server cannot be reached, and this device has no account details from before.',
  );
  await expect(page.locator('dt')).toHaveCount(0);
});
