import { randomUUID } from 'node:crypto';

import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

import { syncStatus } from './support/notes';
import { createVaultWithoutPlan, fakePaddleCheckout, KEYS_MADE, patchesOf } from './support/paid-server';

// UC-73, changing the plan, against the suite's server that takes payments (support/environment.ts) and the fake
// Paddle (support/fake-paddle.mjs). A User subscribes to Sync Plus, monthly, as in UC-72, and opens Account › Plans.
// A bigger plan is previewed (what Paddle charges now and from the renewal) and confirmed: the server asks Paddle at
// once, Paddle's notification applies it, and the app shows it (step 2). A smaller plan is previewed and confirmed:
// it is scheduled for the renewal, a month away, so nothing reaches Paddle, and Keep my plan clears it (step 3,
// AF-04). Nothing depends on the day or hour: the renewal is a month from the payment, and the journeys read no date.

test.use({ serviceWorkers: 'block' });

/** A new account on the paid server, subscribed to Sync Plus, monthly, on Account › Plans: its paid transaction. */
async function subscribed(page: Page, context: BrowserContext, request: APIRequestContext): Promise<string> {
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

function confirmation(page: Page) {
  return page.getByRole('group', { name: 'Confirm the change' });
}

test('given a User on Sync Plus, when they move to Sync Pro, then the preview says it applies now with the charge and the app shows the new plan (step 2)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const transactionId = await subscribed(page, context, request);

  // Act
  await page.getByRole('button', { name: 'Change to Sync Pro, monthly' }).click();
  await expect(confirmation(page)).toContainText('Applies now: $7.00 is charged now, then $15.00 each month from');
  await confirmation(page).getByRole('button', { name: 'Confirm' }).click();

  // Assert
  await expect(page.getByText(/^Your plan: Sync Pro, monthly \(active\)\./u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change to Sync Plus, monthly' })).toBeEnabled();
  expect(await patchesOf(request, transactionId)).toEqual([
    {
      items: [{ price_id: 'pri_e2e_syncpro_monthly', quantity: 1 }],
      proration_billing_mode: 'prorated_immediately',
      on_payment_failure: 'prevent_change',
    },
  ]);
});

test('given a User on Sync Plus, when they move to Sync and then keep their plan, then the change waits for the renewal and is cleared without reaching Paddle (step 3, AF-04)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const transactionId = await subscribed(page, context, request);

  // Act
  await page.getByRole('button', { name: 'Change to Sync, monthly' }).click();
  await expect(confirmation(page)).toContainText(
    /Applies at the renewal on .+: nothing is charged now, then \$4\.00 each month\./u,
  );
  await confirmation(page).getByRole('button', { name: 'Confirm' }).click();
  await expect(
    page.getByText(/^Changes to Sync, monthly on .+\. Until then, your plan stays as it is\./u),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /^Change to / })).toHaveCount(0);
  await page.getByRole('button', { name: 'Keep my plan' }).click();

  // Assert
  await expect(page.getByRole('heading', { name: 'Change the plan' })).toBeVisible();
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Keep my plan' })).toHaveCount(0);
  expect(await patchesOf(request, transactionId)).toEqual([]);
});
