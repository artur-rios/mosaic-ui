import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-16 through the built executable: two CLIs of an account change the same line of a note, the second without having
// synced the first's change. Its sync merges: it keeps its own line in the note and writes the first's version beside it
// as a conflict copy named after that device and the date, with no conflict markers (FR-SY-05), and uploads both; the
// first takes both as they are, so the two vault folders end alike. `mosaic note conflicts` lists the note and its copy
// on both; `mosaic note delete` sends the copy to the Trash (step 4), and once it syncs neither lists the note again.
// Changes to different lines merge with no copy (AF-03). The notes' text is never in what the commands print.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function unlockedCli(email: string) {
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
  const run = (args: string[], input?: string) =>
    mosaic(args, home, { env, ...(input === undefined ? {} : { input }) });
  return { home, run, vault: join(home, 'data', 'vault') };
}

type Cli = Awaited<ReturnType<typeof unlockedCli>>;

/** Writes `text` into the note `name` from standard input; exits 0 having uploaded it. */
async function write(cli: Cli, name: string, text: string) {
  const edited = await cli.run(['note', 'edit', name, '--stdin', '--json', '--no-input'], text);
  expect(edited.exitCode).toBe(0);
  return edited;
}

/** Every file of the CLI's vault folder, by name, with its text. */
async function files(cli: Cli): Promise<Record<string, string>> {
  const names = (await readdir(cli.vault)).sort();
  return Object.fromEntries(
    await Promise.all(
      names.map(async (name): Promise<[string, string]> => [name, await readFile(join(cli.vault, name), 'utf8')]),
    ),
  );
}

interface ConflictsReport {
  files: { path: string; kind: string; copies: { path: string; device: string; date: string }[] }[];
  outOfDate: boolean;
}

async function conflicts(cli: Cli): Promise<ConflictsReport> {
  const listed = await cli.run(['note', 'conflicts', '--json']);
  expect(listed.exitCode).toBe(0);
  return JSON.parse(listed.stdout) as ConflictsReport;
}

/** Two CLIs of one account, each holding the note `Plan` as `text`. */
async function twoClis(text: string) {
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  expect((await first.run(['note', 'create', 'Plan', '--json'])).exitCode).toBe(0);
  await write(first, 'Plan', text);
  expect((await second.run(['sync', '--json'])).exitCode).toBe(0);
  return { first, second };
}

test('given the same line changed on two CLIs, when they sync, then one conflict copy is on both, listed by note conflicts, and deleting it clears it on both (main flow, step 4)', async () => {
  // Arrange
  const { first, second } = await twoClis('milk\nbread\n');
  await write(first, 'Plan', 'milk\nrye bread\n');

  // Act: the second wrote on the note it last synced, so its sync merges with the first's change.
  const edited = await write(second, 'Plan', 'milk\nwhite bread\n');
  const synced = await first.run(['sync', '--json']);
  const onSecond = await conflicts(second);
  const onFirst = await conflicts(first);

  // Assert
  expect(synced.exitCode).toBe(0);
  const date = new Date().toISOString().slice(0, 10);
  const copy = `Plan (conflict copy from Mosaic CLI on Linux, ${date}).md`;
  const expected = {
    files: [{ path: 'Plan.md', kind: 'note', copies: [{ path: copy, device: 'Mosaic CLI on Linux', date }] }],
    outOfDate: false,
  };
  expect(onSecond).toEqual(expected);
  expect(onFirst).toEqual(expected);
  for (const cli of [first, second]) {
    expect(await files(cli)).toEqual({ 'Plan.md': 'milk\nwhite bread\n', [copy]: 'milk\nrye bread\n' });
  }
  const printed = edited.stdout + edited.stderr + JSON.stringify(onSecond);
  expect(printed.includes('bread')).toBe(false);

  // Act: step 4, the copy deleted to the Trash on the second, then synced on the first.
  const deleted = await second.run(['note', 'delete', copy, '--json']);
  const afterSecond = await conflicts(second);
  const afterFirst = await conflicts(first);

  // Assert
  expect(deleted.exitCode).toBe(0);
  expect(afterSecond).toEqual({ files: [], outOfDate: false });
  expect(afterFirst).toEqual({ files: [], outOfDate: false });
  expect(await files(first)).toEqual({ 'Plan.md': 'milk\nwhite bread\n' });
});

test('given different lines changed on two CLIs, when they sync, then both changes are in the note and no copy is listed (AF-03)', async () => {
  // Arrange
  const { first, second } = await twoClis('a\nb\nc\n');
  await write(first, 'Plan', 'A\nb\nc\n');

  // Act
  await write(second, 'Plan', 'a\nb\nC\n');
  await first.run(['sync', '--json']);

  // Assert
  for (const cli of [first, second]) {
    expect(await files(cli)).toEqual({ 'Plan.md': 'A\nb\nC\n' });
    expect(await conflicts(cli)).toEqual({ files: [], outOfDate: false });
  }
});
