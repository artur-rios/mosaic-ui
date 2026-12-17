import { expect, test } from '@playwright/test';

import { createNote, openNotes, syncStatus } from './support/notes';
import { dunning, inCustomerArea, KEYS_MADE, openCustomerArea, subscribed } from './support/paid-server';

// A payment overdue (FR-BL-15, UC-74, UC-75), against the suite's server that takes payments (support/environment.ts)
// and the fake Moneta (support/fake-moneta.mjs). A User subscribes to Sync Plus, monthly, as in UC-72. A renewal's
// payment fails: while Moneta retries it, the subscription is past due, the app says so, and syncing goes on. Once
// Moneta gives up, the subscription is suspended: the server refuses uploads with 402, and the app pauses sync rather
// than failing, the changes waiting on the device, with nothing deleted and no deletion date. Paying the bill in the
// customer area makes the subscription active again: Moneta tells the server, the server tells the app, and what waited
// syncs. Moneta's dunning is the fake's control: nothing depends on the day or hour, and no clock is moved.

test.use({ serviceWorkers: 'block' });

test('given a User whose renewal payment is late and then overdue, when they pay the bill in the customer area, then sync pauses meanwhile and the changes waiting sync once it is paid', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const subscriptionId = await subscribed(page, context, request);
  const status = syncStatus(page);
  await expect(status).toContainText('Synced.', KEYS_MADE);
  await dunning(request, subscriptionId, 'past-due');
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(payment late: it is being retried\)\./u)).toBeVisible();
  await expect(status).toContainText('The latest payment is late and being retried: syncing goes on.');
  await dunning(request, subscriptionId, 'suspend');
  await expect(
    page.getByText(/^Your plan: Sync Plus, monthly \(payment overdue: syncing is paused\)\./u),
  ).toBeVisible();
  await expect(status).toContainText('A payment of the subscription is overdue: syncing pauses until it is paid');
  await openNotes(page);
  await createNote(page, 'Overdue', 'Waits for the bill to be paid.');
  await expect(status).toContainText(/Sync paused: the payment is overdue, \d+ changes? waiting\./u, KEYS_MADE);
  await expect(status).toContainText('Changes stay on this device and sync once it is paid in the customer area.');
  await expect(status).not.toContainText('deletes');

  // Act
  await status.getByRole('link', { name: 'Pay in the customer area' }).click();
  await expect(page).toHaveURL(/\/account\/plans$/u);
  const area = await openCustomerArea(page, context, 'Pay the overdue bill');
  await inCustomerArea(area, 'Pay the overdue bill', 'The overdue bill was paid.');
  await area.close();

  // Assert
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Billing' }).getByRole('button', { name: 'Manage billing' }),
  ).toBeEnabled();
  await expect(status).toContainText(/^Synced\./u, KEYS_MADE);
  await expect(status).not.toContainText('overdue');
});
