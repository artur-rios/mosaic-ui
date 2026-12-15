import { randomUUID } from 'node:crypto';

import { expect, test, type Browser, type Page } from '@playwright/test';

import { E2E_PADDLE } from './support/environment';
import { openApp } from './support/first-open';
import { createNote, editorOf, openNote, openNotes, PASSPHRASE, syncStatus } from './support/notes';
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

const PASSWORD = 'correct horse battery';
const PADDLE_JS = 'https://cdn.paddle.com/paddle/v2/paddle.js';
const KEYS_MADE = { timeout: 30_000 };

/**
 * The journeys' Paddle.js: Paddle.Initialize opens the checkout for the page's `_ptxn`, as Paddle.js does for the
 * default payment link, as a Pay button in the page; paying calls the binding that pays at the fake Paddle, then tells
 * the page `checkout.completed`, as Paddle's checkout does.
 */
const FAKE_PADDLE_JS = `
window.Paddle = {
  environment: 'production',
  Environment: { set(environment) { window.Paddle.environment = environment; } },
  Initialize({ token, eventCallback }) {
    const transaction = new URLSearchParams(window.location.search).get('_ptxn');
    const checkout = document.createElement('section');
    checkout.setAttribute('aria-label', "Paddle's checkout");
    checkout.dataset.environment = window.Paddle.environment;
    checkout.dataset.token = token;
    const pay = document.createElement('button');
    pay.textContent = 'Pay';
    pay.addEventListener('click', async () => {
      await window.mosaicE2ePay(transaction);
      eventCallback({ name: 'checkout.completed' });
    });
    checkout.append(pay);
    document.body.append(checkout);
  },
};
`;

/** The fake Paddle, as the suite's global setup started it. */
function paddleUrl(): string {
  const url = process.env.MOSAIC_E2E_PADDLE_URL;
  if (url === undefined) {
    throw new Error('MOSAIC_E2E_PADDLE_URL is not set: run the journeys through the suite.');
  }
  return url;
}

async function signIn(page: Page, email: string, landing: RegExp) {
  await openApp(page, `${PAID_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/** The vault's keys, created on the paid server: its first sync, the Inbox's, is refused for want of a plan. */
async function createVaultWithoutPlan(page: Page, email: string) {
  await signIn(page, email, /\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
}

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
  await context.route(PADDLE_JS, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_PADDLE_JS }),
  );
  await context.exposeFunction('mosaicE2ePay', async (transactionId: string) => {
    const paid = await request.post(`${paddleUrl()}/transactions/${transactionId}/pay`);
    expect(paid.status()).toBe(200);
  });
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
