import { expect, type BrowserContext, type APIRequestContext, type Page } from '@playwright/test';

import { openApp } from './first-open';
import { PASSPHRASE } from './notes';
import { PAID_ORIGIN } from './web-origin';

// The journeys on the suite's server that takes payments (support/environment.ts): its own mosaic-api with payments
// on, which calls the fake Paddle (support/fake-paddle.mjs), and the app built for its origin (UC-72, UC-73).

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
