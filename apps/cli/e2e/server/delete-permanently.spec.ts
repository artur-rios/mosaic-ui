import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-52 through the built executable: one CLI of the account deletes a note and a folder to the Trash; a second CLI
// deletes the note permanently with `mosaic trash delete --yes`, and empties the Trash with `mosaic trash empty --yes`,
// each syncing once; after its sync the first CLI holds nothing of them, in its vault folder, its Trash area or its
// Trash list. Without --yes and with --no-input, nothing is deleted. A note restored on one CLI before the other's
// deletion reaches the server comes back there instead, and the command says so. A note edited on one CLI offline and
// deleted permanently on the other meanwhile is kept as a new note when the first syncs (FR-SY-27). A CLI holding an
// agent device's keys is refused (AF-03). None prints a note's text.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, serverUrl = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: serverUrl };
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
  // A loopback port nothing listens on: the server cannot be reached, so the edit waits to upload.
  const editOffline = (note: string, text: string) =>
    mosaic(['note', 'edit', note, '--stdin', '--json', '--no-input'], home, {
      env: environment(home, 'http://127.0.0.1:9'),
      input: text,
    });
  return { home, run, edit, editOffline, vault: join(home, 'data', 'vault'), trash: join(home, 'data', 'trash') };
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
  entries: { id: string; kind: string; path: string }[];
}

test('given a note and a folder in the Trash, when another CLI deletes the note permanently and empties the Trash, then nothing of them is left on either CLI', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  for (const args of [
    ['note', 'create', 'Plan'],
    ['note', 'create', 'Kept'],
    ['note', 'create', 'Idea', '--folder', 'Work'],
  ]) {
    expect((await one.run(args)).exitCode).toBe(0);
  }
  expect((await one.edit('Plan', 'the roadmap\n')).exitCode).toBe(0);
  expect((await one.edit('Work/Idea', 'a harbour idea\n')).exitCode).toBe(0);
  expect((await one.run(['note', 'delete', 'Plan'])).exitCode).toBe(0);
  expect((await one.run(['folder', 'delete', 'Work'])).exitCode).toBe(0);
  expect((await two.run(['trash', 'list'])).exitCode).toBe(0);

  // Act
  const refused = await two.run(['trash', 'delete', 'Plan.md']);
  const deleted = await two.run(['trash', 'delete', 'plan.md', '--yes']);
  const emptied = await two.run(['trash', 'empty', '--yes']);
  const synced = await one.run(['sync']);
  const listed = await one.run(['trash', 'list']);

  // Assert
  expect(refused.exitCode).toBe(2);
  expect(JSON.parse(refused.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({ error: { code: 'usage' } });
  for (const result of [deleted, emptied, synced, listed]) {
    expect(result.exitCode).toBe(0);
  }
  expect(JSON.parse(deleted.stdout)).toMatchObject({
    kind: 'note',
    path: 'Plan.md',
    synced: true,
    restoredElsewhere: [],
  });
  expect(JSON.parse(emptied.stdout)).toMatchObject({
    entries: [{ kind: 'folder', path: 'Work' }],
    synced: true,
    restoredElsewhere: [],
  });
  expect((JSON.parse(listed.stdout) as Listed).entries).toEqual([]);
  for (const cli of [one, two]) {
    expect(await filesIn(cli.vault)).toEqual(['Kept.md']);
    expect(await filesIn(cli.trash)).toEqual([]);
    expect(JSON.parse((await cli.run(['note', 'search', 'harbour'])).stdout)).toMatchObject({ total: 0 });
  }
  for (const result of [refused, deleted, emptied]) {
    expect(result.stdout + result.stderr).not.toMatch(/roadmap|harbour/u);
  }
});

test('given a note restored on one CLI after the other listed it, when the other deletes it permanently, then the restoring wins and it says so', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['note', 'create', 'Plan'])).exitCode).toBe(0);
  expect((await one.edit('Plan', 'the roadmap\n')).exitCode).toBe(0);
  expect((await one.run(['note', 'delete', 'Plan'])).exitCode).toBe(0);
  expect((await two.run(['trash', 'list'])).exitCode).toBe(0);
  expect((await one.run(['trash', 'restore', 'Plan.md'])).exitCode).toBe(0);

  // Act
  const deleted = await two.run(['trash', 'delete', 'Plan.md', '--yes']);

  // Assert
  expect(deleted.exitCode).toBe(0);
  expect(JSON.parse(deleted.stdout)).toMatchObject({ restoredElsewhere: ['Plan.md'] });
  expect(await readFile(join(two.vault, 'Plan.md'), 'utf8')).toBe('the roadmap\n');
  expect((await one.run(['sync'])).exitCode).toBe(0);
  expect(await readFile(join(one.vault, 'Plan.md'), 'utf8')).toBe('the roadmap\n');
});

test('given a note edited offline on one CLI, when the other deletes it permanently and the first syncs, then the edit is kept as a new note on both', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['note', 'create', 'Plan'])).exitCode).toBe(0);
  expect((await one.edit('Plan', 'the roadmap\n')).exitCode).toBe(0);
  expect((await two.run(['sync'])).exitCode).toBe(0);
  const offline = await one.editOffline('Plan', 'the roadmap, changed on the train\n');
  expect(offline.exitCode).toBe(0);
  expect(JSON.parse(offline.stdout)).toMatchObject({ changed: true, synced: false });
  expect((await two.run(['note', 'delete', 'Plan'])).exitCode).toBe(0);
  expect((await two.run(['trash', 'delete', 'Plan.md', '--yes'])).exitCode).toBe(0);
  expect(await filesIn(two.vault)).toEqual([]);

  // Act
  const synced = await one.run(['sync']);
  const pulled = await two.run(['sync']);

  // Assert
  for (const result of [synced, pulled]) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout + result.stderr).not.toMatch(/roadmap|train/u);
  }
  for (const cli of [one, two]) {
    expect(await filesIn(cli.vault)).toEqual(['Plan.md']);
    expect(await readFile(join(cli.vault, 'Plan.md'), 'utf8')).toBe('the roadmap, changed on the train\n');
    expect(await filesIn(cli.trash)).toEqual([]);
  }
  expect(JSON.parse(synced.stdout)).toMatchObject({ pending: 0 });
});

test('given a CLI holding an agent device keys, when it deletes from or empties the Trash, then it is refused and exits 8 (AF-03)', async () => {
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
    await agent.run(['trash', 'delete', 'Plan.md', '--yes']),
    await agent.run(['trash', 'empty', '--yes']),
  ];

  // Assert
  for (const result of results) {
    expect(result.exitCode).toBe(8);
    const error = result.stderr.trim().split('\n').at(-1) ?? '{}';
    expect(JSON.parse(error)).toMatchObject({ error: { code: 'agent-device-refused' } });
    expect(result.stdout).toBe('');
  }
});
