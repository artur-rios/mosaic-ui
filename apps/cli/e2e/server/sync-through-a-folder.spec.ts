import { readdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { assertBuilt, mosaic, mosaicInTerminal, temporaryFolders } from '../mosaic';

// UC-56 through the built executable: two CLIs on one computer, each with its own data folder and key file, sync one
// vault through a folder they share, with no server and no account. The first makes the vault in the empty folder, the
// second joins it with the passphrase or by pairing through the folder; notes and deletions go both ways at each
// command; a folder gone fails the sync with the reason and deletes nothing (AF-03); and a folder overlapping the vault
// folder is refused.

const PASSPHRASE = 'correct horse battery staple';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

interface Cli {
  home: string;
  vault: string;
  run: (args: string[], input?: string) => ReturnType<typeof mosaic>;
}

/** A CLI never set up, with its own data folder and key file under its own home. */
async function freshCli(): Promise<Cli> {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' };
  return {
    home,
    vault: join(home, 'data', 'vault'),
    run: (args, input) =>
      mosaic([...args, '--json', '--no-input'], home, { env, ...(input === undefined ? {} : { input }) }),
  };
}

/** The error a command printed: the last line of stderr, after the key file's warning. */
function errorOf(stderr: string): { code?: string; message?: string } {
  const line = stderr.trim().split('\n').pop() ?? '{}';
  return (JSON.parse(line) as { error?: { code?: string; message?: string } }).error ?? {};
}

/** The folder shared, and a first CLI that made the vault in it. */
async function sharedFolderWithVault() {
  const remote = await folders.make();
  const first = await freshCli();
  const init = await first.run(
    ['init', '--keep', 'folder', '--folder', remote, '--passphrase-stdin', '--yes'],
    PASSPHRASE,
  );
  expect(init.exitCode, init.stderr).toBe(0);
  return { remote, first, init: JSON.parse(init.stdout) as { keeping: unknown; next: string[]; recoveryKey?: string } };
}

test('given an empty folder, when one CLI makes the vault there and another joins it with the passphrase, then notes and deletions go both ways at each command (main flow)', async () => {
  // Arrange
  const { remote, first, init } = await sharedFolderWithVault();
  const second = await freshCli();

  // Act
  const joined = await second.run(['init', '--keep', 'folder', '--folder', remote]);
  const unlocked = await second.run(['vault', 'unlock', '--passphrase-stdin'], `${PASSPHRASE}\n`);
  const created = await first.run(['note', 'create', 'Groceries']);
  const pulled = await second.run(['sync']);
  const fromSecond = await second.run(['note', 'create', 'Errands']);
  const pulledBack = await first.run(['sync']);
  const deleted = await second.run(['note', 'delete', 'Groceries']);
  const afterDelete = await first.run(['sync']);
  const devices = await first.run(['device', 'list']);

  // Assert
  expect(init.keeping).toEqual({ kind: 'folder', path: remote });
  expect(init.recoveryKey).toMatch(/\S{20,}/u);
  expect(JSON.parse(joined.stdout)).toEqual({
    keeping: { kind: 'folder', path: remote },
    joined: false,
    next: ['mosaic vault unlock', 'mosaic pair'],
  });
  expect(unlocked.exitCode, unlocked.stderr).toBe(0);
  expect(created.exitCode, created.stderr).toBe(0);
  expect(pulled.exitCode, pulled.stderr).toBe(0);
  expect(fromSecond.exitCode, fromSecond.stderr).toBe(0);
  expect(pulledBack.exitCode, pulledBack.stderr).toBe(0);
  expect(await readFile(join(first.vault, 'Errands.md'), 'utf8')).toBe('');
  expect(deleted.exitCode, deleted.stderr).toBe(0);
  expect(afterDelete.exitCode, afterDelete.stderr).toBe(0);
  await expect(stat(join(first.vault, 'Groceries.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  const listed = JSON.parse(devices.stdout) as { devices: { client: string; kind: string }[] };
  expect(listed.devices.map((device) => [device.client, device.kind])).toEqual([
    ['Cli', 'Full'],
    ['Cli', 'Full'],
  ]);
  // Only what FR-RM-04 lists is in the folder: nothing named after a note.
  const top = (await readdir(remote)).sort();
  expect(top.every((name) => ['items', 'keys', 'vault', 'pairing'].includes(name))).toBe(true);
  for (const name of await readdir(join(remote, 'items'))) {
    expect(name).toMatch(/^[1-9][0-9]*-[0-9a-f]{32}$/u);
  }
});

test('given a CLI adding a device at a terminal, when another CLI pairs through the folder with its code, then the new one joins with no account and syncs', async () => {
  // Arrange
  const { remote, first } = await sharedFolderWithVault();
  const second = await freshCli();
  expect((await second.run(['init', '--keep', 'folder', '--folder', remote])).exitCode).toBe(0);
  const adding = mosaicInTerminal(['device', 'add', '--json'], first.home, {
    env: { MOSAIC_CLI_DATA_DIR: join(first.home, 'data'), MOSAIC_CLI_KEY_FILE: '1' },
  });
  const code = (await adding.waitFor(/type ([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\./u))[1] ?? '';

  // Act
  const pairing = second.run(['pair', '--code', code]);
  await adding.waitFor(/Approve this device\? \[y\/N\]/u);
  adding.type('y\n');
  const [added, paired] = await Promise.all([adding.done, pairing]);
  const created = await first.run(['note', 'create', 'Paired']);
  const synced = await second.run(['sync']);

  // Assert
  expect(added.exitCode, added.output).toBe(0);
  expect(paired.exitCode, paired.stderr).toBe(0);
  expect(JSON.parse(paired.stdout)).toMatchObject({ paired: true, accountId: null, deviceKind: 'Full' });
  expect(created.exitCode).toBe(0);
  expect(synced.exitCode, synced.stderr).toBe(0);
  expect(await readFile(join(second.vault, 'Paired.md'), 'utf8')).toBe('');
});

test('given the folder gone, when the CLI syncs, then it exits 6 saying why, the note waits, and nothing is deleted; once back, it goes (AF-03)', async () => {
  // Arrange
  const { remote, first } = await sharedFolderWithVault();
  expect((await first.run(['note', 'create', 'Kept'])).exitCode).toBe(0);
  const away = `${remote}-unmounted`;
  await rename(remote, away);

  // Act
  const created = await first.run(['note', 'create', 'Offline']);
  const failed = await first.run(['sync']);
  await rename(away, remote);
  const back = await first.run(['sync']);
  const status = await first.run(['sync', 'status']);

  // Assert
  expect(created.exitCode, created.stderr).toBe(0);
  expect(failed.exitCode).toBe(6);
  expect(errorOf(failed.stderr)).toMatchObject({
    code: 'remote-unavailable',
    message: expect.stringContaining('The remote folder is gone'),
  });
  expect(await readFile(join(first.vault, 'Kept.md'), 'utf8')).toBe('');
  expect(back.exitCode, back.stderr).toBe(0);
  expect(JSON.parse(status.stdout)).toMatchObject({ pending: 0 });
});

test('given the vault folder itself, when init keeps it as the folder to sync through, then it exits 2 and keeps nothing', async () => {
  // Arrange
  const cli = await freshCli();

  // Act
  const result = await cli.run(['init', '--keep', 'folder', '--folder', join(cli.home, 'data')]);

  // Assert
  expect(result.exitCode).toBe(2);
  expect(errorOf(result.stderr)).toMatchObject({ code: 'remote-folder-overlaps-vault' });
  await expect(stat(join(cli.home, 'data', 'keeping.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});
