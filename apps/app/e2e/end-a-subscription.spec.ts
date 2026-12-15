import { expect, test, type Page } from '@playwright/test';

import { createNote, openNotes, syncStatus } from './support/notes';
import { KEYS_MADE, refunded, subscribed, subscriptionsRead } from './support/paid-server';

// UC-76, ending a subscription, against the suite's server that takes payments (support/environment.ts) and the fake
// Paddle (support/fake-paddle.mjs). A User subscribes to Sync Plus, monthly, as in UC-72, and Paddle refunds the first
// payment in full: the subscription ends at once, the server says so live, and the app shows syncing stopped, the data
// kept on the device, and the day the server deletes its copy, which is the one the server answered, with subscribing
// again and moving the vault as the ways out (steps 1 and 2). Subscribing again within the 30 days (AF-01) syncs what
// was made meanwhile. The deletion itself, 30 days on, is the server's tests': nothing here waits on the day or hour,
// and no clock is moved.

test.use({ serviceWorkers: 'block' });

/** The day the server deletes the vault, as the app shows it on this browser, from the last subscription read. */
async function deletionDay(page: Page, read: { vaultDeletesAt?: string | null }[]) {
  let deletesAt: string | null = null;
  await expect(() => {
    deletesAt = read.findLast((answer) => (answer.vaultDeletesAt ?? null) !== null)?.vaultDeletesAt ?? null;
    expect(deletesAt).not.toBeNull();
  }).toPass();
  return page.evaluate((value) => new Date(value).toLocaleDateString(), deletesAt as unknown as string);
}

test('given a User on Sync Plus, when Paddle refunds the first payment, then the app shows the subscription ended, the day the server deletes its copy, and both ways out (steps 1 and 2)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const read = subscriptionsRead(page);
  const transactionId = await subscribed(page, context, request);
  const refundedAt = Date.now();

  // Act
  await refunded(request, transactionId);

  // Assert
  const plans = page.getByRole('region', { name: 'Plans' });
  await expect(plans.getByRole('heading', { name: 'Subscribe again' })).toBeVisible();
  const day = await deletionDay(page, read);
  const deletesAt = Date.parse(
    read.findLast((answer) => (answer.vaultDeletesAt ?? null) !== null)?.vaultDeletesAt ?? '',
  );
  // 30 days from the refund, as the server's clock read it while the journey waited.
  expect(Math.abs(deletesAt - refundedAt - 30 * 24 * 60 * 60 * 1000)).toBeLessThan(5 * 60 * 1000);
  await expect(plans).toContainText('Your subscription ended, so syncing stopped. Your data stays on this device.');
  await expect(plans).toContainText(`The server deletes its copy of the vault on ${day}.`);
  await expect(plans.getByRole('link', { name: 'Move the vault' })).toHaveAttribute('href', '/settings');
  await expect(plans.getByRole('button', { name: 'Subscribe to Sync Plus, monthly' })).toBeEnabled();
  const status = syncStatus(page);
  await expect(status).toContainText(`The server deletes its copy of the vault on ${day}.`);
  await expect(status.getByRole('link', { name: 'Subscribe again' })).toHaveAttribute('href', '/account/plans');
  await expect(status.getByRole('link', { name: 'Move the vault' })).toHaveAttribute('href', '/settings');
});

test('given a subscription that ended and a note made since, when the User subscribes again, then the note syncs (AF-01)', async ({
  page,
  context,
  request,
}) => {
  // Arrange
  const transactionId = await subscribed(page, context, request);
  await refunded(request, transactionId);
  const status = syncStatus(page);
  await expect(status).toContainText('Your subscription ended, so syncing stopped.');
  await openNotes(page);
  await createNote(page, 'Made while ended', 'Waits on this device.');
  await expect(status).toContainText(/waiting/u, KEYS_MADE);

  // Act
  await status.getByRole('link', { name: 'Subscribe again' }).click();
  await expect(page).toHaveURL(/\/account\/plans$/u);
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Subscribe to Sync Plus, monthly' }).click();
  const checkout = await opened;
  await checkout.getByRole('region', { name: "Paddle's checkout" }).getByRole('button', { name: 'Pay' }).click();
  await expect(checkout.getByRole('status')).toHaveText(/^Payment received\./u);
  await checkout.close();

  // Assert
  await expect(page.getByText(/^Your plan: Sync Plus, monthly \(active\)\./u)).toBeVisible();
  await expect(status).toContainText(/^Synced\./u, KEYS_MADE);
  await expect(status).not.toContainText('Your subscription ended');
});
