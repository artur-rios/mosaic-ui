import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { oneEventFeed, publishedFeed } from '../../../app/e2e/support/fake-calendar';
import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-44 through the built executable: two CLIs of an account show the event of a calendar one subscribed to (UC-43).
// `mosaic calendar unsubscribe` without --yes and without a terminal asks to confirm and changes nothing, exit 2; with
// --yes it removes the subscription, and its event leaves the calendar. The second CLI, once `mosaic sync` brings the
// removal, lists no subscription and no event; a subscription no name matches is refused, exit 2.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function cliOf(email: string) {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${PASSPHRASE}\n`,
  });
  expect(unlock.exitCode).toBe(0);
  return (args: string[]) => mosaic([...args, '--no-input'], home, { env });
}

/** A day `ahead` days from today on this computer's calendar, as `mosaic calendar` reads it: YYYY-MM-DD. */
function dayFromToday(ahead: number): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The error a failed run ends with: its warnings, a line each, come before it. */
const errorOf = (stderr: string) => JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as unknown;

const entries = (stdout: string) => (JSON.parse(stdout) as { entries: { kind: string; title: string }[] }).entries;

test('given two CLIs showing a subscribed calendar, when one unsubscribes, then it asks to confirm first, and with --yes the calendar leaves both once the other syncs', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const tomorrow = dayFromToday(1);
  const feed = await publishedFeed(
    oneEventFeed({
      uid: `${randomUUID()}@calendar.example`,
      title: 'Planning',
      date: tomorrow,
      start: '14:00',
      end: '15:00',
      place: 'Room 9',
      description: 'Bring the roadmap',
    }),
  );
  const range = ['calendar', '--from', tomorrow, '--to', tomorrow, '--json'];
  const subscribed = await one(['calendar', 'subscribe', '--name', 'Team', '--address', feed.hostAddress, '--json']);
  expect(subscribed.exitCode).toBe(0);
  const { subscription } = JSON.parse(subscribed.stdout) as { subscription: { id: string } };
  expect(entries((await two(range)).stdout)).toMatchObject([{ kind: 'subscribed-event', title: 'Planning' }]);

  // Act
  const unconfirmed = await one(['calendar', 'unsubscribe', 'Team', '--json']);
  const kept = await one(['calendar', 'subscriptions', '--json']);
  const unknown = await one(['calendar', 'unsubscribe', 'Holidays', '--yes', '--json']);
  const removed = await one(['calendar', 'unsubscribe', 'team', '--yes', '--json']);
  const first = await one(range);
  const synced = await two(['sync', '--json']);
  const listed = await two(['calendar', 'subscriptions', '--json']);
  const second = await two(range);

  // Assert
  expect(unconfirmed.exitCode).toBe(2);
  expect(errorOf(unconfirmed.stderr)).toMatchObject({
    error: { code: 'usage', message: 'Removing “Team” asks you to confirm. Pass --yes to remove it without asking.' },
  });
  expect(JSON.parse(kept.stdout)).toMatchObject({ subscriptions: [{ id: subscription.id, name: 'Team' }] });
  expect(unknown.exitCode).toBe(2);
  expect(errorOf(unknown.stderr)).toMatchObject({ error: { code: 'subscription-not-found' } });
  expect(removed.exitCode).toBe(0);
  expect(JSON.parse(removed.stdout)).toMatchObject({
    subscription: { id: subscription.id, name: 'Team' },
    synced: true,
  });
  expect(removed.stdout + removed.stderr).not.toContain(feed.hostAddress);
  expect(entries(first.stdout)).toEqual([]);
  expect(synced.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout)).toEqual({ subscriptions: [], outOfDate: false });
  expect(entries(second.stdout)).toEqual([]);
});
