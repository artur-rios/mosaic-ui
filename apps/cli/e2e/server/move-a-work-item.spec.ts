import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-34 through the built executable: one CLI of the account moves a task with `mosaic task move`, to a column by name
// and a place in it, ticks it with `mosaic task done` and unticks it with `mosaic task reopen`, and a second CLI shows
// each column and done state with `mosaic task show` after its sync; a board's column moved to the end makes its tasks
// done (UC-30 AF-04). A place the column does not have, or a column the board does not have, exits 2 saying why; a CLI
// holding an agent device's keys is not refused moving: it looks for the task. No warning prints a task's title.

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

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

interface ShownTask {
  id: string;
  column: { name: string };
  done: boolean;
}

function taskOf(stdout: string): ShownTask {
  return (JSON.parse(stdout) as { task: ShownTask }).task;
}

test('given two CLIs of a vault, when one moves, ticks and unticks a task and moves a column to the end, then the other shows each column and done state (main flow, AF-01, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const paint = taskOf((await one.run(['task', 'create', 'Paint the hall', '--project', 'home', '--json'])).stdout);
  const sand = taskOf((await one.run(['task', 'create', 'Sand the walls', '--project', 'home', '--json'])).stdout);
  const short = paint.id.slice(0, 8);

  // Act & Assert: moved to the top of Doing, then of To do's place 2 by --to alone.
  const moved = await one.run(['task', 'move', short, '--column', 'doing', '--to', '1', '--json']);
  expect(moved.exitCode).toBe(0);
  expect(JSON.parse(moved.stdout)).toMatchObject({
    action: 'moved',
    changed: true,
    task: { column: { name: 'Doing' }, done: false },
    from: { column: { name: 'To do' }, place: 1, done: false },
    place: 1,
    of: 1,
    synced: true,
  });
  expect(taskOf((await two.run(['task', 'show', short, '--json'])).stdout)).toMatchObject({
    column: { name: 'Doing' },
    done: false,
  });

  // Ticked: to the last column, done (AF-01).
  const done = await one.run(['task', 'done', short]);
  expect(done.exitCode).toBe(0);
  expect(done.stdout).toBe('Marked the task done, in Done, and uploaded it.\n');
  expect(taskOf((await two.run(['task', 'show', short, '--json'])).stdout)).toMatchObject({
    column: { name: 'Done' },
    done: true,
  });

  // Unticked on the other CLI: to the end of the first column, open (AF-02).
  const reopened = await two.run(['task', 'reopen', short, '--json']);
  expect(reopened.exitCode).toBe(0);
  expect(JSON.parse(reopened.stdout)).toMatchObject({ action: 'reopened', place: 2, of: 2, task: { done: false } });
  const listed = await one.run(['task', 'list', '--project', 'home']);
  expect(
    listed.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split(/\s{2,}/u).at(-1)),
  ).toEqual(['Sand the walls', 'Paint the hall']);

  // Sand moved to Doing, then Doing moved to the end: the last column now, its task done (UC-30 AF-04).
  expect((await one.run(['task', 'move', sand.id.slice(0, 8), '--column', 'Doing'])).exitCode).toBe(0);
  expect((await one.run(['project', 'column', 'move', 'home', 'Doing', '--to', '3', '--json'])).exitCode).toBe(0);
  expect(taskOf((await two.run(['task', 'show', sand.id, '--json'])).stdout)).toMatchObject({
    column: { name: 'Doing' },
    done: true,
  });
});

test('given a task, when moved to a place or a column its board does not have, then it is refused and exits 2 saying why', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const task = taskOf((await cli.run(['task', 'create', 'Call', '--project', 'home', '--json'])).stdout);

  // Act
  const place = await cli.run(['task', 'move', task.id, '--to', '2', '--json']);
  const column = await cli.run(['task', 'move', task.id, '--column', 'Review', '--json']);
  const nothing = await cli.run(['task', 'move', task.id, '--json']);

  // Assert
  expect([place, column, nothing].map((result) => result.exitCode)).toEqual([2, 2, 2]);
  expect(errorOf(place.stderr).message).toBe('--to is a place in the column: 1 for the first, up to 1.');
  expect(errorOf(column.stderr).code).toBe('column-not-found');
  expect(errorOf(nothing.stderr).message).toBe('Nothing to move: give --column, --to, or both.');
  expect(taskOf((await cli.run(['task', 'show', task.id, '--json'])).stdout).column.name).toBe('To do');
});

test('given a CLI holding an agent device keys, when it moves a task, then it is not refused as an agent: it looks for the task', async () => {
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
  const results = [
    await agent.run(['task', 'move', 'abc', '--column', 'Done', '--json']),
    await agent.run(['task', 'done', 'abc', '--json']),
    await agent.run(['task', 'reopen', 'abc', '--json']),
  ];

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2, 2]);
  expect(results.map((result) => errorOf(result.stderr).code)).toEqual([
    'task-not-found',
    'task-not-found',
    'task-not-found',
  ]);
});
