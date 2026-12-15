import { expect, test } from '@playwright/test';

import { fakePaddlePortal, portalSessions, subscribed } from './support/paid-server';

// UC-74, managing billing in Paddle's customer portal, against the suite's server that takes payments
// (support/environment.ts) and the fake Paddle (support/fake-paddle.mjs), whose portal the journeys serve at the
// sandbox portal's address. A User subscribes to Sync Plus, monthly, as in UC-72, on Account › Plans. Each button
// asks the server for a session of the portal, which asks Paddle with Paddle's identifiers alone, and opens the page
// asked for in a tab of its own (step 1). Cancelling there schedules it at the period's end: Paddle tells the server,
// and the app shows the plan cancelled, still active until then, with cancelling no longer offered (AF-01). Within 14
// days of the first payment, the screen says a refund can be asked of Paddle (AF-02). Nothing depends on the day or
// hour: the period ends a month from the payment, and the journeys read no date.

test.use({ serviceWorkers: 'block' });

test('given a User on Sync Plus, when they open Manage billing, then the portal opens on its overview and a refund can be asked of Paddle (step 1, AF-02)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  await fakePaddlePortal(context, request);
  await subscribed(page, context, request);
  const billing = page.getByRole('region', { name: 'Billing' });

  // Act
  const opened = context.waitForEvent('page');
  await billing.getByRole('button', { name: 'Manage billing' }).click();
  const portal = await opened;

  // Assert
  await expect(portal.getByRole('region', { name: "Paddle's customer portal" }).getByRole('status')).toHaveText(
    'overview',
  );
  expect(new URL(portal.url()).host).toBe('sandbox-customer-portal.paddle.com');
  await portal.close();
  const refund = page.getByRole('region', { name: 'Ask for a refund' });
  await expect(refund).toContainText('Within 14 days of the first payment, until');
  await expect(refund.getByRole('link', { name: 'paddle.net' })).toHaveAttribute('href', 'https://paddle.net');
  await expect(refund.getByRole('link', { name: 'refund policy' })).toHaveAttribute('href', '/refund-policy');
});

test('given a User on Sync Plus, when they cancel in the portal, then the app shows the plan cancelled at the end of the period paid (AF-01)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  await fakePaddlePortal(context, request);
  await subscribed(page, context, request);
  const billing = page.getByRole('region', { name: 'Billing' });

  // Act
  const opened = context.waitForEvent('page');
  await billing.getByRole('button', { name: 'Cancel the subscription' }).click();
  const portal = await opened;
  const paddle = portal.getByRole('region', { name: "Paddle's customer portal" });
  await paddle.getByRole('button', { name: 'Cancel subscription' }).click();
  await expect(paddle.getByRole('status')).toHaveText('Subscription cancelled');
  await portal.close();

  // Assert
  await expect(
    page.getByText(/^Your plan: Sync Plus, monthly \(cancelled: it ends at the end of the period paid\)\./u),
  ).toBeVisible();
  await expect(billing.getByRole('button', { name: 'Cancel the subscription' })).toHaveCount(0);
  await expect(billing.getByRole('button', { name: 'Manage billing' })).toBeEnabled();
  for (const session of await portalSessions(request)) {
    expect(session).toEqual({ subscription_ids: [expect.stringMatching(/^sub_[a-z0-9]{26}$/u)] });
  }
});
