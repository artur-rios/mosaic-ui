import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-51 through the built executable: one CLI of the account deletes a note and a folder with what is in it; a second
// CLI lists them with `mosaic trash list`, each with its deletion date and days left, and restores both with `mosaic
// trash restore`, one by its path and one by its id, each syncing once; the first CLI finds them back in its vault
// folder after its sync, found by search again, its Trash area empty. A name taken since comes back numbered (AF-01). A
// CLI holding an agent device's keys is refused. Neither prints a note's text. An issue whose issue project is in the
// Trash brings it back with it, keeping its number (AF-04); one whose project is gone for good needs --project, without
// which it fails naming it (FR-CL-10), and is numbered in the issue project it goes into (AF-05).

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
  const run = (args: string[]) => mosaic([...args, '--json', '--no-input'], home, { env });
  const edit = (note: string, text: string) =>
    mosaic(['note', 'edit', note, '--stdin', '--json', '--no-input'], home, { env, input: text });
  return { home, run, edit, vault: join(home, 'data', 'vault'), trash: join(home, 'data', 'trash') };
}

async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll('\\', '/'),
    )
    .sort();
}

interface Listed {
  entries: { id: string; kind: string; path: string; trashedAt: string; daysLeft: number; expired: boolean }[];
}

test('given a note and a folder deleted on one CLI, when another lists the Trash and restores both, then they are back in both vault folders and found by search', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  for (const args of [
    ['note', 'create', 'Plan'],
    ['note', 'create', 'Idea', '--folder', 'Work'],
    ['note', 'create', 'Later', '--folder', 'Work/Deep'],
  ]) {
    expect((await one.run(args)).exitCode).toBe(0);
  }
  expect((await one.edit('Plan', 'the roadmap\n')).exitCode).toBe(0);
  expect((await one.edit('Work/Idea', 'a harbour idea\n')).exitCode).toBe(0);
  expect((await one.run(['note', 'delete', 'Plan'])).exitCode).toBe(0);
  expect((await one.run(['folder', 'delete', 'Work'])).exitCode).toBe(0);
  expect(await filesIn(one.vault)).toEqual([]);

  // Act
  const listed = await two.run(['trash', 'list']);
  const entries = (JSON.parse(listed.stdout) as Listed).entries;
  const byPath = await two.run(['trash', 'restore', 'plan.md']);
  const byId = await two.run(['trash', 'restore', entries[0]?.id ?? '']);
  const empty = await two.run(['trash', 'list']);
  const synced = await one.run(['sync']);

  // Assert
  for (const result of [listed, byPath, byId, empty, synced]) {
    expect(result.exitCode).toBe(0);
  }
  expect(entries.map((entry) => [entry.kind, entry.path, entry.expired])).toEqual([
    ['folder', 'Work', false],
    ['note', 'Plan.md', false],
  ]);
  // Deleted a moment ago: 30 days left, or 29 when midnight passed in between.
  expect(entries.every((entry) => entry.daysLeft >= 29 && entry.daysLeft <= 30)).toBe(true);
  expect(JSON.parse(byPath.stdout)).toMatchObject({ kind: 'note', path: 'Plan.md', renamed: [], synced: true });
  expect(JSON.parse(byId.stdout)).toMatchObject({
    kind: 'folder',
    path: 'Work',
    files: ['Work/Deep/Later.md', 'Work/Idea.md'],
    folders: ['Work'],
    synced: true,
  });
  expect(JSON.parse(empty.stdout)).toEqual({ entries: [], outOfDate: false });
  for (const cli of [one, two]) {
    expect(await filesIn(cli.vault)).toEqual(['Plan.md', 'Work/Deep/Later.md', 'Work/Idea.md']);
    expect(await filesIn(cli.trash)).toEqual([]);
    expect(await readFile(join(cli.vault, 'Plan.md'), 'utf8')).toBe('the roadmap\n');
    expect(JSON.parse((await cli.run(['note', 'search', 'harbour'])).stdout)).toMatchObject({ total: 1 });
  }
  for (const result of [listed, byPath, byId]) {
    expect(result.stdout + result.stderr).not.toMatch(/roadmap|harbour/u);
  }
});

