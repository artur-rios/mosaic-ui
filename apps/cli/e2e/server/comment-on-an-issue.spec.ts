import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, mosaicInTerminal, temporaryFolders } from '../mosaic';

// UC-64 through the built executable: two CLIs of the account and an agent device paired from one of them for the
// issue project Mosaic app. One CLI comments on app#1, from an argument and from a file; the other lists the thread in
// order with each comment's device and time (steps 1 to 3), edits a comment and deletes another, which leaves the thread
// on both (step 4). An empty comment is refused, exit 2 (AF-01). The agent device comments, marked as an agent's on the
// full CLIs, edits and deletes its own comment, and is refused, exit 8, editing or deleting a full device's (AF-02).
// Nothing depends on the day or the hour: times are compared as written, never against a clock.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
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
  return { home, env, run };
}

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

interface ListedComment {
  id: string;
  body: string;
  device: { name: string; agent: boolean; current: boolean };
  createdAt: string;
  editedAt: string | null;
  mayChange: boolean;
}

function commentsOf(stdout: string): ListedComment[] {
  return (JSON.parse(stdout) as { comments: ListedComment[] }).comments;
}

function commentIdOf(stdout: string): string {
  return (JSON.parse(stdout) as { comment: { id: string } }).comment.id;
}

/** Two CLIs of a new account whose vault holds the issue project Mosaic app (`app`) and its issue app#1. */
async function twoClis() {
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const project = await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json']);
  expect(project.exitCode).toBe(0);
  expect((await one.run(['issue', 'create', 'app', '--title', 'Fix the login', '--json'])).exitCode).toBe(0);
  const projectId = (JSON.parse(project.stdout) as { project: { id: string } }).project.id;
  return { one, two, projectId };
}

