import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openApp } from './support/first-open';

// UC-01, registering with an invitation, through the web app, mosaic-api and the fake Heimdall
// (support/fake-heimdall.mjs says which values make it answer what). Each journey uses its own invitation code.

const PASSWORD = 'correct horse battery';

function newCode(): string {
  return `VALID-${randomUUID()}`;
}

function newEmail(): string {
  return `ada.${randomUUID()}@example.com`;
}

async function fillIn(page: Page, { name = 'Ada Lovelace', email = newEmail(), password = PASSWORD } = {}) {
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
}

async function acceptAndSubmit(page: Page) {
  await page.getByRole('checkbox', { name: 'I have read and accept the privacy notice' }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
}

test('given a valid invitation, when the visitor registers, then the device is signed in and goes on to create the vault', async ({
  page,
}) => {
  // Arrange
  await openApp(page, `/invitation?code=${newCode()}`);
  await expect(page.getByRole('heading', { name: 'Privacy notice' })).toBeVisible();
  await fillIn(page);

  // Act
  await acceptAndSubmit(page);

  // Assert
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test('given the privacy notice not accepted, when the form is filled in, then it cannot be submitted (AF-06)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, `/invitation?code=${newCode()}`);

  // Act
  await fillIn(page);

  // Assert
  await expect(page.getByRole('button', { name: 'Create account' })).toBeDisabled();
});

test('given an invalid invitation code, when the link is opened, then the app says it cannot be used and offers no form (AF-01)', async ({
  page,
}) => {
  // Act
  await openApp(page, '/invitation?code=NOT-AN-INVITATION');

  // Assert
  await expect(page.getByRole('alert')).toContainText('This invitation cannot be used');
  await expect(page.getByRole('form', { name: 'Register' })).toHaveCount(0);
});

test('given a password that is too short, when submitted, then the password field says why (AF-02)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, `/invitation?code=${newCode()}`);
  await fillIn(page, { password: 'short' });

  // Act
  await acceptAndSubmit(page);

  // Assert
  await expect(page.getByText('Your password needs at least 8 characters.')).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true');
});

test('given an address that already has an account, when submitted, then the app says to sign in instead (AF-03)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, `/invitation?code=${newCode()}`);
  await fillIn(page, { email: 'taken@example.com' });

  // Act
  await acceptAndSubmit(page);

  // Assert
  await expect(page.getByRole('alert')).toHaveText('This email already has a Mosaic account. Sign in instead.');
});

test('given Heimdall unavailable, when submitted, then the app says registration is unavailable (AF-04)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, `/invitation?code=${newCode()}`);
  await fillIn(page, { email: `heimdall-down@${randomUUID()}.example.com` });

  // Act
  await acceptAndSubmit(page);

  // Assert
  await expect(page.getByRole('alert')).toHaveText('Registration is unavailable right now. Try again later.');
});

test('given too many attempts, when submitted, then the app asks to wait (AF-05)', async ({ page }) => {
  // Arrange
  await openApp(page, `/invitation?code=${newCode()}`);
  await fillIn(page, { email: `busy@${randomUUID()}.example.com` });

  // Act
  await acceptAndSubmit(page);

  // Assert
  await expect(page.getByRole('alert')).toHaveText('Too many attempts. Wait 30 seconds and try again.');
});
