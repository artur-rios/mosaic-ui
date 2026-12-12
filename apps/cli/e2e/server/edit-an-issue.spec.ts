import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-62 through the built executable: two CLIs of the account. One gives an issue a due time as it creates it (the
// owner's decision of 2026-12-12), edits it by its reference, app#1, and its checklist; the other shows the changes. One
// moves it to another issue project, where the server numbers it web#1, and app#1 addresses nothing any more, the next
// issue of Mosaic app being app#2. Moved without the server, it is a draft there, while the other CLI still shows app#1
// and changes its title meanwhile; the next sync numbers it and both keep the title (AF-03). Refusals exit 2 (AF-01).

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

interface IssueReport {
  id: string;
  number: number | null;
  reference: string | null;
  title: string;
  project: { key: string };
}

/** Two CLIs of a new account whose vault holds the issue projects Mosaic app (`app`) and Mosaic web (`web`). */
async function twoClis() {
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  for (const [name, key] of [
    ['Mosaic app', 'app'],
    ['Mosaic web', 'web'],
  ] as const) {
    expect((await one.run(['project', 'create', '--kind', 'issue', name, '--key', key, '--json'])).exitCode).toBe(0);
  }
  return { one, two };
}

test('given an issue, when one CLI edits it by its reference and moves it, then the other shows each change, and the new number there (main flow)', async () => {
  // Arrange
  const { one, two } = await twoClis();
  const created = await one.run([
    'issue',
    'create',
    'app',
    '--title',
    'Fix the login',
    '--due',
    '2026-12-20',
    '--due-time',
    '18:00',
    '--label',
    'bug',
    '--json',
  ]);

  // Act
  const edited = await one.run([
    'issue',
    'edit',
    'app#1',
    '--title',
    'Fix the login page',
    '--due-time',
    '09:30',
    '--add-label',
    'ui',
    '--remove-label',
    'BUG',
    '--json',
  ]);
  const added = await one.run(['issue', 'subtask', 'add', 'app#1', 'Reproduce', '--json']);
  const checked = await two.run(['issue', 'subtask', 'check', 'app#1', '1', '--json']);
  const shown = await two.run(['issue', 'show', 'app#1', '--json']);
  const moved = await one.run(['issue', 'edit', 'app#1', '--project', 'web', '--json']);
  const there = await two.run(['issue', 'show', 'web#1']);
  const gone = await two.run(['issue', 'show', 'app#1', '--json']);
  const next = await two.run(['issue', 'create', 'app', '--title', 'Add dark mode', '--json']);

  // Assert
  expect([created, edited, added, checked, shown, moved, there, next].map((result) => result.exitCode)).toEqual([
    0, 0, 0, 0, 0, 0, 0, 0,
  ]);
  expect(JSON.parse(created.stdout)).toMatchObject({
    workItem: { reference: 'app#1', dueDate: '2026-12-20', dueTime: '18:00' },
  });
  expect(JSON.parse(edited.stdout)).toMatchObject({ issue: { reference: 'app#1', tags: ['ui'] }, synced: true });
  expect(JSON.parse(shown.stdout)).toMatchObject({
    issue: {
      reference: 'app#1',
      title: 'Fix the login page',
      dueDate: '2026-12-20',
      dueTime: '09:30',
      tags: ['ui'],
      subtasks: [{ text: 'Reproduce', done: true }],
    },
  });
  expect(JSON.parse(moved.stdout)).toMatchObject({
    issue: { reference: 'web#1', project: { key: 'web' }, column: { name: 'To do' } },
    movedFrom: { key: 'app', reference: 'app#1' },
    synced: true,
  });
  expect(there.stdout).toContain('Fix the login page\nIssue web#1\n');
  expect(gone.exitCode).toBe(2);
  expect(errorOf(gone.stderr).code).toBe('issue-not-found');
  expect((JSON.parse(next.stdout) as { workItem: IssueReport }).workItem.reference).toBe('app#2');
});

test('given the server unreachable, when one CLI moves an issue, then it is a draft there; the other still shows app#1 and changes its title, and the next sync numbers it and keeps both changes (AF-03)', async () => {
  // Arrange
  const { one, two } = await twoClis();
  expect((await one.run(['issue', 'create', 'app', '--title', 'Fix the login', '--json'])).exitCode).toBe(0);
  expect((await two.run(['sync', '--json'])).exitCode).toBe(0);

  // Act
  const moved = await one.offline(['issue', 'edit', 'app#1', '--project', 'web', '--json']);
  const meanwhile = await two.run(['issue', 'edit', 'app#1', '--title', 'Fix the login page', '--json']);
  const synced = await one.run(['sync', '--json']);
  const onOne = await one.run(['issue', 'show', 'web#1', '--json']);
  const onTwo = await two.run(['issue', 'show', 'web#1', '--json']);

  // Assert
  expect([moved, meanwhile, synced, onOne, onTwo].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
  expect(JSON.parse(moved.stdout)).toMatchObject({
    issue: { number: null, reference: null, project: { key: 'web' } },
    movedFrom: { reference: 'app#1' },
    synced: false,
  });
  expect(JSON.parse(meanwhile.stdout)).toMatchObject({ issue: { reference: 'app#1', project: { key: 'app' } } });
  for (const shown of [onOne, onTwo]) {
    expect((JSON.parse(shown.stdout) as { issue: IssueReport }).issue).toMatchObject({
      reference: 'web#1',
      title: 'Fix the login page',
      project: { key: 'web' },
    });
  }
});

test('given an issue, when it is given an empty title, a due time without a due date, or a normal project to move to, then each is refused and exits 2 (AF-01)', async () => {
  // Arrange
  const { one } = await twoClis();
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  expect((await one.run(['issue', 'create', 'app', '--title', 'Fix the login', '--json'])).exitCode).toBe(0);

  // Act
  const results = [
    await one.run(['issue', 'edit', 'app#1', '--title', ' ', '--json']),
    await one.run(['issue', 'edit', 'app#1', '--due-time', '18:00', '--json']),
    await one.run(['issue', 'edit', 'app#1', '--project', 'home', '--json']),
    await one.run(['issue', 'edit', 'app#7', '--title', 'Fix', '--json']),
  ];

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2, 2, 2]);
  expect(results.map((result) => errorOf(result.stderr).code)).toEqual([
    'task-title-required',
    'task-due-date-required',
    'issue-project-not-issue',
    'issue-not-found',
  ]);
});
