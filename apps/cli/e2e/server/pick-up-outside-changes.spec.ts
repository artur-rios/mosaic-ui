import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-17 through the built executable: another app adds, changes, moves and deletes files in one CLI's vault folder. Its
// next `mosaic sync` takes them in and uploads them as its own changes, so a second CLI of the account gets the new and
// the changed notes, the moved one at its new path with the link to it following, and the deleted one in its Trash;
// dot-prefixed files stay out. `mosaic index rebuild` then reads every file again and makes nothing twice, and `mosaic
// sync status` lists no file it could not read.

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

test('given files another app added, changed, moved and deleted in a CLI’s vault folder, when it syncs, then another CLI of the account gets each change', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  const run = (cli: typeof first, args: string[]) =>
    mosaic([...args, '--json', '--no-input'], cli.home, { env: cli.env });
  // Synced once first: a CLI that never did leaves new files for the comparison after its first sync (AF-01).
  expect((await run(first, ['sync'])).exitCode).toBe(0);
  await mkdir(first.vault, { recursive: true });
  await writeFile(join(first.vault, 'Plan.md'), '# Plan\n\nThe harbour route.\n');
  await writeFile(join(first.vault, 'Index.md'), 'See [[Plan]].\n');
  await writeFile(join(first.vault, 'Old.md'), '# Old\n');
  expect((await run(first, ['sync'])).exitCode).toBe(0);
  expect((await run(second, ['sync'])).exitCode).toBe(0);

  // Act: another app's changes, then the first CLI's sync, then the second's.
  await writeFile(join(first.vault, 'Index.md'), 'See [[Plan]]. Changed by another app.\n');
  await mkdir(join(first.vault, 'Projects'));
  await rename(join(first.vault, 'Plan.md'), join(first.vault, 'Projects', 'Roadmap.md'));
  await rm(join(first.vault, 'Old.md'));
  await writeFile(join(first.vault, 'New.md'), '# New\n');
  await mkdir(join(first.vault, '.obsidian'));
  await writeFile(join(first.vault, '.obsidian', 'app.json'), '{}');
  const synced = await run(first, ['sync']);
  const received = await run(second, ['sync']);
  const trash = await run(second, ['trash', 'list']);
  const rebuilt = await run(first, ['index', 'rebuild']);
  const status = await run(first, ['sync', 'status']);

  // Assert
  expect(synced.exitCode).toBe(0);
  expect(JSON.parse(synced.stdout)).toMatchObject({ status: 'synced', pending: 0 });
  expect(received.exitCode).toBe(0);
  expect(await readFile(join(second.vault, 'New.md'), 'utf8')).toBe('# New\n');
  expect(await readFile(join(second.vault, 'Projects', 'Roadmap.md'), 'utf8')).toBe('# Plan\n\nThe harbour route.\n');
  expect(await readFile(join(second.vault, 'Index.md'), 'utf8')).toBe('See [[Roadmap]]. Changed by another app.\n');
  await expect(readFile(join(second.vault, 'Old.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(join(second.vault, '.obsidian', 'app.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((JSON.parse(trash.stdout) as { entries: { path: string }[] }).entries.map((entry) => entry.path)).toEqual([
    'Old.md',
  ]);
  expect(rebuilt.exitCode).toBe(0);
  expect(JSON.parse(rebuilt.stdout)).toEqual({
    files: 3,
    added: [],
    changed: [],
    moved: [],
    trashed: [],
    forgotten: [],
    waiting: [],
    unreadable: [],
  });
  expect(JSON.parse(status.stdout)).toMatchObject({ pending: 0, unreadable: [] });
  expect([synced, received, trash, rebuilt, status].map((result) => result.stderr).join('')).not.toMatch(
    /harbour|another app/iu,
  );
});
