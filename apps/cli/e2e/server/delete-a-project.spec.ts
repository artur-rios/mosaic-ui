import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-31 through the built executable: one CLI of the account deletes a project with `mosaic project delete --yes`, and
// a second CLI lists it no more, finds it in its Trash with its board, restores it, and deletes it permanently. The
// Inbox cannot be deleted (AF-01), a deletion without --yes and nobody to ask exits 2 naming it, and a CLI holding an
// agent device's keys is refused and exits 8 (AF-05). No warning prints a project's name.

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

function keysOf(stdout: string): string[] {
  return (JSON.parse(stdout) as { projects: { key: string }[] }).projects.map((project) => project.key);
}

/** The error code a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

test('given two CLIs of a vault, when one deletes a project, then the other finds it in its Trash, restores it, and deletes it permanently (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect(
    (await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'])).exitCode,
  ).toBe(0);

  // Act
  const deleted = await one.run(['project', 'delete', 'app', '--yes', '--json']);
  const listed = await two.run(['project', 'list', '--json']);
  const trash = await two.run(['trash', 'list', '--json']);
  const restored = await two.run(['trash', 'restore', 'mosaic app', '--json']);
  const back = await one.run(['project', 'list', '--json']);
  const again = await one.run(['project', 'delete', 'app', '--yes', '--json']);
  // The entry is found in the Trash as the device last synced it, as `mosaic trash list` shows it.
  const relisted = await two.run(['trash', 'list', '--json']);
  const gone = await two.run(['trash', 'delete', 'Mosaic app', '--yes', '--json']);
  const emptied = await one.run(['trash', 'list', '--json']);

  // Assert
  const results = [deleted, listed, trash, restored, back, again, relisted, gone, emptied];
  expect(results.map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
  expect(JSON.parse(deleted.stdout)).toMatchObject({
    project: { kind: 'issue', name: 'Mosaic app', key: 'app' },
    held: { workItems: 0, milestones: 0 },
    movedTo: null,
    synced: true,
  });
  expect(keysOf(listed.stdout)).not.toContain('app');
  expect(JSON.parse(trash.stdout)).toMatchObject({
    entries: [{ kind: 'project', path: 'Mosaic app', daysLeft: 30, project: { kind: 'issue', key: 'app' } }],
  });
  expect(JSON.parse(restored.stdout)).toMatchObject({
    kind: 'project',
    path: 'Mosaic app',
    project: { key: 'app', fromKey: 'app' },
    synced: true,
  });
  expect(keysOf(back.stdout)).toContain('app');
  expect(JSON.parse(relisted.stdout)).toMatchObject({ entries: [{ kind: 'project', path: 'Mosaic app' }] });
  expect(JSON.parse(gone.stdout)).toMatchObject({ kind: 'project', path: 'Mosaic app', synced: true });
  expect((JSON.parse(emptied.stdout) as { entries: unknown[] }).entries).toEqual([]);
  // The only warning is that this machine has no keychain, and no warning names the project.
  const warnings = results.flatMap((result) =>
    result.stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { warning?: { code: string } }).warning?.code),
  );
  expect(new Set(warnings)).toEqual(new Set(['key-file']));
  expect(results.some((result) => result.stderr.includes('Mosaic'))).toBe(false);
});

test('given the Inbox, or a project and no --yes, when deleted without a terminal, then each is refused saying why and exits 2 (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);

  // Act
  const inbox = await cli.run(['project', 'delete', 'inbox', '--yes', '--json']);
  const unconfirmed = await cli.run(['project', 'delete', 'home', '--json']);

  // Assert
  expect([inbox.exitCode, unconfirmed.exitCode]).toEqual([2, 2]);
  expect(errorOf(inbox.stderr)).toEqual({ code: 'inbox-not-deletable', message: 'The Inbox cannot be deleted.' });
  expect(errorOf(unconfirmed.stderr).message).toContain('--yes');
  expect(keysOf((await cli.run(['project', 'list', '--json'])).stdout)).toEqual(['inbox', 'home']);
});

test('given a CLI holding an agent device keys, when it deletes a project, then it is refused and exits 8 (AF-05)', async () => {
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
  const result = await agent.run(['project', 'delete', 'inbox', '--yes', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(errorOf(result.stderr)).toEqual({
    code: 'agent-device-refused',
    message: 'An agent device cannot delete projects. Use a full device.',
  });
  expect(result.stdout).toBe('');
});
