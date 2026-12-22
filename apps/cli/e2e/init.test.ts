import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { assertBuilt, mosaic, temporaryFolders } from './mosaic';

// UC-54 through the executable: `mosaic init` asks where the data is kept; a vault kept on this computer works with no
// server and no account, and a CLI that was never set up says to run `mosaic init`.

const folders = temporaryFolders();

beforeAll(assertBuilt);
afterEach(folders.removeAll);

/** A CLI never set up: its own home and data folder, its keys in a key file, and a server that never answers. */
async function freshCli() {
  const home = await folders.make();
  const dataDir = join(home, 'data');
  const env = { MOSAIC_CLI_DATA_DIR: dataDir, MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9' };
  return { home, dataDir, run: (args: string[]) => mosaic(args, home, { env }) };
}

/** The error a failing command ends with: its last line on stderr, after the key file's warning when there is one. */
function errorOf(stderr: string): unknown {
  return JSON.parse(stderr.trim().split('\n').pop() ?? '');
}

describe('mosaic init (UC-54)', () => {
  it('given a CLI never set up, when a command needs the vault, then it says to run mosaic init and exits 9', async () => {
    // Arrange
    const cli = await freshCli();

    // Act
    const result = await cli.run(['task', 'list', '--json']);

    // Assert
    expect(result.exitCode).toBe(9);
    expect(errorOf(result.stderr)).toEqual({
      error: {
        code: 'no-vault',
        message: 'There is no vault on this computer yet: run `mosaic init` to choose where to keep the data.',
      },
    });
  });

  it('given init --keep device, when the vault is used, then it has its Inbox, tasks and numbered issues, and never syncs', async () => {
    // Arrange
    const cli = await freshCli();

    // Act
    const init = await cli.run(['init', '--keep', 'device', '--json', '--no-input']);
    const task = await cli.run(['task', 'create', 'Water the plants', '--json']);
    const project = await cli.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json']);
    const first = await cli.run(['issue', 'create', 'app', '--title', 'Sign-in fails', '--json']);
    const second = await cli.run(['issue', 'create', 'app', '--title', 'Fix the login', '--json']);
    const listed = await cli.run(['project', 'list', '--json']);
    const synced = await cli.run(['sync', '--json']);

    // Assert
    expect(init).toMatchObject({ exitCode: 0, stdout: '{"keeping":{"kind":"device"},"joined":true,"next":[]}\n' });
    expect(JSON.parse(await readFile(join(cli.dataDir, 'keeping.json'), 'utf8'))).toEqual({ kind: 'device' });
    expect(task.exitCode).toBe(0);
    // Nothing is said of a sync: there is none (only the key file's warning, without a keychain in CI's container).
    expect(task.stderr).not.toContain('sync');
    expect(JSON.parse(task.stdout)).toMatchObject({
      task: { title: 'Water the plants', project: { key: 'inbox', name: 'Inbox' } },
      synced: false,
    });
    expect(project.exitCode).toBe(0);
    expect([first.exitCode, second.exitCode]).toEqual([0, 0]);
    expect([JSON.parse(first.stdout), JSON.parse(second.stdout)]).toMatchObject([
      { created: 'issue', workItem: { reference: 'app#1' }, draft: false },
      { created: 'issue', workItem: { reference: 'app#2' }, draft: false },
    ]);
    expect(
      (JSON.parse(listed.stdout) as { projects: { name: string }[] }).projects.map((each) => each.name).sort(),
    ).toEqual(['Inbox', 'Mosaic app']);
    expect(synced.exitCode).toBe(3);
    expect(errorOf(synced.stderr)).toEqual({
      error: {
        code: 'kept-on-device',
        message:
          'This CLI keeps its vault on this computer only: it does not sync. Move it to a server with `mosaic move --keep server`.',
      },
    });
  });

  it('given init --keep server at an address that does not answer, when run, then it exits 6 and keeps nothing (AF-03)', async () => {
    // Arrange
    const cli = await freshCli();

    // Act
    const result = await cli.run([
      'init',
      '--keep',
      'server',
      '--server',
      'http://127.0.0.1:9',
      '--json',
      '--no-input',
    ]);

    // Assert
    expect(result.exitCode).toBe(6);
    expect(errorOf(result.stderr)).toEqual({
      error: {
        code: 'remote-unavailable',
        message: 'The server at http://127.0.0.1:9 does not answer: check the address and your connection.',
      },
    });
    await expect(stat(join(cli.dataDir, 'keeping.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('given --no-input without --keep, when init runs, then it is a usage error naming --keep', async () => {
    // Arrange
    const cli = await freshCli();

    // Act
    const result = await cli.run(['init', '--json', '--no-input']);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('--keep');
  });
});
