import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { MONETA_PUBLIC_URL, PAID_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-72 through the built executable, against the suite's server that takes payments (support/environment.ts):
// `mosaic subscribe sync --period monthly --json` has the server open Moneta's hosted checkout and prints its address
// without opening a browser (D5); the checkout the server opened at the fake Moneta carries the account's public
// identifier, signed, and nothing else of it (D1). Once it is paid there, `mosaic subscription` shows the plan, and
// subscribing again is refused, naming why, with exit 8 (AF-04).

const PASSWORD = 'correct horse battery';
const SESSION_SECRET = 'mosaic.device-session';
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

async function signedIn() {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: PAID_ORIGIN };
  const email = `known.${randomUUID()}@example.com`;
  const signIn = await mosaic(['sign-in', '--json', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const secrets = (
    JSON.parse(await readFile(join(home, 'data', 'keys.json'), 'utf8')) as {
      secrets: Record<string, string>;
    }
  ).secrets;
  const { accountId } = JSON.parse(secrets[SESSION_SECRET] ?? '{}') as { accountId: string };
  return { home, env, accountId };
}

test('given a signed-in CLI on a server that takes payments, when it subscribes and the checkout is paid, then it shows the plan and refuses a second subscription (main flow, AF-04)', async ({
  request,
}) => {
  // Arrange
  const { home, env, accountId } = await signedIn();
  const before = await mosaic(['subscription', '--json'], home, { env });
  expect(before.exitCode).toBe(0);
  expect(JSON.parse(before.stdout)).toEqual({
    server: PAID_ORIGIN,
    paymentsEnabled: true,
    subscription: null,
    vaultDeletesAt: null,
    vaultDeletedAt: null,
  });

  // Act
  const subscribed = await mosaic(['subscribe', 'sync', '--period', 'monthly', '--json'], home, { env });

  // Assert
  expect(subscribed.exitCode).toBe(0);
  const report = JSON.parse(subscribed.stdout) as { checkoutId: string; checkoutUrl: string };
  expect(report).toEqual({
    server: PAID_ORIGIN,
    plan: 'Sync',
    period: 'Monthly',
    checkoutId: expect.stringMatching(/^chk_[a-z0-9]{24}$/u) as unknown,
    checkoutUrl: `${MONETA_PUBLIC_URL}/checkout/${report.checkoutId}`,
    browserOpened: false,
  });
  const sent = (await (await request.get(`${monetaUrl()}/_e2e/checkouts`)).json()) as { data: unknown[] };
  expect(sent.data).toContainEqual({
    priceId: 'price_e2e_sync_monthly',
    quantity: 1,
    reference: accountId,
    metadata: { billing_reference: accountId, billing_reference_proof: expect.any(String) as unknown },
    successUrl: `${PAID_ORIGIN}/subscribed`,
    cancelUrl: `${PAID_ORIGIN}/checkout-closed`,
  });

  // The buyer pays on the checkout, which sends them back to the web host's page once the server has the payment.
  const paid = await request.post(`${monetaUrl()}/checkout/${report.checkoutId}/pay`, { maxRedirects: 0 });
  expect(paid.status()).toBe(303);
  expect(paid.headers().location).toBe(`${PAID_ORIGIN}/subscribed`);
  const after = await mosaic(['subscription', '--json'], home, { env });
  expect(after.exitCode).toBe(0);
  expect(JSON.parse(after.stdout)).toMatchObject({
    server: PAID_ORIGIN,
    paymentsEnabled: true,
    subscription: { source: 'Paid', plan: 'Sync', period: 'Monthly', status: 'Active', active: true },
  });

  const again = await mosaic(['subscribe', 'sync-pro', '--period', 'yearly', '--json'], home, { env });
  expect(again.exitCode).toBe(8);
  expect(errorOf(again.stderr)).toEqual({
    code: 'subscription-exists',
    message: 'This account already has a plan. Change the plan instead of subscribing again.',
  });
  expect(again.stdout).toBe('');
});
