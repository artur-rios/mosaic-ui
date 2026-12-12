import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-65 through the built executable: two CLIs of the account and a third holding only the issue project Mosaic app's
// key, as an agent device does. One CLI creates a milestone with a description from a file and a due date, and an issue
// in it; the other lists it with its progress, which follows the issue's closing at once (steps 1 to 3, UC-63 AF-03),
// closes and reopens it, and edits it; a title taken is refused, exit 2 (AF-01). Deleted, it leaves its issue and is in
// the other's Trash, and restored it is on none (AF-02). The agent device creates, edits, closes and reopens milestones
// and is refused, exit 8, deleting one (AF-03). A project deleted with its issues moved takes its milestones along,
// under the other project's key, which the other CLI takes rejecting nothing (FR-PJ-10).
// Nothing depends on the day or the hour: due dates are fixed days, never compared against a clock.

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

interface ListedMilestone {
  id: string;
  title: string;
  description: string | null;
  dueDate: string | null;
  closed: boolean;
  progress: { closed: number; total: number };
}

function milestonesOf(stdout: string): ListedMilestone[] {
  return (JSON.parse(stdout) as { milestones: ListedMilestone[] }).milestones;
}

test('given an issue project, when one CLI creates a milestone and an issue in it and the other follows, closes, reopens, edits and deletes it, then both show it as it is (steps 1 to 3, AF-01, AF-02, AF-04)', async () => {
  // Arrange
  const { one, two } = await twoClis();
  const file = join(one.home, 'beta.md');
  await writeFile(file, '## Beta\\n\\nThe first cut.\\n');

  // Act
  const created = await one.run([
    'milestone',
    'create',
    'app',
    '--title',
    'Beta',
    '--due',
    '2027-01-15',
    '--description-file',
    file,
    '--json',
  ]);
  const empty = await two.run(['milestone', 'list', 'app', '--json']);
  const issue = await one.run(['issue', 'create', 'app', '--title', 'Dark mode', '--milestone', 'beta', '--json']);
  const open = await two.run(['milestone', 'list', 'app']);
  const closedIssue = await one.run(['issue', 'close', 'app#2']);
  const progressed = await two.run(['milestone', 'list', 'app', '--json']);
  const closed = await two.run(['milestone', 'close', 'app', 'BETA', '--json']);
  const reopened = await one.run(['milestone', 'reopen', 'app', 'Beta']);
  const taken = await one.run(['milestone', 'create', 'app', '--title', 'beta', '--json']);
  const edited = await two.run(['milestone', 'edit', 'app', 'beta', '--title', 'Beta 1', '--no-due']);
  const shown = await one.run(['issue', 'show', 'app#2']);
  const deleted = await one.run(['milestone', 'delete', 'app', 'Beta 1', '--json']);
  const trash = await two.run(['trash', 'list', '--json']);
  const restored = await two.run([
    'trash',
    'restore',
    (JSON.parse(created.stdout) as { milestone: { id: string } }).milestone.id,
  ]);
  const after = await one.run(['issue', 'show', 'app#2', '--json']);
  const listed = await one.run(['milestone', 'list', 'app', '--json']);

  // Assert
  expect(
    [
      created,
      empty,
      issue,
      open,
      closedIssue,
      progressed,
      closed,
      reopened,
      edited,
      shown,
      deleted,
      trash,
      restored,
      after,
      listed,
    ].map((result) => result.exitCode),
  ).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(JSON.parse(created.stdout)).toMatchObject({
    action: 'created',
    milestone: { title: 'Beta', description: '## Beta\\n\\nThe first cut.\\n', dueDate: '2027-01-15', closed: false },
    synced: true,
  });
  expect(milestonesOf(empty.stdout)).toEqual([
    expect.objectContaining({ title: 'Beta', progress: { closed: 0, total: 0 } }),
  ]);
  expect(JSON.parse(issue.stdout)).toMatchObject({
    workItem: { reference: 'app#2', milestone: { title: 'Beta', closed: false } },
  });
  expect(open.stdout).toMatch(/ {2}open {2}due 2027-01-15 {2}0 of 1 issue closed {2}Beta\\n$/u);
  expect(milestonesOf(progressed.stdout)[0]?.progress).toEqual({ closed: 1, total: 1 });
  expect(JSON.parse(closed.stdout)).toMatchObject({ action: 'closed', changed: true, milestone: { closed: true } });
  expect(reopened.stdout).toBe('Reopened the milestone Beta, and uploaded it.\\n');
  expect(taken.exitCode).toBe(2);
  expect(errorOf(taken.stderr).code).toBe('milestone-title-taken');
  expect(edited.stdout).toBe('Changed the milestone Beta 1 in Mosaic app (key app), and uploaded it.\\n');
  expect(shown.stdout).toContain('\\nMilestone Beta 1\\n');
  expect(JSON.parse(deleted.stdout)).toMatchObject({ milestone: { title: 'Beta 1' }, issues: 1, synced: true });
  expect((JSON.parse(trash.stdout) as { entries: unknown[] }).entries).toEqual([
    expect.objectContaining({
      kind: 'milestone',
      path: 'Beta 1',
      milestone: expect.objectContaining({ needsProject: false }),
    }),
  ]);
  expect(restored.stdout).toContain('Restored the milestone Beta 1 to Mosaic app (key app)');
  expect((JSON.parse(after.stdout) as { issue: { milestone: unknown } }).issue.milestone).toBeNull();
  expect(milestonesOf(listed.stdout)).toEqual([
    expect.objectContaining({ title: 'Beta 1', dueDate: null, progress: { closed: 0, total: 0 } }),
  ]);
});

