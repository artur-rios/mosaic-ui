import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { oneEventFeed, publishedFeed } from '../../../app/e2e/support/fake-calendar';
import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-43 through the built executable, against a feed the fake provider serves: one CLI of the account subscribes to it
// with `mosaic calendar subscribe`, fetching it directly (FR-CA-09); `mosaic calendar --json` lists its event as a
// subscribed event of its calendar. A second CLI lists the subscription after its sync, its address hidden unless asked,
// and its calendar fetches the feed it never fetched and shows the event. The provider moves the event: the second CLI's
// `mosaic calendar refresh` shows it moved (step 5). A CLI holding an agent device's keys is refused, exit 8 (§7). No
// warning prints the address.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in, holding the vault's keys unless `unlocked` is false. */
async function cliOf(email: string, unlocked = true) {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  if (unlocked) {
    const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
      env,
      input: `${PASSPHRASE}\n`,
    });
    expect(unlock.exitCode).toBe(0);
  }
  const run = (args: string[]) => mosaic([...args, '--no-input'], home, { env });
  return { home, run };
}

/** A day `ahead` days from today on this computer's calendar, as `mosaic calendar` reads it: YYYY-MM-DD. */
function dayFromToday(ahead: number): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

interface CalendarJson {
  entries: {
    kind: string;
    id: string;
    title: string;
    date: string;
    time: string | null;
    place: string | null;
    subscription?: { id: string; name: string };
  }[];
}

test('given two CLIs of a vault, when one subscribes to a calendar, then both list its event, and a refresh after it changed shows the change', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const tomorrow = dayFromToday(1);
  const uid = `${randomUUID()}@calendar.example`;
  const event = { uid, date: tomorrow, place: 'Room 9', description: 'Bring the roadmap' };
  const feed = await publishedFeed(oneEventFeed({ ...event, title: 'Planning', start: '14:00', end: '15:00' }));
  const range = ['--from', tomorrow, '--to', tomorrow, '--json'];

  // Act
  const subscribed = await one.run([
    'calendar',
    'subscribe',
    '--name',
    'Team',
    '--address',
    feed.hostAddress,
    '--color',
    'red',
    '--json',
  ]);
  const first = await one.run(['calendar', ...range]);
  const listed = await two.run(['calendar', 'subscriptions', '--json']);
  const shown = await two.run(['calendar', 'subscriptions', '--show-address']);
  const second = await two.run(['calendar', ...range]);
  await feed.publish(oneEventFeed({ ...event, title: 'Planning (moved)', start: '16:00', end: '17:00' }));
  const refreshed = await two.run(['calendar', 'refresh', '--json']);
  const moved = await two.run(['calendar', ...range]);

  // Assert
  expect(subscribed.exitCode).toBe(0);
  const report = JSON.parse(subscribed.stdout) as { subscription: { id: string; name: string; color: string } };
  expect(report.subscription).toMatchObject({ name: 'Team', color: 'red' });
  expect(subscribed.stdout + subscribed.stderr).not.toContain(feed.hostAddress);
  const expected = {
    kind: 'subscribed-event',
    id: uid,
    date: tomorrow,
    place: 'Room 9',
    subscription: { id: report.subscription.id, name: 'Team' },
  };
  expect((JSON.parse(first.stdout) as CalendarJson).entries).toMatchObject([
    { ...expected, title: 'Planning', time: '14:00' },
  ]);
  expect(listed.exitCode).toBe(0);
  expect(JSON.parse(listed.stdout)).toMatchObject({ subscriptions: [{ name: 'Team', color: 'red', fetched: false }] });
  expect(listed.stdout).not.toContain(feed.hostAddress);
  expect(shown.stdout).toContain(feed.hostAddress);
  expect(second.exitCode).toBe(0);
  expect((JSON.parse(second.stdout) as CalendarJson).entries).toMatchObject([
    { ...expected, title: 'Planning', time: '14:00' },
  ]);
  expect(refreshed.exitCode).toBe(0);
  expect(JSON.parse(refreshed.stdout)).toMatchObject({ refreshed: [{ subscription: { name: 'Team' }, error: null }] });
  expect((JSON.parse(moved.stdout) as CalendarJson).entries).toMatchObject([
    { ...expected, title: 'Planning (moved)', time: '16:00' },
  ]);
  for (const run of [subscribed, first, listed, second, refreshed, moved]) {
    expect(run.stderr).not.toContain(feed.hostAddress);
  }
});

test('given a CLI holding an agent device keys, when it subscribes to a calendar, then it is refused before fetching, exit 8 (§7)', async () => {
  // Arrange: an agent device holds only its projects' keys (UC-11), put in its key file as pairing would.
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const agent = await cliOf(email, false);
  const keyFile = join(agent.home, 'data', 'keys.json');
  const stored = JSON.parse(await readFile(keyFile, 'utf8')) as { format: number; secrets: Record<string, string> };
  stored.secrets[AGENT_KEYS_SECRET] = JSON.stringify({
    format: 1,
    contentKeys: { [randomUUID()]: randomBytes(32).toString('base64') },
  });
  await writeFile(keyFile, JSON.stringify(stored));
  const feed = await publishedFeed('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');

  // Act
  const result = await agent.run(['calendar', 'subscribe', '--name', 'Team', '--address', feed.hostAddress, '--json']);

  // Assert
  // Its warnings, a line each, come before the error.
  expect(result.exitCode).toBe(8);
  expect(result.stdout).toBe('');
  expect(result.stderr).not.toContain(feed.hostAddress);
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
    error: { code: 'agent-device-refused', message: 'An agent device cannot use the calendar. Use a full device.' },
  });
});
