import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { PAID_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-74 through the built executable, against the suite's server that takes payments (support/environment.ts) and
// the fake Paddle (support/fake-paddle.mjs). A signed-in CLI subscribes to Sync Plus, monthly, paid at the fake Paddle.
// `mosaic subscription portal` prints the customer portal's links on the sandbox portal's host, the overview first,
// and says a refund can be asked of Paddle within 14 days of the first payment (AF-02); with --cancel, the link to
// cancel comes first. Cancelling through that link at the fake Paddle schedules it at the period's end, which
// `mosaic subscription` shows once Paddle's notification arrives: cancelled, still active (AF-01). The server asked
// Paddle with the subscription's identifier alone. Nothing depends on the day or hour: no date is read.

const PASSWORD = 'correct horse battery';
const PORTAL_HOST = 'sandbox-customer-portal.paddle.com';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** The fake Paddle, as the suite's global setup started it. */
function paddleUrl(): string {
  const url = process.env.MOSAIC_E2E_PADDLE_URL;
  if (url === undefined) {
    throw new Error('MOSAIC_E2E_PADDLE_URL is not set: run the journeys through the suite.');
  }
  return url;
}

interface Portal {
  server: string;
  overview: string;
  cancel: string | null;
  updatePaymentMethod: string | null;
  opened: string;
  browserOpened: boolean;
  refundUntil: string | null;
}

test('given a CLI on Sync Plus, when it asks for the portal and cancels there, then the links are on the portal and the plan shows cancelled at the end of the period (step 1, AF-01, AF-02)', async ({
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
  const { transactionId } = JSON.parse(subscribed.stdout) as { transactionId: string };
  expect((await request.post(`${paddleUrl()}/transactions/${transactionId}/pay`)).status()).toBe(200);

  // Act
  const overview = await mosaic(['subscription', 'portal', '--json'], home, { env });
  const cancelling = await mosaic(['subscription', 'portal', '--cancel', '--no-browser'], home, { env });
  const links = await mosaic(['subscription', 'portal', '--cancel', '--json'], home, { env });

  // Assert
  expect(overview.exitCode).toBe(0);
  const portal = JSON.parse(overview.stdout) as Portal;
  expect(portal).toMatchObject({ server: PAID_ORIGIN, opened: 'overview', browserOpened: false });
  for (const url of [portal.overview, portal.cancel, portal.updatePaymentMethod]) {
    expect(new URL(url ?? '').host).toBe(PORTAL_HOST);
  }
  expect(portal.refundUntil).not.toBeNull();
  expect(cancelling.exitCode).toBe(0);
  expect(cancelling.stdout).toContain("Open this address to cancel the subscription in Paddle's customer portal:");
  expect(cancelling.stdout).toContain('Within 14 days of the first payment, until');
  expect(links.exitCode).toBe(0);
  const { cancel } = JSON.parse(links.stdout) as Portal;
  expect(new URL(cancel ?? '').searchParams.get('action')).toBe('cancel_subscription');

  expect((await request.post(`${paddleUrl()}/_e2e/portal/cancel`, { data: { url: cancel } })).status()).toBe(200);
  // Paddle's notification reaches the server before the fake answers; read until it shows all the same.
  await expect
    .poll(async () => {
      const read = await mosaic(['subscription', '--json'], home, { env });
      return (JSON.parse(read.stdout) as { subscription: { status: string; active: boolean } }).subscription;
    })
    .toMatchObject({ status: 'Cancelled', active: true });
  const sessions = ((await (await request.get(`${paddleUrl()}/_e2e/portal-sessions`)).json()) as { data: unknown[] })
    .data;
  for (const session of sessions) {
    expect(session).toEqual({ subscription_ids: [expect.stringMatching(/^sub_[a-z0-9]{26}$/u)] });
  }
});
