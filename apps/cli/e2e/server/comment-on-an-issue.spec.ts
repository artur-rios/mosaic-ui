import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-64 through the built executable: two CLIs of the account and a third holding only the issue project Mosaic app's
// key, as an agent device does. One CLI comments on app#1, from an argument and from a file; the other lists the thread in
// order with each comment's device and time (steps 1 to 3), edits a comment and deletes another, which leaves the thread
// on both (step 4). An empty comment is refused, exit 2 (AF-01). The agent device comments, edits and deletes its own
// comment, which the others show as it left it, and is refused, exit 8, editing or deleting a full device's (AF-02).
// One CLI moves app#1, with both CLIs' comments, to another issue project: the move's own sync encrypts them again with
// that project's key, and the other CLI shows the thread there, rejecting nothing (the owner's decision of 2026-12-12).
// How other devices mark and reject an agent device's comments, and which agent devices receive a moved issue's
// comments, is the core's tests' (comments.test.ts, moved-work-item-records.test.ts): no journey pairs an agent device
// through the server.
// Nothing depends on the day or the hour: times are compared as written, never against a clock.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const VAULT_KEYS_SECRET = 'mosaic.vault-keys';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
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
  return { email, one, two, projectId };
}

/**
 * A CLI of `email`'s account holding only the content key of the project `projectId`, which `holder` holds, as an agent
 * device given that project holds it (UC-11), put in its key file as pairing would. The CLI cannot add an agent device
 * yet (its device list of projects is empty), so the server lists this one as a full device: it shows what an agent
 * device does on its own side, not what the other devices mark or reject.
 */
async function agentOf(email: string, holder: { home: string }, projectId: string) {
  const keys = JSON.parse(await readFile(join(holder.home, 'data', 'keys.json'), 'utf8')) as {
    secrets: Record<string, string>;
  };
  const vault = JSON.parse(keys.secrets[VAULT_KEYS_SECRET] ?? '{}') as {
    contentKeys: Record<string, string>;
    projectKeys: Record<string, string>;
  };
  const keyId = vault.projectKeys[projectId] ?? '';
  const projectKey = vault.contentKeys[keyId];
  expect(projectKey).toBeDefined();
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const keyFile = join(home, 'data', 'keys.json');
  const stored = JSON.parse(await readFile(keyFile, 'utf8')) as { format: number; secrets: Record<string, string> };
  stored.secrets[AGENT_KEYS_SECRET] = JSON.stringify({ format: 1, contentKeys: { [keyId]: projectKey } });
  await writeFile(keyFile, JSON.stringify(stored));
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

test('given an agent device of the project, when it comments and changes its own and a full device’s comments, then its own are taken and the others refused naming the rule (AF-02)', async () => {
  // Arrange
  const { email, one, two, projectId } = await twoClis();
  const agent = await agentOf(email, one, projectId);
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
  expect(JSON.parse(written.stdout)).toMatchObject({ comment: { device: { current: true } }, synced: true });
  for (const refused of [otherEdit, otherDelete]) {
    expect(refused.exitCode).toBe(8);
    expect(errorOf(refused.stderr)).toMatchObject({
      code: 'agent-device-refused',
      message: expect.stringContaining('only the comments it wrote'),
    });
  }
  expect(commentsOf(onTwo.stdout).map((comment) => [comment.body, comment.editedAt === null])).toEqual([
    ['Please triage this.', true],
    ['Triaged: a duplicate of app#2.', false],
  ]);
  expect(shown.stdout).not.toContain('Oops.');
});

test('given an issue with comments from both CLIs, when one moves it to another issue project, then its thread goes with it at once, and the other takes it rejecting nothing', async () => {
  // Arrange
  const { one, two } = await twoClis();
  expect(
    (await one.run(['project', 'create', '--kind', 'issue', 'Mosaic web', '--key', 'web', '--json'])).exitCode,
  ).toBe(0);
  expect((await one.run(['issue', 'comment', 'app#1', 'I can take this.', '--json'])).exitCode).toBe(0);
  expect((await two.run(['issue', 'comment', 'app#1', 'Thanks.', '--json'])).exitCode).toBe(0);

  // Act: the move's sync re-encrypts both comments, the other CLI's too, under Mosaic web's key.
  const moved = await one.run(['issue', 'edit', 'app#1', '--project', 'web', '--json']);
  const again = await one.run(['sync', '--json']);
  const listed = await two.run(['issue', 'comments', 'web#1', '--json']);
  const synced = await two.run(['sync', '--json']);

  // Assert
  expect([moved, again, listed, synced].map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
  expect(JSON.parse(again.stdout)).toMatchObject({ pushed: 0, pending: 0, rejected: 0 });
  expect(commentsOf(listed.stdout).map((comment) => [comment.body, comment.device.current])).toEqual([
    ['I can take this.', false],
    ['Thanks.', true],
  ]);
  expect(JSON.parse(synced.stdout)).toMatchObject({ pending: 0, rejected: 0 });
});
