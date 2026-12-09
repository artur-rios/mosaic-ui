import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-35 through the built executable: one CLI of the account makes a task without a due date repeat every week on
// Monday and Wednesday with `mosaic task repeat`, which sets its first due date (step 3), and a second CLI shows the rule
// and the due date with `mosaic task show` after its sync; stopped there with --stop, the first shows it stopped, its due
// date kept (AF-02). A rule refused, or options that do not go together, exit 2 saying why (AF-01); a CLI holding an
// agent device's keys is not refused: it looks for the task. No warning prints a task's title.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
const TITLE = 'Water the plants';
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

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

interface ShownTask {
  id: string;
  dueDate: string | null;
  recurrence: unknown;
}

function taskOf(stdout: string): ShownTask {
  return (JSON.parse(stdout) as { task: ShownTask }).task;
}

/** The first Monday or Wednesday from today, today included, by this computer's calendar: YYYY-MM-DD. */
function firstMondayOrWednesday(): string {
  const now = new Date();
  for (let ahead = 0; ; ahead++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    if (day.getDay() === 1 || day.getDay() === 3) {
      const two = (value: number) => String(value).padStart(2, '0');
      return `${String(day.getFullYear())}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
    }
  }
}

test('given two CLIs of a vault, when one makes a task repeat weekly and the other stops it, then each shows the rule, then none, the due date kept (main flow, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const task = taskOf((await one.run(['task', 'create', TITLE, '--project', 'home', '--json'])).stdout);
  const short = task.id.slice(0, 8);
  const weekly = { kind: 'Schedule', weekdays: ['mon', 'wed'] };

  // Act: every week on Monday and Wednesday; it had no due date, so the first is set (step 3).
  const repeated = await one.run(['task', 'repeat', short, '--weekdays', 'mon,wed', '--json']);
  const due = firstMondayOrWednesday();

  // Assert: said, and shown on the other CLI with its due date.
  expect(repeated.exitCode).toBe(0);
  expect(repeated.stderr).not.toContain(TITLE);
  expect(JSON.parse(repeated.stdout)).toMatchObject({
    action: 'repeating',
    changed: true,
    dueDateSet: due,
    task: { dueDate: due, recurrence: weekly },
    synced: true,
  });
  expect(taskOf((await two.run(['task', 'show', short, '--json'])).stdout)).toMatchObject({
    dueDate: due,
    recurrence: weekly,
  });
  const shown = await two.run(['task', 'show', short]);
  expect(shown.stdout).toContain('Repeats every week on Monday and Wednesday');

  // Act: stopped on the other CLI (AF-02).
  const stopped = await two.run(['task', 'repeat', short, '--stop']);

  // Assert: the first shows it stopped, the task and its due date kept.
  expect(stopped.exitCode).toBe(0);
  expect(stopped.stdout).toBe('Stopped the task repeating, and uploaded it. The task itself stays.\n');
  expect(taskOf((await one.run(['task', 'show', short, '--json'])).stdout)).toMatchObject({
    dueDate: due,
    recurrence: null,
  });
  expect((await one.run(['task', 'show', short])).stdout).not.toContain('Repeats');
});

test('given a task, when a rule is refused or options do not go together, then it exits 2 saying why, and it does not repeat (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const task = taskOf((await cli.run(['task', 'create', TITLE, '--project', 'home', '--json'])).stdout);

  // Act
  const zero = await cli.run(['task', 'repeat', task.id, '--every', '0', '--unit', 'days', '--json']);
  const day = await cli.run(['task', 'repeat', task.id, '--day-of-month', '32', '--json']);
  const unknown = await cli.run(['task', 'repeat', task.id, '--weekdays', 'mon,funday', '--json']);
  const both = await cli.run(['task', 'repeat', task.id, '--weekdays', 'mon', '--stop', '--json']);
  const unit = await cli.run(['task', 'repeat', task.id, '--every', '2', '--json']);

  // Assert
  expect([zero, day, unknown, both, unit].map((result) => result.exitCode)).toEqual([2, 2, 2, 2, 2]);
  expect(errorOf(zero.stderr)).toEqual({
    code: 'recurrence-interval-invalid',
    message: 'The interval is a whole number of days, weeks or months, from 1 to 999.',
  });
  expect(errorOf(day.stderr).code).toBe('recurrence-day-of-month-invalid');
  expect(errorOf(unknown.stderr).message).toBe(
    'Days of the week are mon, tue, wed, thu, fri, sat and sun, separated by commas.',
  );
  expect(errorOf(both.stderr).message).toBe(
    'Give one of --weekdays, --day-of-month, --every, --after-completion and --stop, not more.',
  );
  expect(errorOf(unit.stderr).message).toBe('--every needs --unit: days, weeks or months.');
  expect(taskOf((await cli.run(['task', 'show', task.id, '--json'])).stdout)).toMatchObject({
    dueDate: null,
    recurrence: null,
  });
});

test('given a CLI holding an agent device keys, when it makes a task repeat, then it is not refused as an agent: it looks for the task', async () => {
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
  const result = await agent.run(['task', 'repeat', 'abc', '--after-completion', '3', '--json']);

  // Assert
  expect(result.exitCode).toBe(2);
  expect(errorOf(result.stderr).code).toBe('task-not-found');
});
