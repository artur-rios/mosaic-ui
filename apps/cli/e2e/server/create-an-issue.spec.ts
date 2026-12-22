import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-61 through the built executable (FR-CL-08): two CLIs of the account create issues in an issue project with
// `mosaic issue create`, each synced and numbered on the server, one after the other, and reported as app#1 and app#2;
// the other lists them with their references. A normal project gets a task instead, said so (AF-06); refusals exit 2
// (AF-01, AF-02). Against a server that cannot be reached, it fails with exit 6 and creates nothing, unless --draft,
// which keeps the draft without a number; it takes the next number at the next sync with the server (AF-05).

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const UNREACHABLE = 'http://127.0.0.1:9';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, server = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: server };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys; `offline` runs it against no server. */
async function cliOf(email: string) {
  const home = await folders.make();
  const env = environment(home);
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
  const run = (args: string[]) => mosaic([...args, '--no-input'], home, { env });
  const offline = (args: string[]) => mosaic([...args, '--no-input'], home, { env: environment(home, UNREACHABLE) });
  return { run, offline };
}

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

interface Created {
  created: 'issue' | 'task';
  workItem: { kind: string; number: number | null; reference: string | null; title: string };
  draft: boolean;
  synced: boolean;
}

test('given two CLIs of a vault, when each creates an issue, then each is numbered on the server and the other lists both (main flow, AF-06)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect(
    (await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'])).exitCode,
  ).toBe(0);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);

  // Act
  const first = await one.run([
    'issue',
    'create',
    'app',
    '--title',
    'Fix the login',
    '--description',
    'Since **12.3**',
    '--start',
    '2026-12-12',
    '--due',
    '2026-12-20',
    '--label',
    'bug',
    '--estimate',
    '2',
    '--subtask',
    'Reproduce',
    '--json',
  ]);
  const second = await two.run(['issue', 'create', 'app', '--title', 'Add dark mode', '--json']);
  const task = await two.run(['issue', 'create', 'home', '--title', 'Paint the hall', '--json']);
  const listed = await one.run(['task', 'list', '--project', 'app']);

  // Assert
  expect([first, second, task, listed].map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
  expect(JSON.parse(first.stdout)).toMatchObject({
    created: 'issue',
    draft: false,
    synced: true,
    workItem: {
      kind: 'Issue',
      number: 1,
      reference: 'app#1',
      title: 'Fix the login',
      description: 'Since **12.3**',
      startDate: '2026-12-12',
      dueDate: '2026-12-20',
      tags: ['bug'],
      estimate: 2,
      subtasks: [{ text: 'Reproduce', done: false }],
    },
  });
  expect((JSON.parse(second.stdout) as Created).workItem.reference).toBe('app#2');
  expect(JSON.parse(task.stdout)).toMatchObject({ created: 'task', workItem: { kind: 'Task', reference: null } });
  expect(listed.stdout).toContain('app#1 Fix the login');
  expect(listed.stdout).toContain('app#2 Add dark mode');
});

test('given an issue project, when issues are created with no title or a start after the due date, then each is refused and exits 2 (AF-01, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect(
    (await cli.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'])).exitCode,
  ).toBe(0);

  // Act
  const results = [
    await cli.run(['issue', 'create', 'app', '--title', ' ', '--json']),
    await cli.run([
      'issue',
      'create',
      'app',
      '--title',
      'Fix',
      '--start',
      '2026-12-21',
      '--due',
      '2026-12-20',
      '--json',
    ]),
  ];

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2]);
  expect(results.map((result) => errorOf(result.stderr).code)).toEqual(['task-title-required', 'task-start-after-due']);
});

test('given the server unreachable, when an issue is created, then it fails with exit 6 unless --draft, whose draft is numbered at the next sync (AF-05)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect(
    (await cli.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'])).exitCode,
  ).toBe(0);

  // Act
  const refused = await cli.offline(['issue', 'create', 'app', '--title', 'Fix the login', '--json']);
  const draft = await cli.offline(['issue', 'create', 'app', '--title', 'Add dark mode', '--draft', '--json']);
  const synced = await cli.run(['sync', '--json']);
  const listed = await cli.run(['task', 'list', '--project', 'app', '--json']);

  // Assert
  expect(refused.exitCode).toBe(6);
  expect(errorOf(refused.stderr).code).toBe('remote-unavailable');
  expect(draft.exitCode).toBe(0);
  expect(JSON.parse(draft.stdout)).toMatchObject({ created: 'issue', draft: true, workItem: { reference: null } });
  expect(synced.exitCode).toBe(0);
  const tasks = (JSON.parse(listed.stdout) as { tasks: { title: string; reference: string | null }[] }).tasks;
  expect(tasks.map((each) => [each.title, each.reference])).toEqual([['Add dark mode', 'app#1']]);
});
