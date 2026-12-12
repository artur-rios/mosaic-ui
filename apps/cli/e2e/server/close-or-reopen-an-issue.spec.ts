import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-63 through the built executable: two CLIs of the account. One closes app#1 as not planned, and the other shows it
// closed so, in the last column, then changes its reason without moving it (AF-01); the list says its state. One
// reopens it, to the first column, its reference kept (step 3). `mosaic task move` into the last column closes it as
// completed, and out of it reopens it there (AF-01, AF-02). One reopens it without the server while the other changes
// its reason later: the next sync merges the two, and the settling keeps it open without a reason on both.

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

/** Two CLIs of a new account whose vault holds the issue project Mosaic app (`app`) and its issue app#1, Fix the login. */
async function twoClis() {
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect(
    (await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'])).exitCode,
  ).toBe(0);
  const created = await one.run(['issue', 'create', 'app', '--title', 'Fix the login', '--json']);
  expect(created.exitCode).toBe(0);
  const { id } = (JSON.parse(created.stdout) as { workItem: { id: string } }).workItem;
  return { one, two, id };
}

test('given an issue, when one CLI closes it as not planned, the other changes its reason, and the first reopens it, then each shows every change (main flow, AF-01)', async () => {
  // Arrange
  const { one, two } = await twoClis();

  // Act
  const closed = await one.run(['issue', 'close', 'app#1', '--not-planned', '--json']);
  const shown = await two.run(['issue', 'show', 'app#1']);
  const changed = await two.run(['issue', 'close', 'app#1', '--json']);
  const listed = await one.run(['task', 'list', '--project', 'app']);
  const reopened = await one.run(['issue', 'reopen', 'app#1']);
  const after = await two.run(['issue', 'show', 'app#1', '--json']);
  const missing = await two.run(['issue', 'close', 'app#7', '--json']);

  // Assert
  expect([closed, shown, changed, listed, reopened, after].map((result) => result.exitCode)).toEqual([
    0, 0, 0, 0, 0, 0,
  ]);
  expect(JSON.parse(closed.stdout)).toMatchObject({
    issue: { reference: 'app#1', done: true, closeReason: 'NotPlanned', column: { name: 'Closed' } },
    action: 'closed',
    changed: true,
    from: { column: { name: 'To do' }, closeReason: null },
    synced: true,
  });
  expect(shown.stdout).toContain('Fix the login\nIssue app#1\nClosed — not planned\n');
  expect(JSON.parse(changed.stdout)).toMatchObject({
    issue: { closeReason: 'Completed', column: { name: 'Closed' } },
    from: { closeReason: 'NotPlanned' },
    synced: true,
  });
  expect(listed.stdout).toMatch(/app#1 Fix the login \(closed — completed\)\n$/u);
  expect(reopened.stdout).toBe('Reopened issue app#1, in To do, and uploaded it.\n');
  expect(JSON.parse(after.stdout)).toMatchObject({
    issue: { reference: 'app#1', done: false, closeReason: null, column: { name: 'To do' } },
  });
  expect(missing.exitCode).toBe(2);
  expect(errorOf(missing.stderr).code).toBe('issue-not-found');
});

test('given an issue, when it is moved into the last column and out with `mosaic task move`, then it closes as completed and reopens where it lands (AF-01, AF-02)', async () => {
  // Arrange
  const { one, two, id } = await twoClis();

  // Act
  const into = await one.run(['task', 'move', id, '--column', 'closed', '--json']);
  const closedOnTwo = await two.run(['issue', 'show', 'app#1', '--json']);
  const out = await two.run(['task', 'move', id, '--column', 'Doing']);
  const openOnOne = await one.run(['issue', 'show', 'app#1', '--json']);

  // Assert
  expect([into, closedOnTwo, out, openOnOne].map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
  expect(JSON.parse(into.stdout)).toMatchObject({ task: { done: true, closeReason: 'Completed' } });
  expect(JSON.parse(closedOnTwo.stdout)).toMatchObject({ issue: { done: true, closeReason: 'Completed' } });
  expect(out.stdout).toBe('Moved issue app#1 to Doing, place 1 of 1: it is open again, and uploaded it.\n');
  expect(JSON.parse(openOnOne.stdout)).toMatchObject({
    issue: { done: false, closeReason: null, column: { name: 'Doing' } },
  });
});

test('given a closed issue, when one CLI reopens it without the server and the other changes its reason later, then after the next sync it is open without a reason on both', async () => {
  // Arrange
  const { one, two } = await twoClis();
  expect((await one.run(['issue', 'close', 'app#1', '--not-planned', '--json'])).exitCode).toBe(0);
  expect((await two.run(['sync', '--json'])).exitCode).toBe(0);

  // Act
  const reopened = await one.offline(['issue', 'reopen', 'app#1', '--json']);
  const changed = await two.run(['issue', 'close', 'app#1', '--json']);
  const onOne = await one.run(['issue', 'show', 'app#1', '--json']);
  const onTwo = await two.run(['issue', 'show', 'app#1', '--json']);

  // Assert
  expect([reopened, changed, onOne, onTwo].map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
  expect(JSON.parse(reopened.stdout)).toMatchObject({ issue: { done: false }, synced: false });
  expect(JSON.parse(changed.stdout)).toMatchObject({ issue: { done: true, closeReason: 'Completed' } });
  for (const shown of [onOne, onTwo]) {
    expect(JSON.parse(shown.stdout)).toMatchObject({
      issue: { reference: 'app#1', done: false, closeReason: null, column: { name: 'To do' } },
    });
  }
});
