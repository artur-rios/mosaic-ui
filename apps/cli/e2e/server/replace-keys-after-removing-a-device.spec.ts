import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-59 through the built executable, on a vault synced through a folder (UC-56): three CLIs on one computer, each with
// its own data folder and key file, share the vault. The first removes the third with the vault passphrase on standard
// input: the vault key and every content key are replaced, the items re-encrypted, and the new recovery key is in the
// result. The second takes the new keys at its next sync and goes on; the third, removed, reads nothing written after,
// and the folder holds no key sealed to it. A passphrase that does not open the vault removes nothing.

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

/** A CLI that joined the vault in `remote` with the passphrase. */
async function joined(remote: string): Promise<Cli> {
  const cli = await freshCli();
  expect((await cli.run(['init', '--keep', 'folder', '--folder', remote])).exitCode).toBe(0);
  const unlocked = await cli.run(['vault', 'unlock', '--passphrase-stdin'], `${PASSPHRASE}\n`);
  expect(unlocked.exitCode, unlocked.stderr).toBe(0);
  return cli;
}

/** This CLI's id, as the device list marks it. */
async function idOf(cli: Cli): Promise<string> {
  const listed = await cli.run(['device', 'list']);
  expect(listed.exitCode, listed.stderr).toBe(0);
  const { devices } = JSON.parse(listed.stdout) as { devices: { id: string; current: boolean }[] };
  const current = devices.find((device) => device.current);
  if (current === undefined) {
    throw new Error('The device list marks no device as this one.');
  }
  return current.id;
}

/** The folder shared, three CLIs of its vault, and a note the first wrote that all three hold. */
async function threeClis() {
  const remote = await folders.make();
  const first = await freshCli();
  const init = await first.run(
    ['init', '--keep', 'folder', '--folder', remote, '--passphrase-stdin', '--yes'],
    PASSPHRASE,
  );
  expect(init.exitCode, init.stderr).toBe(0);
  const second = await joined(remote);
  const third = await joined(remote);
  expect((await first.run(['note', 'create', 'Before'])).exitCode).toBe(0);
  for (const cli of [second, third]) {
    expect((await cli.run(['sync'])).exitCode).toBe(0);
  }
  return { remote, first, second, third, thirdId: await idOf(third) };
}

test('given three CLIs on a folder, when one removes another with the passphrase, then every key is replaced, the other goes on and the removed one reads nothing new (main flow)', async () => {
  // Arrange
  const { remote, first, second, third, thirdId } = await threeClis();

  // Act
  const removed = await first.run(['device', 'remove', thirdId, '--yes', '--passphrase-stdin'], PASSPHRASE);
  const created = await first.run(['note', 'create', 'After']);
  const synced = await second.run(['sync']);
  const fromSecond = await second.run(['note', 'create', 'Second']);
  const pulled = await first.run(['sync']);
  const removedSync = await third.run(['sync']);
  const joinedAfter = await joined(remote);
  const again = await first.run(['keys', 'replace']);

  // Assert
  expect(removed.exitCode, removed.stderr).toBe(0);
  const report = JSON.parse(removed.stdout) as {
    removed: boolean;
    keyReplacement: string;
    keysDue: { vaultKey: boolean };
    reEncrypted: number;
    recoveryKey?: string;
  };
  expect(report).toMatchObject({ removed: true, keyReplacement: 'replaced', keysDue: { vaultKey: true } });
  expect(report.reEncrypted).toBeGreaterThan(0);
  expect(report.recoveryKey).toMatch(/\S{20,}/u);
  expect(created.exitCode, created.stderr).toBe(0);
  expect(synced.exitCode, synced.stderr).toBe(0);
  expect(await readFile(join(second.vault, 'After.md'), 'utf8')).toBe('');
  expect(await readFile(join(second.vault, 'Before.md'), 'utf8')).toBe('');
  expect(fromSecond.exitCode, fromSecond.stderr).toBe(0);
  expect(pulled.exitCode, pulled.stderr).toBe(0);
  expect(await readFile(join(first.vault, 'Second.md'), 'utf8')).toBe('');
  // The removed CLI is off the list: what was written after opens with no key it holds, and nothing in the folder is
  // sealed to it.
  expect(removedSync.stdout + removedSync.stderr).not.toContain('After');
  await expect(readFile(join(third.vault, 'After.md'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(join(remote, 'sealed'))).not.toContain(thirdId);
  // The passphrase opens the vault's new envelope on a device joining now; nothing is due any more.
  expect(await readFile(join(joinedAfter.vault, 'After.md'), 'utf8')).toBe('');
  expect(again.exitCode, again.stderr).toBe(0);
  expect(JSON.parse(again.stdout)).toEqual({ keyReplacement: 'none', vaultKey: false, reEncrypted: 0 });
});

test('given a passphrase that does not open the vault, when a device is removed with it, then nothing is removed or replaced', async () => {
  // Arrange
  const { first, thirdId } = await threeClis();

  // Act
  const removed = await first.run(['device', 'remove', thirdId, '--yes', '--passphrase-stdin'], 'not the passphrase');
  const listed = await first.run(['device', 'list']);

  // Assert
  expect(removed.exitCode).toBe(8);
  expect(errorOf(removed.stderr)).toMatchObject({
    code: 'vault-secret-wrong',
    message: 'This is not the vault passphrase. Nothing was replaced.',
  });
  const { devices } = JSON.parse(listed.stdout) as { devices: { id: string }[] };
  expect(devices.map((device) => device.id)).toContain(thirdId);
});

test('given the vault key due and no passphrase, when the device is removed, then the keys stay due and `mosaic keys replace` replaces them', async () => {
  // Arrange
  const { first, second, thirdId } = await threeClis();
  const removed = await first.run(['device', 'remove', thirdId, '--yes']);
  const warned = await second.run(['sync']);

  // Act
  const replaced = await second.run(['keys', 'replace', '--yes', '--passphrase-stdin'], PASSPHRASE);
  const synced = await first.run(['sync']);

  // Assert
  expect(removed.exitCode, removed.stderr).toBe(0);
  expect(JSON.parse(removed.stdout)).toMatchObject({ keyReplacement: 'passphrase-needed' });
  expect(warned.stderr).toContain('run `mosaic keys replace`');
  expect(replaced.exitCode, replaced.stderr).toBe(0);
  expect(JSON.parse(replaced.stdout)).toMatchObject({ keyReplacement: 'replaced', vaultKey: true });
  expect(synced.exitCode, synced.stderr).toBe(0);
});
