import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-41 through the built executable: one CLI of the account adds a weekly event with a place and a reminder; a second
// CLI's `mosaic calendar --json` lists its occurrences after its sync, each named by its original start. The second
// changes one occurrence on its own (--occurrence --this); the first sees that occurrence changed and the others not.
// The first deletes the whole series: it leaves both calendars and is in the Trash. An empty title is refused, exit 2;
// a CLI holding an agent device's keys is refused, exit 8 (§7). No output on stderr names the event.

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

interface CalendarJson {
  entries: {
    kind: string;
    id: string;
    title: string;
    date: string;
    time: string | null;
    place: string | null;
    occurrence?: string;
  }[];
}

const RANGE = ['--from', '2030-01-07', '--to', '2030-01-27'];

test('given two CLIs of a vault, when one adds a weekly event and the other changes one occurrence, then each calendar shows that occurrence changed, and the deleted series leaves both', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const added = await one.run([
    'event',
    'add',
    'Standup',
    '--start',
    '2030-01-07T09:00',
    '--end',
    '2030-01-07T09:15',
    '--place',
    'Room 2',
    '--remind',
    '10m',
    '--repeat',
    'weekly',
    '--count',
    '3',
    '--json',
  ]);
  expect(added.exitCode).toBe(0);
  const { event } = JSON.parse(added.stdout) as { event: { id: string; repeat: { description: string } } };
  expect(event.repeat.description).toBe('Every week on Mon, 3 times');

  // Act
  const seen = JSON.parse((await two.run(['calendar', ...RANGE, '--json'])).stdout) as CalendarJson;
  const second = seen.entries[1]?.occurrence ?? '';
  const changed = await two.run([
    'event',
    'edit',
    event.id.slice(0, 8),
    '--occurrence',
    second,
    '--this',
    '--title',
    'Standup (late)',
    '--start',
    '2030-01-14T10:00',
    '--end',
    '2030-01-14T10:15',
  ]);
  const afterChange = JSON.parse((await one.run(['calendar', ...RANGE, '--json'])).stdout) as CalendarJson;
  const deleted = await one.run(['event', 'delete', event.id]);
  const trash = await one.run(['trash', 'list']);
  const leftOnTwo = JSON.parse((await two.run(['calendar', ...RANGE, '--json'])).stdout) as CalendarJson;

  // Assert
  expect(seen.entries.map((entry) => [entry.kind, entry.id, entry.title, entry.date, entry.time, entry.place])).toEqual(
    [
      ['event', event.id, 'Standup', '2030-01-07', '09:00', 'Room 2'],
      ['event', event.id, 'Standup', '2030-01-14', '09:00', 'Room 2'],
      ['event', event.id, 'Standup', '2030-01-21', '09:00', 'Room 2'],
    ],
  );
  expect(changed.exitCode).toBe(0);
  expect(changed.stdout).toContain('Changed one occurrence of Standup.');
  expect(afterChange.entries.map((entry) => [entry.title, entry.date, entry.time])).toEqual([
    ['Standup', '2030-01-07', '09:00'],
    ['Standup (late)', '2030-01-14', '10:00'],
    ['Standup', '2030-01-21', '09:00'],
  ]);
  expect(afterChange.entries[1]?.occurrence).toBe(second);
  expect(deleted.exitCode).toBe(0);
  expect(deleted.stdout).toContain('Moved the event Standup to the Trash');
  expect(trash.stdout).toContain('Standup (event on 2030-01-07 at 09:00, repeating)');
  expect(leftOnTwo.entries).toEqual([]);
  for (const result of [added, changed, deleted, trash]) {
    expect(result.stderr).not.toMatch(/Standup|Room 2/u);
  }
});

test('given an empty title, when an event is added, then it is refused, saying why, exit 2', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);

  // Act
  const result = await cli.run(['event', 'add', ' ', '--date', '2030-01-07', '--json']);

  // Assert
  expect(result.exitCode).toBe(2);
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
    error: { code: 'event-title-required' },
  });
});

test('given a CLI holding an agent device keys, when it adds an event, then it is refused, saying to use a full device, exit 8 (§7)', async () => {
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

  // Act
  const result = await agent.run(['event', 'add', 'Standup', '--date', '2030-01-07', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stdout).toBe('');
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
    error: { code: 'agent-device-refused', message: 'An agent device cannot use the calendar. Use a full device.' },
  });
});
