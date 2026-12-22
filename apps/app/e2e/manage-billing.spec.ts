import { expect, test } from '@playwright/test';

import { inCustomerArea, openCustomerArea, sessionLinksAsked, subscribed } from './support/paid-server';
import { PAID_ORIGIN } from './support/web-origin';

// UC-74, managing billing in Moneta's customer area, against the suite's server that takes payments
// (support/environment.ts) and the fake Moneta (support/fake-moneta.mjs), whose customer area the journeys reach at
// Moneta's public host. A User subscribes to Sync Plus, monthly, as in UC-72, on Account › Plans. Manage billing asks
// the server for a session link of the customer area, which asks Moneta with Moneta's customer alone and the web
// host's page to come back to, and opens it in a tab of its own (step 1); the screen says a refund can be asked for
// there within 7 days of a payment (AF-02). Cancelling there sets the subscription to cancel at the period's end:
// Moneta tells the server, and the app shows the plan cancelled, still active until then (AF-01). Nothing depends on
// the day or hour: the period ends a month from the payment, and the journeys read no date.

test.use({ serviceWorkers: 'block' });

test('given a User on Sync Plus, when they open Manage billing, then the customer area opens, says how to come back, and a refund can be asked for there (step 1, AF-02)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  await subscribed(page, context, request);
  const billing = page.getByRole('region', { name: 'Billing' });

  // Act
  const area = await openCustomerArea(page, context);

  // Assert
  expect(new URL(area.url()).host).toBe('moneta.e2e.test');
  await expect(area.getByRole('region', { name: "Moneta's customer area" })).toContainText(
    'Sync Plus, monthly: Active',
  );
  await area.getByRole('link', { name: 'Back to Mosaic' }).click();
  await expect(area).toHaveURL(`${PAID_ORIGIN}/billing-done`);
  await expect(area.getByRole('main')).toContainText('What you did in the customer area reaches Mosaic in a moment.');
  await area.close();
  await expect(billing).toContainText('Within 7 days of a payment you can ask for its refund there');
  await expect(billing.getByRole('link', { name: 'refund policy' })).toHaveAttribute('href', '/refund-policy');
  expect((await sessionLinksAsked(request)).at(-1)).toEqual({ returnUrl: `${PAID_ORIGIN}/billing-done` });
});

test('given a User on Sync Plus, when they cancel in the customer area, then the app shows the plan cancelled at the end of the period paid (AF-01)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  await subscribed(page, context, request);
  const billing = page.getByRole('region', { name: 'Billing' });
  const area = await openCustomerArea(page, context);

  // Act
  await inCustomerArea(area, 'Cancel at the end of the period', 'The subscription cancels at the end of the period.');
  await area.close();

  // Assert
  await expect(
    page.getByText(/^Your plan: Sync Plus, monthly \(cancelled: it ends at the end of the period paid\)\./u),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Change to / })).toHaveCount(0);
  await expect(billing.getByRole('button', { name: 'Manage billing' })).toBeEnabled();
});
