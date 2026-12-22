import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openApp } from './support/first-open';

// UC-02, signing in with a password, through the web app, mosaic-api and the fake Heimdall
// (support/fake-heimdall.mjs says which addresses make it answer what). Each journey signs in with an address of
// its own, so the server's per-address limit never meets another journey's attempts.

const PASSWORD = 'correct horse battery';

async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('given an identity of the scope, when it signs in from the home screen, then the device is signed in and goes on to create the vault', async ({
  page,
}) => {
  // Arrange
  await openApp(page, '/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeVisible();

  // Act
  await signIn(page, `known.${randomUUID()}@example.com`);

  // Assert
  await expect(page.getByRole('heading', { name: 'Create your vault' })).toBeVisible();
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test('given two-factor authentication, when the code is entered after a wrong one, then the device is signed in (AF-01, AF-05)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, '/sign-in');
  await signIn(page, `two-factor.${randomUUID()}@example.com`);
  const challenge = page.getByRole('form', { name: 'Two-factor code' });
  await expect(challenge).toBeVisible();
  await page.getByLabel('Code', { exact: true }).fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toHaveText('The code is wrong or was already used.');

  // Act
  await page.getByLabel('Code', { exact: true }).fill('246810');
  await page.getByRole('button', { name: 'Verify' }).click();

  // Assert
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test('given a wrong password, when signed in, then the app says the email or password is wrong (AF-02)', async ({
  page,
}) => {
  // Arrange
  await openApp(page, '/sign-in');

  // Act
  await signIn(page, `known.${randomUUID()}@example.com`, 'not the password');

  // Assert
  await expect(page.getByRole('alert')).toHaveText('The email or password is wrong.');
  await expect(page.getByRole('form', { name: 'Sign in' })).toBeVisible();
});

test('given too many attempts, when signed in, then the app asks to wait (AF-07)', async ({ page }) => {
  // Arrange
  await openApp(page, '/sign-in');

  // Act
  await signIn(page, `busy@${randomUUID()}.example.com`);

  // Assert
  await expect(page.getByRole('alert')).toHaveText('Too many attempts. Wait 30 seconds and try again.');
});
