import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-69 through the built executable: two CLIs of the account and a third holding only the issue project Mosaic app's
// key, as an agent device does. One CLI renames app#1 and comments on it; the other lists its history, newest first,
// with each entry's id, device and fields, its comment's entry among them (step 1), and the device's changes across the
// vault (FR-HI-03); it undoes the rename by the start of its id, and the first CLI shows the old title (steps 2 and 3).
// Renamed again, undoing the first rename once more exits 8 naming the title changed since, and --anyway restores it
// (AF-01). Undoing the issue's creation asks to confirm, and with --yes puts it in the Trash. The agent device reads
// the history of its project's issue, and is refused undoing, exit 8 (AF-04). Nothing depends on the day or the hour:
// no time is compared.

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

/** A CLI of `email`'s account holding only the content key of the project `projectId`, as an agent device does. */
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

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

interface Entry {
  id: string;
  item: { kind: string; reference: string | null };
  device: { id: string; name: string; current: boolean };
  action: string;
  changes: { field: string; old: string; new: string }[];
  comment: { id: string } | null;
  undoes: string | null;
  undoneBy: { id: string } | null;
}

function entriesOf(stdout: string): Entry[] {
  return (JSON.parse(stdout) as { entries: Entry[] }).entries;
}

/** The entry of `entries` that changed the title from `from` to `to`. */
function renaming(entries: Entry[], from: string, to: string): Entry | undefined {
  return entries.find((entry) => entry.changes.some((change) => change.old === from && change.new === to));
}

async function titleOf(cli: { run: (args: string[]) => Promise<{ stdout: string }> }): Promise<string> {
  return (JSON.parse((await cli.run(['issue', 'show', 'app#1', '--json'])).stdout) as { issue: { title: string } })
    .issue.title;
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

test('given an issue renamed and commented on by one CLI, when the other lists its history and undoes the rename, then both show the old title; a title changed since needs --anyway (steps 1 to 3, AF-01)', async () => {
  // Arrange
  const { one, two } = await twoClis();
  expect((await one.run(['issue', 'edit', 'app#1', '--title', 'Fix the login page'])).exitCode).toBe(0);
  expect((await one.run(['issue', 'comment', 'app#1', 'It fails on Safari.'])).exitCode).toBe(0);

  // Act
  const listed = await two.run(['history', 'issue', 'app#1', '--json']);
  const text = await two.run(['history', 'issue', 'app#1']);
  const entries = entriesOf(listed.stdout);
  const rename = renaming(entries, 'Fix the login', 'Fix the login page');
  const device = rename?.device.id ?? '';
  const changes = await two.run(['history', 'device', device.slice(0, 8), '--json']);
  const undone = await two.run(['history', 'undo', rename?.id.slice(0, 8) ?? '', '--json']);
  const back = await titleOf(one);

  // Assert
  expect([listed.exitCode, text.exitCode, changes.exitCode, undone.exitCode]).toEqual([0, 0, 0, 0]);
  expect(entries.map((entry) => [entry.action, entry.comment === null])).toEqual([
    ['created', false],
    ['changed', true],
    ['created', true],
  ]);
  expect(rename?.device.current).toBe(false);
  expect(text.stdout).toContain(`${rename?.id.slice(0, 8) ?? ''}  `);
  expect(text.stdout).toContain('    Title: Fix the login → Fix the login page');
  const byOne = entriesOf(changes.stdout);
  expect(byOne.every((entry) => entry.device.id === device)).toBe(true);
  expect(new Set(byOne.map((entry) => entry.item.kind))).toEqual(new Set(['project', 'view', 'issue', 'comment']));
  expect(
    byOne.filter((entry) => entry.item.kind === 'issue' || entry.item.kind === 'comment').map((e) => e.item.reference),
  ).toEqual(['app#1', 'app#1', 'app#1']);
  expect(JSON.parse(undone.stdout)).toMatchObject({ undone: { id: rename?.id }, synced: true });
  expect(back).toBe('Fix the login');

  // Arrange: renamed again on the first CLI.
  expect((await one.run(['issue', 'edit', 'app#1', '--title', 'Fix the sign-in'])).exitCode).toBe(0);

  // Act
  const refused = await two.run(['history', 'undo', rename?.id ?? '', '--json']);
  const kept = await titleOf(one);
  const anyway = await two.run(['history', 'undo', rename?.id ?? '', '--anyway']);
  const restored = await titleOf(one);

  // Assert
  expect(refused.exitCode).toBe(8);
  expect(errorOf(refused.stderr)).toEqual({
    code: 'history-changed-since',
    message:
      'Changed since this change: Title (now "Fix the sign-in", restored "Fix the login"). Pass --anyway to restore it too.',
  });
  expect(kept).toBe('Fix the sign-in');
  expect(anyway.exitCode).toBe(0);
  expect(anyway.stdout).toMatch(
    /^Undid change [0-9a-f]{8} of issue app#1 "Fix the login" \(change [0-9a-f]{8}\), and uploaded it\.\n$/u,
  );
  expect(restored).toBe('Fix the login');
  const after = entriesOf((await one.run(['history', 'issue', 'app#1', '--json'])).stdout);
  expect(after[0]?.undoes).toBe(rename?.id);
  expect(renaming(after, 'Fix the login', 'Fix the login page')?.undoneBy?.id).toBe(after[0]?.id);
});

test('given an issue, when its creation is undone, then it asks to confirm, and with --yes it goes to the Trash on both CLIs', async () => {
  // Arrange
  const { one, two } = await twoClis();
  const created = entriesOf((await two.run(['history', 'issue', 'app#1', '--json'])).stdout).find(
    (entry) => entry.action === 'created',
  );

  // Act
  const unconfirmed = await two.run(['history', 'undo', created?.id ?? '']);
  const deleted = await two.run(['history', 'undo', created?.id ?? '', '--yes', '--json']);
  const gone = await one.run(['issue', 'show', 'app#1', '--json']);
  const trash = await one.run(['trash', 'list', '--json']);

  // Assert
  expect(unconfirmed.exitCode).toBe(2);
  expect(deleted.exitCode).toBe(0);
  expect(gone.exitCode).toBe(2);
  expect(trash.stdout).toContain('Fix the login');
});

test('given an agent device of the project, when it reads the issue’s history and undoes a change, then it reads it and is refused undoing, exit 8 (AF-04)', async () => {
  // Arrange
  const { email, one, projectId } = await twoClis();
  expect((await one.run(['issue', 'edit', 'app#1', '--title', 'Fix the login page'])).exitCode).toBe(0);
  const agent = await agentOf(email, one, projectId);

  // Act
  const listed = await agent.run(['history', 'issue', 'app#1', '--json']);
  const rename = renaming(entriesOf(listed.stdout), 'Fix the login', 'Fix the login page');
  const refused = await agent.run(['history', 'undo', rename?.id ?? '', '--json']);

  // Assert
  expect(listed.exitCode).toBe(0);
  expect(rename).toBeDefined();
  expect(refused.exitCode).toBe(8);
  expect(errorOf(refused.stderr)).toEqual({
    code: 'agent-device-refused',
    message: 'An agent device cannot undo changes from the history. Use a full device.',
  });
  expect(await titleOf(one)).toBe('Fix the login page');
});
