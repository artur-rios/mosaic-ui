import { randomUUID } from 'node:crypto';

import { expect, test, type Page, type Request } from '@playwright/test';

import { protectedStatus } from './support/device-session';
import { openApp } from './support/first-open';

// UC-06, signing out, through the web app, mosaic-api and the fake Heimdall: the device signs in with a password,
// then signs out from the header. The access token the sign-out carried is checked against the server afterwards,
// compared by status only, so no failure message ever shows it. The service worker is kept out, so the offline
// journey's interception sees the app's own request.

test.use({ serviceWorkers: 'block' });

const PASSWORD = 'correct horse battery';
const SIGN_OUT_PATH = '/api/sessions/current';

async function signIn(page: Page) {
  await openApp(page, '/sign-in');
  await page.getByLabel('Email').fill(`known.${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
}

/** The access token a sign-out request carried, read from its Authorization header. */
async function accessTokenOf(request: Request): Promise<string> {
  const authorization = (await request.headerValue('authorization')) ?? '';
  expect(authorization.startsWith('Bearer ')).toBe(true);
  return authorization.slice('Bearer '.length);
}

function isSignOut(request: Request): boolean {
  return request.method() === 'DELETE' && new URL(request.url()).pathname === SIGN_OUT_PATH;
}

test('given a signed-in device, when the User signs out, then the server ends its session, its secrets are gone and the sign-in screen shows', async ({
  page,
}) => {
  // Arrange
  await signIn(page);
  // The session is kept in the browser's secure storage: a reload finds it.
  await page.reload();
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  const request = page.waitForRequest(isSignOut);
  const response = page.waitForResponse((answer) => isSignOut(answer.request()));

  // Act
  await signOut.click();

  // Assert
  await expect(page.getByRole('status')).toHaveText('This device is signed out.');
  await expect(page).toHaveURL(/\/sign-in$/u);
  await expect(page.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeVisible();
  expect((await response).status()).toBe(200);
  // The access token has not expired, yet the server no longer accepts it (FR-AC-12).
  expect(await protectedStatus(await accessTokenOf(await request))).toBe(401);
  // Nothing of the session is left in the browser: a reload finds the device signed out.
  await page.reload();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test('given the device offline, when the User signs out, then it is signed out on the device and the server session is left to expire (AF-02)', async ({
  page,
}) => {
  // Arrange
  await signIn(page);
  const seen: { token?: string } = {};
  await page.route(`**${SIGN_OUT_PATH}`, async (route) => {
    seen.token = await accessTokenOf(route.request());
    await route.abort('internetdisconnected');
  });

  // Act
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Assert
  await expect(page.getByRole('status')).toHaveText(
    "This device is signed out. The server could not be reached, so this device's session ends when it expires, or when you remove this device from another one.",
  );
  await expect(page).toHaveURL(/\/sign-in$/u);
  // The server never heard of the sign-out: the session still works until it expires or is removed (UC-14).
  expect(seen.token).toBeDefined();
  expect(await protectedStatus(seen.token ?? '')).toBe(200);
  await page.unroute(`**${SIGN_OUT_PATH}`);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
});
