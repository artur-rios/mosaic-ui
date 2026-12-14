import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-40 through the built executable: one CLI of the account creates tasks with due dates, one in a project at a time,
// one in the Inbox done, one beyond the next 7 days and one without a date; a second CLI prints the calendar with
// `mosaic calendar` after its sync, from today through the next 7 days, each task under its day, the done one marked,
// and answers the same with --json, a kind per entry; --from and --to take another range. A CLI holding an agent
// device's keys is refused, exit 8: the calendar is a full device's (§7). No warning prints a title.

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
  const run = (args: string[], input?: string) =>
    mosaic([...args, '--no-input'], home, { env, ...(input === undefined ? {} : { input }) });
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
  from: string;
  to: string;
  entries: {
    kind: string;
    id: string;
    title: string;
    project: { id: string; key: string; name: string };
    date: string;
    time: string | null;
    done: boolean;
  }[];
}

test('given two CLIs of a vault, when one gives tasks due dates, then the other prints them on the calendar, day by day, after its sync', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const today = dayFromToday(0);
  const tomorrow = dayFromToday(1);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  for (const args of [
    ['Pay rent', '--project', 'home', '--due', tomorrow, '--due-time', '18:00'],
    ['Fix the tap', '--due', today],
    ['Far away', '--due', dayFromToday(20)],
    ['Someday'],
  ]) {
    expect((await one.run(['task', 'create', ...args, '--json'])).exitCode).toBe(0);
  }
  const listed = JSON.parse((await one.run(['task', 'list', '--json'])).stdout) as {
    tasks: { id: string; title: string }[];
  };
  const tap = listed.tasks.find((task) => task.title === 'Fix the tap');
  expect((await one.run(['task', 'done', tap?.id ?? '', '--json'])).exitCode).toBe(0);

  // Act
  const text = await two.run(['calendar']);
  const json = await two.run(['calendar', '--json']);
  const later = await two.run(['calendar', '--from', dayFromToday(15), '--to', dayFromToday(25), '--json']);

  // Assert
  expect(text.exitCode).toBe(0);
  const lines = text.stdout.split('\n');
  const tapAt = lines.findIndex((line) => line.endsWith('Fix the tap'));
  const rentAt = lines.findIndex((line) => line.endsWith('Pay rent'));
  expect(lines[tapAt]).toMatch(/^ {2}[0-9a-f]{8}\s+all day\s+done\s+inbox\s+Fix the tap$/u);
  expect(lines[rentAt]).toMatch(/^ {2}[0-9a-f]{8}\s+18:00\s+home\s+Pay rent$/u);
  expect(tapAt).toBeLessThan(rentAt);
  expect(text.stdout).not.toMatch(/Far away|Someday/u);
  expect(text.stderr).not.toMatch(/Pay rent|Fix the tap|Far away|Someday/u);
  expect(json.exitCode).toBe(0);
  const report = JSON.parse(json.stdout) as CalendarJson;
  expect(Object.keys(report).sort()).toEqual(['entries', 'from', 'outOfDate', 'to']);
  expect(report).toMatchObject({ from: today, to: dayFromToday(7) });
  expect(
    report.entries.map((entry) => [entry.kind, entry.title, entry.project.key, entry.date, entry.time, entry.done]),
  ).toEqual([
    ['work-item', 'Fix the tap', 'inbox', today, null, true],
    ['work-item', 'Pay rent', 'home', tomorrow, '18:00', false],
  ]);
  expect(report.entries[0]?.id).toBe(tap?.id);
  expect(later.exitCode).toBe(0);
  expect((JSON.parse(later.stdout) as CalendarJson).entries.map((entry) => entry.title)).toEqual(['Far away']);
});

test('given a CLI holding an agent device keys, when it prints the calendar, then it is refused, saying to use a full device, exit 8 (§7)', async () => {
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
  const text = await agent.run(['calendar']);
  const json = await agent.run(['calendar', '--json']);

  // Assert
  expect(text.exitCode).toBe(8);
  expect(text.stdout).toBe('');
  expect(text.stderr).toContain('An agent device cannot browse the calendar. Use a full device.');
  expect(json.exitCode).toBe(8);
  expect(json.stdout).toBe('');
  expect(JSON.parse(json.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
    error: { code: 'agent-device-refused', message: 'An agent device cannot browse the calendar. Use a full device.' },
  });
});

test('given a range ending before it starts, when the calendar is printed, then it is refused, saying why, exit 2', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);

  // Act
  const result = await cli.run(['calendar', '--from', dayFromToday(1), '--to', dayFromToday(0), '--json']);

  // Assert
  expect(result.exitCode).toBe(2);
  expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'calendar-range-invalid' } });
});
