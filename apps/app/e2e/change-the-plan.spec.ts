import { expect, test, type Page } from '@playwright/test';

import { changesOf, subscribed } from './support/paid-server';

// UC-73, changing the plan, against the suite's server that takes payments (support/environment.ts) and the fake
// Moneta (support/fake-moneta.mjs), which changes a subscription by Moneta's rule. A User subscribes to Sync Plus,
// monthly, as in UC-72, and opens Account › Plans. A bigger plan is previewed (charged now, then its price each month)
// and confirmed: the server asks Moneta, which applies it at once and tells the server, and the app shows it (step 2).
// A longer period applies at once too, with credit for the month unused. A smaller plan is previewed and confirmed: the
// server asks Moneta, which schedules it for the renewal, a month away, and Keep my plan asks Moneta for the current
// price, which drops it (step 3, AF-04). Nothing depends on the day or hour: the renewal is a month from the payment,
// and the journeys read no date.

test.use({ serviceWorkers: 'block' });

function confirmation(page: Page) {
  return page.getByRole('group', { name: 'Confirm the change' });
}

test('given a User on Sync Plus, when they move to Sync Pro, then the preview says it applies now with its price and the app shows the new plan (step 2)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const subscriptionId = await subscribed(page, context, request);

  // Act
  await page.getByRole('button', { name: 'Change to Sync Pro, monthly' }).click();
  await expect(confirmation(page)).toContainText(
    'Applies now: the difference for the rest of this period is charged to your card. Then $15 / R$74,90 each month.',
  );
  await confirmation(page).getByRole('button', { name: 'Confirm' }).click();

  // Assert
  await expect(page.getByText(/^Your plan: Sync Pro, monthly \(active\)\./u)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change to Sync Plus, monthly' })).toBeEnabled();
  expect(await changesOf(request, subscriptionId)).toEqual([{ priceId: 'price_e2e_syncpro_monthly' }]);
});

test('given a User on Sync Plus, monthly, when they move to Sync Plus, yearly, then the preview says it applies now with a credit and the app shows the yearly plan (step 2)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const subscriptionId = await subscribed(page, context, request);

  // Act
  await page.getByRole('button', { name: 'Change to Sync Plus, yearly' }).click();
  await expect(confirmation(page)).toContainText(
    'Applies now: the year is charged to your card, less a credit for the unused part of this month. Then $80 / R$399,00 each year.',
  );
  await confirmation(page).getByRole('button', { name: 'Confirm' }).click();

  // Assert
  await expect(page.getByText(/^Your plan: Sync Plus, yearly \(active\)\./u)).toBeVisible();
  expect(await changesOf(request, subscriptionId)).toEqual([{ priceId: 'price_e2e_syncplus_yearly' }]);
});

test('given a User on Sync Plus, when they move to Sync and then keep their plan, then the change waits for the renewal and keeping it drops it at Moneta (step 3, AF-04)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const subscriptionId = await subscribed(page, context, request);

  // Act
  await page.getByRole('button', { name: 'Change to Sync, monthly' }).click();
  await expect(confirmation(page)).toContainText(
    /Applies at the renewal on .+: nothing is charged now\. Then \$4 \/ R\$19,90 each month\./u,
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
  expect(await changesOf(request, subscriptionId)).toEqual([
    { priceId: 'price_e2e_sync_monthly' },
    { priceId: 'price_e2e_syncplus_monthly' },
  ]);
});