/** An agent device named Triage bot, paired from `adder` at a terminal for the project `projectId` (UC-11). */
async function agentOf(adder: { home: string; env: Record<string, string> }, projectId: string) {
  const home = await folders.make();
  const env = environment(home);
  const adding = mosaicInTerminal(['device', 'add', '--kind', 'agent', '--project', projectId, '--json'], adder.home, {
    env: adder.env,
  });
  const code = (await adding.waitFor(/type ([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\./u))[1] ?? '';
  const pairing = mosaic(['pair', '--json', '--no-input', '--code', code, '--name', 'Triage bot'], home, { env });
  await adding.waitFor(/Approve this device\? \[y\/N\]/u);
  adding.type('y\n');
  const [added, paired] = await Promise.all([adding.done, pairing]);
  expect(added.exitCode).toBe(0);
  expect(paired.exitCode).toBe(0);
  expect(JSON.parse(paired.stdout)).toMatchObject({ deviceKind: 'Agent' });
  return { run: (args: string[]) => mosaic([...args, '--no-input'], home, { env }) };
}

test('given an issue, when one CLI comments and the other lists, edits and deletes comments, then both show the thread as it is (steps 1 to 4, AF-01)', async () => {
  // Arrange
  const { one, two } = await twoClis();
  const file = join(one.home, 'review.md');
  await writeFile(file, '## Review\n\n- the form\n- the **error** text\n');

  // Act
  const first = await one.run(['issue', 'comment', 'app#1', 'I can take this.', '--json']);
  const second = await one.run(['issue', 'comment', 'app#1', '--body-file', file, '--json']);
  const listed = await two.run(['issue', 'comments', 'app#1', '--json']);
  const shown = await two.run(['issue', 'comments', 'app#1']);
  const edited = await two.run(['issue', 'comment', 'edit', commentIdOf(first.stdout).slice(0, 8), 'I can take it.']);
  const deleted = await two.run(['issue', 'comment', 'delete', commentIdOf(second.stdout), '--yes', '--json']);
  const after = await one.run(['issue', 'comments', 'app#1', '--json']);
  const empty = await one.run(['issue', 'comment', 'app#1', '   ', '--json']);

  // Assert
  expect([first, second, listed, shown, edited, deleted, after].map((result) => result.exitCode)).toEqual([
    0, 0, 0, 0, 0, 0, 0,
  ]);
  expect(JSON.parse(first.stdout)).toMatchObject({
    issue: { reference: 'app#1' },
    comment: { body: 'I can take this.', editedAt: null },
    synced: true,
  });
  const thread = commentsOf(listed.stdout);
  expect(thread.map((comment) => [comment.body, comment.device.current, comment.device.agent])).toEqual([
    ['I can take this.', false, false],
    ['## Review\n\n- the form\n- the **error** text\n', false, false],
  ]);
  expect((thread[0]?.createdAt ?? '') <= (thread[1]?.createdAt ?? '')).toBe(true);
  expect(shown.stdout).toContain('Issue app#1, Fix the login: 2 comments.\n');
  expect(shown.stdout).toContain('\n    ## Review\n\n    - the form\n');
  expect(edited.stdout).toBe(`Edited comment ${commentIdOf(first.stdout).slice(0, 8)}, and uploaded it.\n`);
  expect(JSON.parse(deleted.stdout)).toMatchObject({ comment: { body: thread[1]?.body }, synced: true });
  const left = commentsOf(after.stdout);
  expect(left.map((comment) => comment.body)).toEqual(['I can take it.']);
  expect(left[0]?.editedAt).not.toBeNull();
  expect(empty.exitCode).toBe(2);
  expect(errorOf(empty.stderr).code).toBe('comment-body-required');
});

test('given an agent device of the project, when it comments and changes its own and a full device’s comments, then its own are taken, marked as an agent’s, and the others refused naming the rule (AF-02)', async () => {
  // Arrange
  const { one, two, projectId } = await twoClis();
  const agent = await agentOf(one, projectId);
  const mine = await one.run(['issue', 'comment', 'app#1', 'Please triage this.', '--json']);
  expect(mine.exitCode).toBe(0);

  // Act
  const written = await agent.run(['issue', 'comment', 'app#1', 'Triaged: a duplicate.', '--json']);
  const extra = await agent.run(['issue', 'comment', 'app#1', 'Oops.', '--json']);
  const ownEdit = await agent.run([
    'issue',
    'comment',
    'edit',
    commentIdOf(written.stdout),
    'Triaged: a duplicate of app#2.',
  ]);
  const ownDelete = await agent.run(['issue', 'comment', 'delete', commentIdOf(extra.stdout), '--yes', '--json']);
  const otherEdit = await agent.run(['issue', 'comment', 'edit', commentIdOf(mine.stdout), 'Done.', '--json']);
  const otherDelete = await agent.run(['issue', 'comment', 'delete', commentIdOf(mine.stdout), '--yes', '--json']);
  const onTwo = await two.run(['issue', 'comments', 'app#1', '--json']);
  const shown = await two.run(['issue', 'comments', 'app#1']);

  // Assert
  expect([written, extra, ownEdit, ownDelete, onTwo].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
  expect(JSON.parse(written.stdout)).toMatchObject({
    comment: { device: { agent: true, current: true } },
    synced: true,
  });
  for (const refused of [otherEdit, otherDelete]) {
    expect(refused.exitCode).toBe(8);
    expect(errorOf(refused.stderr)).toMatchObject({
      code: 'agent-device-refused',
      message: expect.stringContaining('only the comments it wrote'),
    });
  }
  expect(commentsOf(onTwo.stdout).map((comment) => [comment.body, comment.device.agent])).toEqual([
    ['Please triage this.', false],
    ['Triaged: a duplicate of app#2.', true],
  ]);
  expect(commentsOf(onTwo.stdout)[1]?.device.name).toBe('Triage bot');
  expect(shown.stdout).toContain('  Triage bot (agent device), ');
  expect(shown.stdout).not.toContain('Oops.');
});
