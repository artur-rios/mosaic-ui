import { randomUUID } from 'node:crypto';

import { expect, type BrowserContext, type APIRequestContext, type Page } from '@playwright/test';

import { openApp } from './first-open';
import { PASSPHRASE, syncStatus } from './notes';
import { MONETA_PUBLIC_URL, PAID_ORIGIN } from './web-origin';

// The journeys on the suite's server that takes payments (support/environment.ts): its own mosaic-api with payments
// on, which calls the fake Moneta (support/fake-moneta.mjs), and the app built for its origin (UC-72 to UC-76).

export const PASSWORD = 'correct horse battery';
export const KEYS_MADE = { timeout: 30_000 };

/** The fake Moneta, as the suite's global setup started it. */
export function monetaUrl(): string {
  const url = process.env.MOSAIC_E2E_MONETA_URL;
  if (url === undefined) {
    throw new Error('MOSAIC_E2E_MONETA_URL is not set: run the journeys through the suite.');
  }
  return url;
}

/**
 * Sends what `context` asks of Moneta's public host to the fake Moneta: its checkout and customer area, as the server
 * links to them. A redirect the fake answers, back to Mosaic, is the browser's to follow, as from Moneta's own pages.
 */
export async function routeMoneta(context: BrowserContext): Promise<void> {
  await context.route(`${MONETA_PUBLIC_URL}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({ url: `${monetaUrl()}${pathname}${search}`, maxRedirects: 0 });
    await route.fulfill({ response });
  });
}

/** What the fake Moneta's control `path` answers (support/fake-moneta.mjs). */
async function control<T>(request: APIRequestContext, path: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const answer =
    method === 'GET' ? await request.get(`${monetaUrl()}${path}`) : await request.post(`${monetaUrl()}${path}`);
  expect(answer.status()).toBe(200);
  return ((await answer.json()) as { data: T }).data;
}

/** The request bodies of the checkouts the server opened at the fake Moneta, in order. */
export function checkoutsOpened(request: APIRequestContext): Promise<Record<string, unknown>[]> {
  return control(request, '/_e2e/checkouts');
}

/** The request bodies of the customer area's session links the server asked the fake Moneta for, in order. */
export function sessionLinksAsked(request: APIRequestContext): Promise<unknown[]> {
  return control(request, '/_e2e/session-links');
}

/** The subscription that paying the checkout `checkoutId` created at the fake Moneta. */
export async function subscriptionOf(request: APIRequestContext, checkoutId: string): Promise<string> {
  const { subscriptionId } = await control<{ subscriptionId: string | null }>(request, `/_e2e/checkouts/${checkoutId}`);
  if (subscriptionId === null) {
    throw new Error('The checkout was not paid.');
  }
  return subscriptionId;
}

/** The bodies of the changes the server asked the fake Moneta for, of the subscription `subscriptionId`. */
export function changesOf(request: APIRequestContext, subscriptionId: string): Promise<unknown[]> {
  return control(request, `/_e2e/subscriptions/${subscriptionId}/changes`);
}

/**
 * A renewal's payment of `subscriptionId` fails, as Moneta's dunning sees it (FR-BL-15): `past-due` while it is being
 * retried, `suspend` once it gives up, the bill overdue. Answers once the server has the event.
 */
export async function dunning(
  request: APIRequestContext,
  subscriptionId: string,
  step: 'past-due' | 'suspend',
): Promise<void> {
  await control(request, `/_e2e/subscriptions/${subscriptionId}/${step}`, 'POST');
}

/** The id of the checkout open in `checkout`, once the tab is on Moneta's checkout. */
export async function checkoutIdOf(checkout: Page): Promise<string> {
  const address = new RegExp(`^${MONETA_PUBLIC_URL.replaceAll('.', '\\.')}/checkout/(chk_[a-z0-9]{24})$`, 'u');
  await expect(checkout).toHaveURL(address);
  return address.exec(checkout.url())?.[1] ?? '';
}

/** Pays, on Moneta's checkout in `checkout`, and is back on Mosaic's page that says the payment was received. */
export async function payOnCheckout(checkout: Page): Promise<void> {
  await checkout.getByRole('region', { name: "Moneta's checkout" }).getByRole('button', { name: 'Pay' }).click();
  await expect(checkout).toHaveURL(`${PAID_ORIGIN}/subscribed`);
  await expect(checkout.getByRole('heading', { name: 'Payment received' })).toBeVisible();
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
 * A new account on the paid server, subscribed to Sync Plus, monthly, on Account › Plans, paid on the fake Moneta's
 * checkout: the subscription the payment created there.
 */
export async function subscribed(page: Page, context: BrowserContext, request: APIRequestContext): Promise<string> {
  await routeMoneta(context);
  await createVaultWithoutPlan(page, `known.${randomUUID()}@example.com`);
  const status = syncStatus(page);
  await expect(status).toContainText('Syncing through this server needs an active subscription', KEYS_MADE);
  await status.getByRole('link', { name: 'See plans' }).click();
  await expect(page).toHaveURL(/\/account\/plans$/u);
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Subscribe to Sync Plus, monthly' }).click();
  const checkout = await opened;
  const checkoutId = await checkoutIdOf(checkout);
  await payOnCheckout(checkout);
  await checkout.close();
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  return subscriptionOf(request, checkoutId);
}

/**
 * Opens the customer area from Account › Plans' Billing with its button `button`: the tab it opened, on the fake
 * Moneta's customer area.
 */
export async function openCustomerArea(page: Page, context: BrowserContext, button = 'Manage billing'): Promise<Page> {
  const opened = context.waitForEvent('page');
  await page.getByRole('region', { name: 'Billing' }).getByRole('button', { name: button }).click();
  const area = await opened;
  await expect(area.getByRole('region', { name: "Moneta's customer area" })).toBeVisible();
  return area;
}

/** Does `action` in the customer area open in `area`, and waits for the customer area to say it was done. */
export async function inCustomerArea(area: Page, action: string, done: string): Promise<void> {
  const customerArea = area.getByRole('region', { name: "Moneta's customer area" });
  await customerArea.getByRole('button', { name: action }).click();
  await expect(customerArea.getByRole('status')).toHaveText(done);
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
