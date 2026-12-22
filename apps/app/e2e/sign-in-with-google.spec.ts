import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { fakeGoogle, newGoogleAccount, type GoogleAccount } from './support/fake-google';
import { openApp } from './support/first-open';

// UC-03, signing in with Google, through the web app, mosaic-api and the fake Heimdall, with Google's page faked
// in the browser (support/fake-google.ts). Each journey uses a Google account of its own, so the server's
// per-account limit never meets another journey's attempts.

async function continueWithGoogle(page: Page, account: GoogleAccount) {
  await page.getByRole('button', { name: 'Continue with Google' }).click();
  await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
  await page.getByRole('link', { name: `Continue as ${account.email}` }).click();
}

async function registerWithGoogle(page: Page, account: GoogleAccount, code = `VALID-${randomUUID()}`) {
  await openApp(page, `/invitation?code=${code}`);
  await expect(page.getByRole('heading', { name: 'Privacy notice' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
  await page.getByRole('checkbox', { name: 'I have read and accept the privacy notice' }).check();
  await continueWithGoogle(page, account);
}

test('given an invitation, when the visitor registers with Google, then the device is signed in and goes on to create the vault', async ({
  page,
}) => {
  // Arrange
  const account = newGoogleAccount();
  await fakeGoogle(page, account);

  // Act
  await registerWithGoogle(page, account);

  // Assert
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test('given a Google account that registered, when it signs in again from the sign-in screen, then a new token signs the device in (FR-GO-21)', async ({
  page,
}) => {
  // Arrange
  const account = newGoogleAccount();
  await fakeGoogle(page, account);
  await registerWithGoogle(page, account);
  await expect(page).toHaveURL(/\/vault\/new$/u);

  // Act
  await openApp(page, '/sign-in');
  await continueWithGoogle(page, account);

  // Assert
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test('given no invitation, when a new Google account signs in, then the app says Mosaic is invite-only (AF-01)', async ({
  page,
}) => {
  // Arrange
  const account = newGoogleAccount();
  await fakeGoogle(page, account);
  await openApp(page, '/sign-in');

  // Act
  await continueWithGoogle(page, account);

  // Assert
  await expect(page.getByRole('alert')).toHaveText(
    'Mosaic is invite-only for now. Use the link in your invitation to register.',
  );
  await expect(page).toHaveURL(/\/sign-in$/u);
});

test('given the person cancels at Google, when it comes back, then the sign-in screen is shown again with nothing wrong (AF-03)', async ({
  page,
}) => {
  // Arrange
  await fakeGoogle(page, newGoogleAccount());
  await openApp(page, '/sign-in');
  await page.getByRole('button', { name: 'Continue with Google' }).click();

  // Act
  await page.getByRole('link', { name: 'Cancel' }).click();

  // Assert
  await expect(page).toHaveURL(/\/sign-in$/u);
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('given an email that has a password account, when it registers with Google, then the app says to sign in with the password', async ({
  page,
}) => {
  // Arrange
  const account = { ...newGoogleAccount(), email: `known.${randomUUID()}@example.com` };
  await fakeGoogle(page, account);
  const code = `VALID-${randomUUID()}`;

  // Act
  await registerWithGoogle(page, account, code);

  // Assert
  await expect(page.getByRole('alert')).toHaveText('This email already has an account. Sign in with your password.');
  await expect(page).toHaveURL(new RegExp(`/invitation\\?code=${code}$`, 'u'));
});

test('given Heimdall unavailable, when signed in with Google, then the app says to try later (AF-02)', async ({
  page,
}) => {
  // Arrange
  const account = { ...newGoogleAccount(), email: `heimdall-down@${randomUUID()}.example.com` };
  await fakeGoogle(page, account);
  await openApp(page, '/sign-in');

  // Act
  await continueWithGoogle(page, account);

  // Assert
  await expect(page.getByRole('alert')).toHaveText('Signing in with Google is unavailable right now. Try again later.');
});
