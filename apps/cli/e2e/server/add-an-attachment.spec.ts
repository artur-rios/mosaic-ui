import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-23 through the built executable: one CLI of the account adds a file to a note with `mosaic note attach`, which
// copies it into the attachments folder, embeds it at the note's end and syncs once; a second CLI of the account syncs
// and has the same bytes. A file larger than the account's item limit (2 MiB in these journeys), which the command
// reads with the account's details first, is refused before anything is copied: it exits 8 naming the limit (AF-01).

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
  return { home, env, vault: join(home, 'data', 'vault') };
}

function errorOf(stderr: string): unknown {
  return JSON.parse(stderr.trim().split('\n').at(-1) ?? '');
}

test('given two CLIs of a vault, when one attaches a file to a note, then the other has the same bytes and the embed after a sync (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  expect((await mosaic(['note', 'create', 'Trip', '--json'], first.home, { env: first.env })).exitCode).toBe(0);
  const bytes = randomBytes(300 * 1024);
  const file = join(first.home, 'scan.bin');
  await writeFile(file, bytes);

  // Act
  const attached = await mosaic(['note', 'attach', 'trip', file, '--json', '--no-input'], first.home, {
    env: first.env,
  });
  const synced = await mosaic(['sync', '--json', '--no-input'], second.home, { env: second.env });

  // Assert
  expect(attached.exitCode).toBe(0);
  expect(JSON.parse(attached.stdout)).toEqual({
    itemId: expect.any(String) as unknown,
    path: 'attachments/scan.bin',
    note: 'Trip.md',
    embed: '![[scan.bin]]',
    synced: true,
  });
  expect(synced.exitCode).toBe(0);
  expect((await readFile(join(second.vault, 'attachments', 'scan.bin'))).equals(bytes)).toBe(true);
  expect(await readFile(join(second.vault, 'Trip.md'), 'utf8')).toBe('![[scan.bin]]');
});

test('given a file larger than the item limit, when attached, then the command exits 8 naming the limit before anything is copied (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  expect((await mosaic(['note', 'create', 'Trip', '--json'], first.home, { env: first.env })).exitCode).toBe(0);
  const file = join(first.home, 'video.mp4');
  await writeFile(file, randomBytes(3 * 1024 * 1024));

  // Act
  const attached = await mosaic(['note', 'attach', 'Trip', file, '--json', '--no-input'], first.home, {
    env: first.env,
  });

  // Assert
  expect(attached.exitCode).toBe(8);
  expect(errorOf(attached.stderr)).toMatchObject({
    error: {
      code: 'attachment-too-large',
      message: '“video.mp4” is larger than the item limit (2.0 MB): it was not added.',
    },
  });
  // Nothing was written: no attachments folder, and the note as it was.
  expect(await readdir(first.vault)).toEqual(['Trip.md']);
  expect(await readFile(join(first.vault, 'Trip.md'), 'utf8')).toBe('');
});