test('given a note deleted and another made at its path since, when restored, then it comes back numbered on both CLIs (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['note', 'create', 'Plan'])).exitCode).toBe(0);
  expect((await one.edit('Plan', 'the old plan\n')).exitCode).toBe(0);
  expect((await one.run(['note', 'delete', 'Plan'])).exitCode).toBe(0);
  expect((await one.run(['note', 'create', 'Plan'])).exitCode).toBe(0);

  // Act
  const restored = await one.run(['trash', 'restore', 'Plan.md']);
  const synced = await two.run(['sync']);

  // Assert
  expect([restored.exitCode, synced.exitCode]).toEqual([0, 0]);
  expect(JSON.parse(restored.stdout)).toMatchObject({
    from: 'Plan.md',
    path: 'Plan 1.md',
    renamed: [{ from: 'Plan.md', to: 'Plan 1.md' }],
    synced: true,
  });
  for (const cli of [one, two]) {
    expect(await filesIn(cli.vault)).toEqual(['Plan 1.md', 'Plan.md']);
    expect(await readFile(join(cli.vault, 'Plan 1.md'), 'utf8')).toBe('the old plan\n');
  }
});

test('given an issue deleted on one CLI, then its project, when the other restores it, then the project comes back with it; its project gone for good, it needs --project and is numbered there (AF-04, AF-05)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  for (const [name, key] of [
    ['Mosaic app', 'app'],
    ['Mosaic web', 'web'],
  ] as const) {
    expect((await one.run(['project', 'create', '--kind', 'issue', name, '--key', key])).exitCode).toBe(0);
  }
  const created = await one.run(['issue', 'create', 'app', '--title', 'Fix the login']);
  const { id, reference } = (JSON.parse(created.stdout) as { workItem: { id: string; reference: string } }).workItem;
  expect(reference).toBe('app#1');
  const deleteIssueAndProject = async () => {
    expect((await one.run(['task', 'delete', id])).exitCode).toBe(0);
    expect((await one.run(['project', 'delete', 'app', '--yes'])).exitCode).toBe(0);
  };
  const entryOf = async () =>
    (
      JSON.parse((await two.run(['trash', 'list'])).stdout) as {
        entries: { id: string; task?: { issue: boolean; withProject: boolean; needsProject: boolean } }[];
      }
    ).entries.find((entry) => entry.id === id);
  await deleteIssueAndProject();

  // Act: its project in the Trash (AF-04).
  const withProject = await entryOf();
  const restored = await two.run(['trash', 'restore', id]);

  // Assert
  expect(withProject?.task).toMatchObject({ issue: true, withProject: true, needsProject: false });
  expect(restored.exitCode).toBe(0);
  expect(JSON.parse(restored.stdout)).toMatchObject({
    task: { project: { key: 'app' }, issue: true, projectRestored: true, moved: false, reference: 'app#1' },
    synced: true,
  });
  expect(JSON.parse((await one.run(['issue', 'show', 'app#1'])).stdout)).toMatchObject({
    issue: { id, title: 'Fix the login' },
  });

  // Act: its project gone for good (AF-05).
  await deleteIssueAndProject();
  expect((await one.run(['trash', 'delete', 'Mosaic app', '--yes'])).exitCode).toBe(0);
  const needsProject = await entryOf();
  const without = await two.run(['trash', 'restore', id]);
  const into = await two.run(['trash', 'restore', id, '--project', 'web']);

  // Assert
  expect(needsProject?.task).toMatchObject({ issue: true, withProject: false, needsProject: true });
  expect(without.exitCode).toBe(2);
  const refusal = JSON.parse(without.stderr.trim().split('\n').at(-1) ?? '{}') as {
    error: { code: string; message: string };
  };
  expect(refusal.error.code).toBe('issue-project-needed');
  expect(refusal.error.message).toContain('--project <issue-project-key>');
  expect(into.exitCode).toBe(0);
  expect(JSON.parse(into.stdout)).toMatchObject({
    task: { project: { key: 'web' }, issue: true, projectRestored: false, moved: true, reference: 'web#1' },
    synced: true,
  });
  expect(JSON.parse((await one.run(['issue', 'show', 'web#1'])).stdout)).toMatchObject({
    issue: { id, title: 'Fix the login' },
  });
});

test('given a CLI holding an agent device keys, when it lists or restores the Trash, then it is refused and exits 8', async () => {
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
  const results = [await agent.run(['trash', 'list']), await agent.run(['trash', 'restore', 'Plan.md'])];

  // Assert
  for (const result of results) {
    expect(result.exitCode).toBe(8);
    const error = result.stderr.trim().split('\n').at(-1) ?? '{}';
    expect(JSON.parse(error)).toMatchObject({ error: { code: 'agent-device-refused' } });
    expect(result.stdout).toBe('');
  }
});
