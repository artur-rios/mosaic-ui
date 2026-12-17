import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { PAID_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-73 through the built executable, against the suite's server that takes payments (support/environment.ts) and
// the fake Moneta (support/fake-moneta.mjs). A signed-in CLI subscribes to Sync Plus, monthly, paid at the fake Moneta.
// `mosaic subscription change` without a terminal and without --yes is a usage error, naming --yes, and nothing is
// sent. With --yes, Sync Pro applies at once: Moneta charges the difference and its event applies the plan, which
// `mosaic subscription` shows once it arrives. Sync then waits for the renewal, as Moneta schedules it, and `mosaic
// subscription keep` asks Moneta for the current price, which drops it.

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

/** The error a failed command printed last on stderr, after its warnings (the key file's, here). */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

test('given a CLI on Sync Plus, when it changes to Sync Pro and then schedules Sync and keeps its plan, then the upgrade applies at once and the downgrade is dropped (step 2, step 3, AF-04)', async ({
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
  const changes = async () =>
    (
      (await (await request.get(`${monetaUrl()}/_e2e/subscriptions/${checkout.subscriptionId}/changes`)).json()) as {
        data: unknown[];
      }
    ).data;

  // Act
  const unconfirmed = await mosaic(['subscription', 'change', 'sync-pro', '--period', 'monthly', '--json'], home, {
    env,
  });
  const upgraded = await mosaic(
    ['subscription', 'change', 'sync-pro', '--period', 'monthly', '--json', '--no-input', '--yes'],
    home,
    { env },
  );

  // Assert
  expect(unconfirmed.exitCode).toBe(2);
  expect(errorOf(unconfirmed.stderr).message).toContain('Pass --yes to change it without asking.');
  expect(upgraded.exitCode).toBe(0);
  expect(JSON.parse(upgraded.stdout)).toMatchObject({
    server: PAID_ORIGIN,
    plan: 'SyncPro',
    period: 'Monthly',
    when: 'Now',
    effectiveAt: null,
    price: {
      period: 'Monthly',
      amounts: [
        { currency: 'BRL', amount: 7490 },
        { currency: 'USD', amount: 1500 },
      ],
    },
  });
  // Moneta's event applies the plan, after the server's answer: read until it shows.
  await expect
    .poll(async () => {
      const read = await mosaic(['subscription', '--json'], home, { env });
      return (JSON.parse(read.stdout) as { subscription: { plan: string } }).subscription.plan;
    })
    .toBe('SyncPro');

  const scheduled = await mosaic(
    ['subscription', 'change', 'sync', '--period', 'monthly', '--json', '--no-input', '--yes'],
    home,
    { env },
  );
  expect(scheduled.exitCode).toBe(0);
  expect(JSON.parse(scheduled.stdout)).toMatchObject({
    plan: 'Sync',
    when: 'Renewal',
    price: {
      period: 'Monthly',
      amounts: [
        { currency: 'BRL', amount: 1990 },
        { currency: 'USD', amount: 400 },
      ],
    },
    subscription: { plan: 'SyncPro', scheduledChange: { plan: 'Sync', period: 'Monthly', excessBytes: null } },
  });
  const kept = await mosaic(['subscription', 'keep', '--json'], home, { env });
  expect(kept.exitCode).toBe(0);
  expect(JSON.parse(kept.stdout)).toMatchObject({ subscription: { plan: 'SyncPro', scheduledChange: null } });
  expect(await changes()).toEqual([
    { priceId: 'price_e2e_syncpro_monthly' },
    { priceId: 'price_e2e_sync_monthly' },
    { priceId: 'price_e2e_syncpro_monthly' },
  ]);
});
