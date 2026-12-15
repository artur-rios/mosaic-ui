import { randomUUID } from 'node:crypto';

import { expect, type BrowserContext, type APIRequestContext, type Page } from '@playwright/test';

import { openApp } from './first-open';
import { PASSPHRASE, syncStatus } from './notes';
import { PAID_ORIGIN } from './web-origin';

// The journeys on the suite's server that takes payments (support/environment.ts): its own mosaic-api with payments
// on, which calls the fake Paddle (support/fake-paddle.mjs), and the app built for its origin (UC-72 to UC-74).

export const PASSWORD = 'correct horse battery';
export const KEYS_MADE = { timeout: 30_000 };

/** Paddle.js's address on Paddle's CDN, where the journeys serve their stand-in instead. */
export const PADDLE_JS = 'https://cdn.paddle.com/paddle/v2/paddle.js';

/**
 * The journeys' Paddle.js: Paddle.Initialize opens the checkout for the page's `_ptxn`, as Paddle.js does for the
 * default payment link, as a Pay button in the page; paying calls the binding that pays at the fake Paddle, then tells
 * the page `checkout.completed`, as Paddle's checkout does.
 */
export const FAKE_PADDLE_JS = `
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
export function paddleUrl(): string {
  const url = process.env.MOSAIC_E2E_PADDLE_URL;
  if (url === undefined) {
    throw new Error('MOSAIC_E2E_PADDLE_URL is not set: run the journeys through the suite.');
  }
  return url;
}

export async function signIn(page: Page, email: string, landing: RegExp) {
  await openApp(page, `${PAID_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(landing);
}

/** The vault's keys, created on the paid server: its first sync, the Inbox's, is refused for want of a plan. */
export async function createVaultWithoutPlan(page: Page, email: string) {
  await signIn(page, email, /\/vault\/new$/u);
  await page.getByLabel('Vault passphrase', { exact: true }).fill(PASSPHRASE);
  await page.getByLabel('Repeat the vault passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: "Create the vault's keys" }).click();
  await expect(page.getByLabel('Recovery key', { exact: true })).toBeVisible(KEYS_MADE);
  await page.getByRole('checkbox', { name: 'I saved the recovery key somewhere safe' }).check();
  await page.getByRole('button', { name: 'Turn on sync' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
}

/**
 * Serves the journeys' Paddle.js in `context`, whose Pay button pays at the fake Paddle; the transactions paid are
 * pushed to the list answered, in the order they were.
 */
export async function fakePaddleCheckout(context: BrowserContext, request: APIRequestContext): Promise<string[]> {
  const paid: string[] = [];
  await context.route(PADDLE_JS, (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_PADDLE_JS }),
  );
  await context.exposeFunction('mosaicE2ePay', async (transactionId: string) => {
    const answer = await request.post(`${paddleUrl()}/transactions/${transactionId}/pay`);
    expect(answer.status()).toBe(200);
    paid.push(transactionId);
  });
  return paid;
}

/** The PATCH bodies the server sent the fake Paddle for the subscription that paying `transactionId` created. */
export async function patchesOf(request: APIRequestContext, transactionId: string): Promise<unknown[]> {
  const answer = await request.get(`${paddleUrl()}/_e2e/transactions/${transactionId}/patches`);
  expect(answer.status()).toBe(200);
  return ((await answer.json()) as { data: unknown[] }).data;
}

/** A new account on the paid server, subscribed to Sync Plus, monthly, on Account › Plans: its paid transaction. */
export async function subscribed(page: Page, context: BrowserContext, request: APIRequestContext): Promise<string> {
  const paid = await fakePaddleCheckout(context, request);
  await createVaultWithoutPlan(page, `known.${randomUUID()}@example.com`);
  const status = syncStatus(page);
  await expect(status).toContainText('Syncing through this server needs an active subscription', KEYS_MADE);
  await status.getByRole('link', { name: 'See plans' }).click();
  await expect(page).toHaveURL(/\/account\/plans$/u);
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Subscribe to Sync Plus, monthly' }).click();
  const checkout = await opened;
  await checkout.getByRole('region', { name: "Paddle's checkout" }).getByRole('button', { name: 'Pay' }).click();
  await expect(checkout.getByRole('status')).toHaveText(/^Payment received\./u);
  await checkout.close();
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  const [transactionId] = paid;
  if (transactionId === undefined) {
    throw new Error('No transaction was paid.');
  }
  return transactionId;
}

/** The sandbox customer portal's address, where the journeys serve their stand-in for Paddle's portal (UC-74). */
export const PADDLE_PORTAL = 'https://sandbox-customer-portal.paddle.com/**';

/**
 * The journeys' customer portal: a region named for Paddle's portal, saying which page the link opened, with a
 * Cancel subscription button on a link to cancel, which cancels through the binding at the fake Paddle as the portal
 * does: at the period's end.
 */
const FAKE_PORTAL = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Customer portal</title></head>
  <body>
    <section aria-label="Paddle's customer portal">
      <p role="status"></p>
    </section>
    <script>
      const action = new URLSearchParams(window.location.search).get('action');
      const portal = document.querySelector('section');
      portal.querySelector('p').textContent = action;
      if (action === 'cancel_subscription') {
        const cancel = document.createElement('button');
        cancel.textContent = 'Cancel subscription';
        cancel.addEventListener('click', async () => {
          await window.mosaicE2ePortalCancel(window.location.href);
          portal.querySelector('p').textContent = 'Subscription cancelled';
        });
        portal.append(cancel);
      }
    </script>
  </body>
</html>`;

/** Serves the journeys' customer portal in `context`, whose Cancel subscription cancels at the fake Paddle. */
export async function fakePaddlePortal(context: BrowserContext, request: APIRequestContext): Promise<void> {
  await context.route(PADDLE_PORTAL, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_PORTAL }),
  );
  await context.exposeFunction('mosaicE2ePortalCancel', async (url: string) => {
    const answer = await request.post(`${paddleUrl()}/_e2e/portal/cancel`, { data: { url } });
    expect(answer.status()).toBe(200);
  });
}

/** The bodies of the customer portal's sessions the server asked the fake Paddle for. */
export async function portalSessions(request: APIRequestContext): Promise<unknown[]> {
  const answer = await request.get(`${paddleUrl()}/_e2e/portal-sessions`);
  expect(answer.status()).toBe(200);
  return ((await answer.json()) as { data: unknown[] }).data;
}

/**
 * Paddle refunds the first payment of the subscription that paying `transactionId` created, in full, as its support
 * does when a buyer asks within 14 days (UC-74 AF-02), and tells the server: the subscription ends at once (UC-76).
 */
export async function refunded(request: APIRequestContext, transactionId: string): Promise<void> {
  const found = await request.get(`${paddleUrl()}/_e2e/transactions/${transactionId}/subscription`);
  expect(found.status()).toBe(200);
  const { id } = ((await found.json()) as { data: { id: string } }).data;
  const refund = await request.post(`${paddleUrl()}/_e2e/subscriptions/${id}/refund`);
  expect(refund.status()).toBe(200);
}

/** The account's subscription each time the app read it from the server, as the server answered it, in order. */
export function subscriptionsRead(page: Page): { vaultDeletesAt?: string | null }[] {
  const read: { vaultDeletesAt?: string | null }[] = [];
  page.on('response', (response) => {
    if (response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/subscription') {
      void response
        .json()
        .then((body: { data?: { vaultDeletesAt?: string | null } }) => {
          read.push(body.data ?? {});
        })
        .catch(() => undefined);
    }
  });
  return read;
}
