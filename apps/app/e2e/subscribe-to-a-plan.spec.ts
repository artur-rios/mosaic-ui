import { randomUUID } from 'node:crypto';

import { expect, test, type Browser } from '@playwright/test';

import { createNote, editorOf, openNote, openNotes, PASSPHRASE, syncStatus } from './support/notes';
import {
  checkoutIdOf,
  checkoutsOpened,
  createVaultWithoutPlan,
  KEYS_MADE,
  payOnCheckout,
  routeMoneta,
  signIn,
} from './support/paid-server';
import { PAID_ORIGIN } from './support/web-origin';

// UC-72, subscribing to a plan, against the suite's server that takes payments (support/environment.ts): its own
// mosaic-api with payments on, which calls the fake Moneta (support/fake-moneta.mjs), and the app built for its origin.
// A User signs in there and creates the vault: its first sync is refused for want of a plan, and the app says so, in
// the sync status and in Account › Plans (D5). A note written meanwhile stays on the device. The User subscribes: the
// server opens Moneta's hosted checkout with the account's signed reference alone, and the app opens its address in a
// new tab. Paying there makes the fake Moneta tell the server, signed as Moneta signs, and sends the tab back to the
// web host's page that says so. The app shows the plan as SubscriptionChanged arrives, and the note goes up at once
// (D4): a second device of the account reads it from the server. Leaving the checkout without paying sends the tab to
// the page that says nothing was charged (AF-03).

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
  await routeMoneta(context);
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
  await checkoutIdOf(checkout);
  await expect(
    page.getByRole('status').filter({ hasText: 'Waiting for the payment for Sync Plus, monthly to be confirmed.' }),
  ).toBeVisible();
  await payOnCheckout(checkout);

  // Assert
  await expect(checkout.getByRole('link', { name: 'Open Mosaic' })).toHaveAttribute('href', '/');
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Subscribe to / })).toHaveCount(0);
  await expect(status).toContainText('Synced.', KEYS_MADE);
  // The journeys run one at a time: the last checkout the fake opened is this one.
  const sent = (await checkoutsOpened(request)).at(-1);
  expect(sent).toEqual({
    priceId: 'price_e2e_syncplus_monthly',
    quantity: 1,
    reference: expect.stringMatching(/^[0-9a-f-]{36}$/u) as unknown,
    metadata: {
      billing_reference: sent?.reference,
      billing_reference_proof: expect.any(String) as unknown,
    },
    successUrl: `${PAID_ORIGIN}/subscribed`,
    cancelUrl: `${PAID_ORIGIN}/checkout-closed`,
  });
  const other = await secondDevice(browser, email);
  await openNote(other.page, 'Paid');
  await expect(editorOf(other.page, 'Paid')).toContainText('Sent once a plan is paid.');
  await other.context.close();
});

test('given a User on the checkout, when they go back to Mosaic without paying, then nothing is charged and they can subscribe again (AF-03)', async ({
  page,
  context,
}) => {
  // Arrange
  await routeMoneta(context);
  await createVaultWithoutPlan(page, `known.${randomUUID()}@example.com`);
  const status = syncStatus(page);
  await expect(status).toContainText('Syncing through this server needs an active subscription', KEYS_MADE);
  await status.getByRole('link', { name: 'See plans' }).click();
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Subscribe to Sync, yearly' }).click();
  const checkout = await opened;
  await checkoutIdOf(checkout);

  // Act
  await checkout
    .getByRole('region', { name: "Moneta's checkout" })
    .getByRole('link', { name: 'Back to Mosaic' })
    .click();
  await expect(checkout).toHaveURL(`${PAID_ORIGIN}/checkout-closed`);
  await expect(checkout.getByRole('main')).toContainText('You left the checkout without paying: nothing was charged.');
  await checkout.close();
  await page.getByRole('button', { name: 'I closed the checkout without paying' }).click();

  // Assert
  await expect(page.getByRole('heading', { name: 'Subscribe' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Waiting for the payment' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Subscribe to Sync, yearly' })).toBeEnabled();
  await expect(status).toContainText('Syncing through this server needs an active subscription');
});
