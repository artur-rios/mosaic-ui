import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { openApp } from './support/first-open';
import { hasResetLink, lastResetLink } from './support/mailbox';

// UC-04, resetting a forgotten password, through the web app, mosaic-api and the fake Heimdall, which "mails" its
// reset links to the journeys' mailbox (support/mailbox.ts) instead of an inbox. Each journey uses an address of its
// own, so the server's per-address limit never meets another journey's requests. The server's owner asks with "I am
// the server's owner" ticked: the server names Mosaic's scope as its Scope Admin's (Heimdall FR-PR-09, UC-77), and the
// link opens the app's own page, as a User's does. An owner. address is also a User of the scope; only the owner's
// password changes.

const NEW_PASSWORD = 'a brand new password';

async function askForALink(page: Page, email: string, { owner = false }: { owner?: boolean } = {}) {
  await openApp(page, '/sign-in');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  if (owner) {
    await page.getByRole('checkbox', { name: "I am the server's owner" }).check();
  }
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'If this email has a Mosaic account, a link to reset its password is on its way. Open it to choose a new password.',
  );
}

test('given a forgotten password, when a link is asked for and the new password set through it, then the password changes, the passphrase does not, and the new password signs in', async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await askForALink(page, email);
  const link = await lastResetLink(email);

  // Act
  await openApp(page, link);
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set the new password' }).click();

  // Assert
  await expect(page.getByRole('status')).toHaveText(
    'Your password has changed. Your vault passphrase has not: unlock your vault with it as before.',
  );
  await page.getByRole('link', { name: 'Sign in with your new password' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test("given the server's owner's forgotten password, when a link is asked for as the owner and the new password set through the app's page, then the owner signs in with it and the User of the same address does not (UC-77)", async ({
  page,
}) => {
  // Arrange
  const email = `owner.${randomUUID()}@example.com`;
  await askForALink(page, email, { owner: true });
  const link = await lastResetLink(email);

  // Act
  await openApp(page, link);
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set the new password' }).click();

  // Assert
  await expect(page.getByRole('status')).toHaveText(
    'Your password has changed. Your vault passphrase has not: unlock your vault with it as before.',
  );
  await page.getByRole('link', { name: 'Sign in with your new password' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('The email or password is wrong.');
  await page.getByRole('checkbox', { name: "Sign in as the server's owner" }).check();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/vault\/new$/u);
});

test('given an address with no account, when a link is asked for, then the app answers as for one with an account and nothing is mailed', async ({
  page,
}) => {
  // Arrange
  const email = `nobody.${randomUUID()}@example.com`;

  // Act
  await askForALink(page, email);

  // Assert
  expect(await hasResetLink(email)).toBe(false);
});

test('given a link already used, when opened again, then the app says it no longer works and offers another (AF-01)', async ({
  page,
}) => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await askForALink(page, email);
  const link = await lastResetLink(email);
  await openApp(page, link);
  await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set the new password' }).click();
  await expect(page.getByRole('status')).toBeVisible();

  // Act
  await openApp(page, link);
  await page.getByLabel('New password', { exact: true }).fill('yet another password');
  await page.getByRole('button', { name: 'Set the new password' }).click();

  // Assert
  await expect(page.getByRole('alert')).toHaveText(
    'This link no longer works: it may have expired or been used already.',
  );
  await page.getByRole('link', { name: 'Ask for a new link' }).click();
  await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
});
