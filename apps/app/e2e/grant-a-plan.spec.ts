import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { assertBuilt, mosaic, temporaryFolders } from '../../cli/e2e/mosaic';
import { syncStatus } from './support/notes';
import { createVaultWithoutPlan, KEYS_MADE, PASSWORD } from './support/paid-server';
import { PAID_ORIGIN } from './support/web-origin';

// UC-77, granting or removing a plan, against the suite's server that takes payments (support/environment.ts) and the
// fake Heimdall's administrators (support/fake-heimdall.mjs). A User's browser made the vault's keys on the server
// with no plan, so syncing waits for one. The server's owner signs a CLI in with `mosaic sign-in --owner` and grants
// the User's email Sync Plus until 2099-12-31: the browser is told live, shows the plan granted by the server's owner
// and when it ends, never a renewal, and syncs. Removing the grant ends it at once, and the browser shows syncing
// stopped. A Scope Admin of another scope is refused at the owner's sign-in as wrong credentials, and a User's device
// whose email is the owner's is refused as not the owner. The grant's end is a fixed day, far ahead: nothing waits on
// the day or hour, and no clock is moved.

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 240_000 });

const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of the paid server, signed in as `email`, as the owner with `owner`: it runs commands with --json. */
async function cliSignedIn(email: string, { owner }: { owner: boolean }) {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: PAID_ORIGIN };
  const signIn = await mosaic(
    ['sign-in', '--json', '--no-input', ...(owner ? ['--owner'] : []), '--email', email, '--password-stdin'],
    home,
    { env, input: PASSWORD },
  );
  return {
    signIn,
    /** `mosaic admin grant`, with the owner's password on standard input. */
    grant: (args: string[]) =>
      mosaic(['admin', 'grant', ...args, '--json', '--no-input', '--password-stdin'], home, { env, input: PASSWORD }),
  };
}

/** The error a failed command printed last on stderr, after its warnings (the key file's, here). */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

/** A day as this browser shows it on the plans: the grant's end, in its own time zone. */
function shownDay(page: Page, iso: string): Promise<string> {
  return page.evaluate((value) => new Date(value).toLocaleDateString(), iso);
}

test("given a User waiting for a plan, when the server's owner grants one and then removes it, then the app shows the grant live and syncs, and then shows syncing stopped (steps 1–4)", async ({
  page,
}) => {
  // Arrange
  const user = `known.${randomUUID()}@example.com`;
  await createVaultWithoutPlan(page, user);
  const status = syncStatus(page);
  await expect(status).toContainText('Syncing through this server needs an active subscription', KEYS_MADE);
  await status.getByRole('link', { name: 'See plans' }).click();
  await expect(page).toHaveURL(/\/account\/plans$/u);
  const owner = await cliSignedIn(`owner.${randomUUID()}@example.com`, { owner: true });
  expect(owner.signIn.exitCode).toBe(0);

  // Act
  const granted = await owner.grant([user, '--plan', 'sync-plus', '--until', '2099-12-31']);

  // Assert
  expect(granted.exitCode).toBe(0);
  expect(JSON.parse(granted.stdout)).toMatchObject({
    server: PAID_ORIGIN,
    email: user,
    granted: true,
    plan: 'SyncPlus',
    endsAt: '2099-12-31T23:59:59.000Z',
    replaced: 'None',
    subscription: { source: 'Grant', plan: 'SyncPlus', status: 'Active' },
  });
  const day = await shownDay(page, '2099-12-31T23:59:59.000Z');
  await expect(page.getByText(`Your plan: Sync Plus, granted by the server's owner. Ends on ${day}.`)).toBeVisible(
    KEYS_MADE,
  );
  await expect(page.getByText(/Renews on/u)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Subscribe to / })).toHaveCount(0);
  await expect(status).toContainText(/^Synced\./u, KEYS_MADE);

  // Act
  const removed = await owner.grant([user, '--remove']);

  // Assert
  expect(removed.exitCode).toBe(0);
  expect(JSON.parse(removed.stdout)).toMatchObject({
    email: user,
    removed: true,
    subscription: { source: 'Grant', status: 'Ended' },
  });
  await expect(status).toContainText('Your subscription ended, so syncing stopped.', KEYS_MADE);
  const plans = page.getByRole('region', { name: 'Plans' });
  await expect(plans.getByRole('heading', { name: 'Subscribe again' })).toBeVisible();
});

test("given an administrator of another scope and a User whose email is the owner's, when either tries, then the first is refused at the owner's sign-in and the second is not the owner (AF-01)", async () => {
  // Arrange
  const user = `known.${randomUUID()}@example.com`;
  const twin = `owner.${randomUUID()}@example.com`;

  // Act
  const other = await cliSignedIn(`other-owner.${randomUUID()}@example.com`, { owner: true });
  const userOfTwin = await cliSignedIn(twin, { owner: false });
  const refused = await userOfTwin.grant([user, '--plan', 'sync']);

  // Assert
  expect(other.signIn.exitCode).toBe(8);
  expect(errorOf(other.signIn.stderr).code).toBe('credentials-wrong');
  expect(userOfTwin.signIn.exitCode).toBe(0);
  expect(refused.exitCode).toBe(8);
  expect(errorOf(refused.stderr).code).toBe('not-owner');
  expect(refused.stdout + refused.stderr).not.toContain(PASSWORD);
});
