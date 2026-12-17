import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { MONETA_PUBLIC_URL, PAID_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-74 through the built executable, against the suite's server that takes payments (support/environment.ts) and
// the fake Moneta (support/fake-moneta.mjs). A signed-in CLI subscribes to Sync Plus, monthly, paid at the fake Moneta.
// `mosaic subscription portal` prints a session link of Moneta's customer area, and says a refund can be asked for
// there within 7 days of a payment (AF-02). Cancelling there sets the subscription to cancel at the period's end,
// which `mosaic subscription` shows once Moneta's event arrives: cancelled, still active (AF-01). The server asked
// Moneta with the web host's page to come back to, and nothing else. Nothing depends on the day or hour: no date is
// read.

const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** The fake Moneta, as the suite's global setup started it. */
function monetaUrl(): string {
  const url = process.env.MOSAIC_E2E_MONETA_URL;
  if (url === undefined) {
    throw new Error('MOSAIC_E2E_MONETA_URL is not set: run the journeys through the suite.');
  }
  return url;
}

test('given a CLI on Sync Plus, when it asks for the customer area and cancels there, then the link is on Moneta and the plan shows cancelled at the end of the period (step 1, AF-01, AF-02)', async ({
  request,
}) => {
  // Arrange
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: PAID_ORIGIN };
  const signIn = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', `known.${randomUUID()}@example.com`, '--password-stdin'],
    home,
    { env, input: PASSWORD },
  );
  expect(signIn.exitCode).toBe(0);
  const subscribed = await mosaic(['subscribe', 'sync-plus', '--period', 'monthly', '--json'], home, { env });
  expect(subscribed.exitCode).toBe(0);
  const { checkoutId } = JSON.parse(subscribed.stdout) as { checkoutId: string };
  expect((await request.post(`${monetaUrl()}/checkout/${checkoutId}/pay`, { maxRedirects: 0 })).status()).toBe(303);
  const { data: checkout } = (await (await request.get(`${monetaUrl()}/_e2e/checkouts/${checkoutId}`)).json()) as {
    data: { subscriptionId: string };
  };

  // Act
  const linked = await mosaic(['subscription', 'portal', '--json'], home, { env });
  const printed = await mosaic(['subscription', 'portal', '--no-browser'], home, { env });

  // Assert
  expect(linked.exitCode).toBe(0);
  const portal = JSON.parse(linked.stdout) as { server: string; url: string; browserOpened: boolean };
  expect(portal).toEqual({
    server: PAID_ORIGIN,
    url: expect.stringMatching(/^https:\/\/moneta\.e2e\.test\/customer\/session\/[A-Za-z0-9_-]{32}$/u) as unknown,
    browserOpened: false,
  });
  expect(printed.exitCode).toBe(0);
  expect(printed.stdout).toContain(
    'Open this address for your card, bills, receipts, refunds and cancelling, in the customer area:',
  );
  expect(printed.stdout).toContain(`${MONETA_PUBLIC_URL}/customer/session/`);
  expect(printed.stdout).toContain('Within 7 days of a payment you can ask for its refund there');

  const session = new URL(portal.url).pathname;
  const cancelled = await request.post(`${monetaUrl()}${session}/subscriptions/${checkout.subscriptionId}/cancel`, {
    maxRedirects: 0,
  });
  expect(cancelled.status()).toBe(200);
  // Moneta's event reaches the server before the fake answers; read until it shows all the same.
  await expect
    .poll(async () => {
      const read = await mosaic(['subscription', '--json'], home, { env });
      return (JSON.parse(read.stdout) as { subscription: { status: string; active: boolean } }).subscription;
    })
    .toMatchObject({ status: 'Cancelled', active: true });
  const links = ((await (await request.get(`${monetaUrl()}/_e2e/session-links`)).json()) as { data: unknown[] }).data;
  expect(links.slice(-2)).toEqual([
    { returnUrl: `${PAID_ORIGIN}/billing-done` },
    { returnUrl: `${PAID_ORIGIN}/billing-done` },
  ]);
});
