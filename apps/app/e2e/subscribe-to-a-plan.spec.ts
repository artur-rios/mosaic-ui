import { randomUUID } from 'node:crypto';

import { expect, test, type Browser } from '@playwright/test';

import { E2E_PADDLE } from './support/environment';
import { createNote, editorOf, openNote, openNotes, PASSPHRASE, syncStatus } from './support/notes';
import { createVaultWithoutPlan, fakePaddleCheckout, KEYS_MADE, signIn } from './support/paid-server';
import { PAID_ORIGIN } from './support/web-origin';

// UC-72, subscribing to a plan, against the suite's server that takes payments (support/environment.ts): its own
// mosaic-api with payments on, which calls the fake Paddle (support/fake-paddle.mjs), and the app built for its origin.
// A User signs in there and creates the vault: its first sync is refused for want of a plan, and the app says so, in
// the sync status and in Account › Plans (D5). A note written meanwhile stays on the device. The User subscribes:
// the server starts Paddle's checkout with the account's public identifier alone, and the app opens the web host's
// checkout page in a new tab, which loads Paddle.js. Paddle.js is the journeys' stand-in, served in its place from
// Paddle's CDN address: its Pay button pays the transaction at the fake Paddle, which notifies the server, signed as
// Paddle signs. The app shows the plan as SubscriptionChanged arrives, and the note goes up at once (D4): a second
// device of the account reads it from the server.

test.use({ serviceWorkers: 'block' });

/** A second device of `email`'s account, on the paid server, holding the vault's keys, on the notes area. */
async function secondDevice(browser: Browser, email: string) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await signIn(page, email, /\/vault\/unlock$/u);
  await page.getByLabel('Vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page).toHaveURL(/\/$/u, KEYS_MADE);
  await expect(syncStatus(page)).toContainText('Synced.', KEYS_MADE);
  await openNotes(page);
  return { context, page };
}

test('given a User of a server that takes payments, when they subscribe and pay in the checkout, then the app shows the plan and the waiting note syncs (main flow)', async ({
  page,
  context,
  browser,
  request,
}) => {
  // Arrange
  await fakePaddleCheckout(context, request);
  const email = `known.${randomUUID()}@example.com`;
  await createVaultWithoutPlan(page, email);
  const status = syncStatus(page);
  await expect(status).toContainText('Syncing through this server needs an active subscription', KEYS_MADE);
  await openNotes(page);
  await createNote(page, 'Paid', 'Sent once a plan is paid.');
  await expect(status).toContainText('Syncing through this server needs an active subscription');
  await status.getByRole('link', { name: 'See plans' }).click();
  await expect(page).toHaveURL(/\/account\/plans$/u);
  await expect(page.getByText('Syncing through this server needs a plan.', { exact: false })).toBeVisible();

  // Act
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Subscribe to Sync Plus, monthly' }).click();
  const checkout = await opened;
  await expect(page.getByRole('status').filter({ hasText: 'Waiting for Paddle to confirm the payment' })).toBeVisible();
  await expect(checkout).toHaveURL(new RegExp(`^${PAID_ORIGIN}/checkout\\?_ptxn=txn_[a-z0-9]{26}$`, 'u'));
  const paddle = checkout.getByRole('region', { name: "Paddle's checkout" });
  await expect(paddle).toHaveAttribute('data-environment', 'sandbox');
  await expect(paddle).toHaveAttribute('data-token', E2E_PADDLE.clientToken);
  await paddle.getByRole('button', { name: 'Pay' }).click();

  // Assert
  await expect(checkout.getByRole('status')).toHaveText(/^Payment received\./u);
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Subscribe to / })).toHaveCount(0);
  await expect(status).toContainText('Synced.', KEYS_MADE);
  const other = await secondDevice(browser, email);
  await openNote(other.page, 'Paid');
  await expect(editorOf(other.page, 'Paid')).toContainText('Sent once a plan is paid.');
  await other.context.close();
});
