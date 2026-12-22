import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-30 through the built executable: one CLI of the account adds, renames, moves and removes a project's board columns
// with `mosaic project column`, and a second CLI lists the same board after its sync. A board keeps 2 to 8 columns
// (AF-01, AF-02) and a name empty or used in the board is refused (AF-03), each saying why and exiting 2; a CLI holding
// an agent device's keys is refused and exits 8. No warning prints a project's or a column's name.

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

function columnsOf(stdout: string): string[] {
  return (JSON.parse(stdout) as { columns: { name: string }[] }).columns.map((column) => column.name);
}

/** The error code a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

test('given two CLIs of a vault, when one adds, renames, moves and removes columns, then the other lists the same board after its sync (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect(
    (await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'])).exitCode,
  ).toBe(0);

  // Act
  const results = [];
  for (const args of [
    ['project', 'column', 'add', 'app', 'Review'],
    ['project', 'column', 'rename', 'app', 'doing', 'In progress'],
    ['project', 'column', 'move', 'app', 'Review', '--to', '1'],
    ['project', 'column', 'remove', 'app', 'To do', '--move-to', 'Review'],
  ]) {
    results.push(await one.run([...args, '--json']));
  }
  const listed = await two.run(['project', 'column', 'list', 'app', '--json']);

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
  expect(results.map((result) => (JSON.parse(result.stdout) as { synced: boolean }).synced)).toEqual([
    true,
    true,
    true,
    true,
  ]);
  expect(JSON.parse(results[3]?.stdout ?? '{}')).toMatchObject({
    removed: { name: 'To do' },
    movedTo: { name: 'Review', position: 1 },
    movedWorkItems: 0,
  });
  expect(listed.exitCode).toBe(0);
  expect(columnsOf(listed.stdout)).toEqual(['Review', 'In progress', 'Closed']);
  // The only warning is that this machine has no keychain, and no warning names a project or a column.
  const warnings = [...results, listed].flatMap((result) =>
    result.stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { warning?: { code: string } }).warning?.code),
  );
  expect(new Set(warnings)).toEqual(new Set(['key-file']));
  expect([...results, listed].some((result) => /Mosaic|Review|progress/u.test(result.stderr))).toBe(false);
});

test('given a board, when columns are added past 8, removed below 2, named empty or as another, or moved off the board, then each is refused saying why and exits 2 (AF-01 to AF-03)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
    expect((await cli.run(['project', 'column', 'add', 'home', name, '--json'])).exitCode).toBe(0);
  }

  // Act
  const refused = [];
  for (const args of [
    ['project', 'column', 'add', 'home', 'Six'],
    ['project', 'column', 'rename', 'home', 'One', ' '],
    ['project', 'column', 'rename', 'home', 'One', 'DONE'],
    ['project', 'column', 'move', 'home', 'One', '--to', '9'],
  ]) {
    refused.push(await cli.run([...args, '--json']));
  }
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five', 'Doing']) {
    expect((await cli.run(['project', 'column', 'remove', 'home', name, '--json'])).exitCode).toBe(0);
  }
  refused.push(await cli.run(['project', 'column', 'remove', 'home', 'Done', '--json']));

  // Assert
  expect(refused.map((result) => result.exitCode)).toEqual([2, 2, 2, 2, 2]);
  expect(refused.map((result) => errorOf(result.stderr).code)).toEqual([
    'column-limit-reached',
    'column-name-required',
    'column-name-taken',
    'column-position-invalid',
    'column-minimum-reached',
  ]);
  expect(columnsOf((await cli.run(['project', 'column', 'list', 'home', '--json'])).stdout)).toEqual(['To do', 'Done']);
});

test('given a CLI holding an agent device keys, when it adds a column, then it is refused and exits 8', async () => {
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
  const result = await agent.run(['project', 'column', 'add', 'inbox', 'Review', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(errorOf(result.stderr)).toEqual({
    code: 'agent-device-refused',
    message: "An agent device cannot change a board's columns. Use a full device.",
  });
  expect(result.stdout).toBe('');
});