test('given an agent device of the project, when it manages a milestone and deletes it, then its changes are taken and the deletion refused naming the rule (AF-03)', async () => {
  // Arrange
  const { email, one, two, projectId } = await twoClis();
  const agent = await agentOf(email, one, projectId);

  // Act
  const created = await agent.run(['milestone', 'create', 'app', '--title', 'Beta', '--json']);
  const edited = await agent.run(['milestone', 'edit', 'app', 'Beta', '--due', '2027-01-15', '--json']);
  const closed = await agent.run(['milestone', 'close', 'app', 'Beta', '--json']);
  const reopened = await agent.run(['milestone', 'reopen', 'app', 'Beta', '--json']);
  const set = await agent.run(['issue', 'edit', 'app#1', '--milestone', 'Beta', '--json']);
  const refused = await agent.run(['milestone', 'delete', 'app', 'Beta', '--json']);
  const listed = await two.run(['milestone', 'list', 'app', '--json']);

  // Assert
  expect([created, edited, closed, reopened, set, listed].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(refused.exitCode).toBe(8);
  expect(errorOf(refused.stderr)).toEqual({
    code: 'agent-device-refused',
    message: 'An agent device cannot delete milestones. Use a full device.',
  });
  expect(milestonesOf(listed.stdout)).toEqual([
    expect.objectContaining({ title: 'Beta', dueDate: '2027-01-15', closed: false, progress: { closed: 0, total: 1 } }),
  ]);
});

test('given an issue project with a milestone, when it is deleted with its issues moved to another, then its milestone goes along, numbered, and the other CLI takes it rejecting nothing (FR-PJ-10)', async () => {
  // Arrange
  const { one, two } = await twoClis();
  expect(
    (await one.run(['project', 'create', '--kind', 'issue', 'Mosaic web', '--key', 'web', '--json'])).exitCode,
  ).toBe(0);
  expect((await one.run(['milestone', 'create', 'web', '--title', 'Beta', '--json'])).exitCode).toBe(0);
  expect((await one.run(['milestone', 'create', 'app', '--title', 'beta', '--json'])).exitCode).toBe(0);
  expect((await one.run(['issue', 'edit', 'app#1', '--milestone', 'beta', '--json'])).exitCode).toBe(0);

  // Act
  const deleted = await one.run(['project', 'delete', 'app', '--issues', 'web', '--yes', '--json']);
  const again = await one.run(['sync', '--json']);
  const listed = await two.run(['milestone', 'list', 'web', '--json']);
  const shown = await two.run(['issue', 'show', 'web#1', '--json']);
  const synced = await two.run(['sync', '--json']);

  // Assert
  expect([deleted, again, listed, shown, synced].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
  expect(JSON.parse(deleted.stdout)).toMatchObject({ held: { workItems: 1, milestones: 1 } });
  expect(JSON.parse(again.stdout)).toMatchObject({ pending: 0, rejected: 0 });
  expect(milestonesOf(listed.stdout).map((each) => [each.title, each.progress])).toEqual([
    ['Beta', { closed: 0, total: 0 }],
    ['beta 2', { closed: 0, total: 1 }],
  ]);
  expect(JSON.parse(shown.stdout)).toMatchObject({ issue: { milestone: { title: 'beta 2' } } });
  expect(JSON.parse(synced.stdout)).toMatchObject({ pending: 0, rejected: 0 });
});
