import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { assertBuilt, mosaic, temporaryFolders } from './mosaic';

// UC-17 through the executable, over a vault kept on this computer: what another app adds, changes, moves or deletes in
// the vault folder is taken in by the next command that reads or writes notes, `mosaic index rebuild` reads every file
// again, a file that cannot be read is named on stderr, and a vault folder gone as a whole deletes nothing.

const folders = temporaryFolders();

beforeAll(assertBuilt);
afterEach(folders.removeAll);

/** A CLI keeping its vault on this computer, its keys in a key file, and its vault folder. */
async function deviceCli() {
  const home = await folders.make();
  const env = {
    MOSAIC_CLI_DATA_DIR: join(home, 'data'),
    MOSAIC_CLI_KEY_FILE: '1',
    MOSAIC_CLI_SERVER_URL: 'http://127.0.0.1:9',
  };
  const run = (args: string[]) => mosaic(args, home, { env });
  expect((await run(['init', '--keep', 'device', '--json', '--no-input'])).exitCode).toBe(0);
  const vault = join(home, 'data', 'vault');
  await mkdir(vault, { recursive: true });
  return { home, run, vault };
}

/** The JSON lines a command wrote to stderr, the key file's warning left out. */
function warningsOf(stderr: string): { warning: { code: string; message: string } }[] {
  return stderr
    .trim()
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as { warning: { code: string; message: string } })
    .filter((line) => line.warning.code !== 'key-file');
}

describe('outside changes (UC-17)', () => {
  it('given notes another app added, changed, moved and deleted, when the notes are listed, then each is taken in: new, revised, at its new path, in the Trash', async () => {
    // Arrange
    const cli = await deviceCli();
    for (const name of ['Changed', 'Moved', 'Deleted']) {
      await writeFile(join(cli.vault, `${name}.md`), `# ${name}\n`);
    }
    expect(JSON.parse((await cli.run(['index', 'rebuild', '--json'])).stdout)).toMatchObject({ files: 3 });
    await writeFile(join(cli.vault, 'Changed.md'), '# Changed\nby another app, harbour\n');
    await mkdir(join(cli.vault, 'Projects'));
    await rename(join(cli.vault, 'Moved.md'), join(cli.vault, 'Projects', 'Roadmap.md'));
    await rm(join(cli.vault, 'Deleted.md'));
    await mkdir(join(cli.vault, 'Inbox'));
    await writeFile(join(cli.vault, 'Inbox', 'From Obsidian.md'), '# From Obsidian\n');
    await mkdir(join(cli.vault, '.obsidian'));
    await writeFile(join(cli.vault, '.obsidian', 'app.json'), '{}');

    // Act
    const search = await cli.run(['note', 'search', 'harbour', '--json']);
    const trash = await cli.run(['trash', 'list', '--json']);
    const tree = await cli.run(['note', 'search', 'From Obsidian', '--json']);
    const moved = await cli.run(['note', 'links', 'Projects/Roadmap', '--json']);

    // Assert
    expect(search.exitCode).toBe(0);
    expect((JSON.parse(search.stdout) as { results: { path: string }[] }).results.map((each) => each.path)).toEqual([
      'Changed.md',
    ]);
    expect((JSON.parse(trash.stdout) as { entries: { path: string }[] }).entries.map((each) => each.path)).toEqual([
      'Deleted.md',
    ]);
    expect((JSON.parse(tree.stdout) as { results: { path: string }[] }).results.map((each) => each.path)).toEqual([
      'Inbox/From Obsidian.md',
    ]);
    expect(moved).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(moved.stdout)).toMatchObject({ path: 'Projects/Roadmap.md' });
  });

  it('given a rebuild asked for, when run, then every file is read and none becomes an item twice', async () => {
    // Arrange
    const cli = await deviceCli();
    expect((await cli.run(['note', 'create', 'A', '--json'])).exitCode).toBe(0);
    await writeFile(join(cli.vault, 'B.md'), '# B\n');

    // Act
    const first = await cli.run(['index', 'rebuild', '--json']);
    const second = await cli.run(['index', 'rebuild', '--json']);

    // Assert
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(first.stdout)).toEqual({
      files: 2,
      added: ['B.md'],
      changed: [],
      moved: [],
      trashed: [],
      forgotten: [],
      waiting: [],
      unreadable: [],
    });
    expect(JSON.parse(second.stdout)).toMatchObject({ files: 2, added: [], changed: [] });
  });

  it.skipIf(process.getuid?.() === 0)(
    'given a file that cannot be read, when a note command runs, then it is named on stderr and the command goes on (AF-02)',
    async () => {
      // Arrange
      const cli = await deviceCli();
      const locked = join(cli.vault, 'Locked.md');
      await writeFile(locked, '# Locked\n');
      await chmod(locked, 0o000);

      // Act
      const created = await cli.run(['note', 'create', 'New', '--json']);
      const rebuilt = await cli.run(['index', 'rebuild', '--json']);
      await chmod(locked, 0o600);
      const after = await cli.run(['index', 'rebuild', '--json']);

      // Assert
      expect(created.exitCode).toBe(0);
      expect(warningsOf(created.stderr)).toEqual([
        {
          warning: {
            code: 'unreadable-files',
            message: '1 file of the vault folder could not be read: Locked.md (permission denied).',
          },
        },
      ]);
      expect(JSON.parse(rebuilt.stdout)).toMatchObject({ unreadable: [{ path: 'Locked.md', reason: 'permission' }] });
      expect(JSON.parse(after.stdout)).toMatchObject({ unreadable: [], added: ['Locked.md'] });
    },
  );

  it('given the vault folder removed as a whole, when note commands run, then they warn, nothing goes to the Trash and the folder is not made again (AF-03)', async () => {
    // Arrange
    const cli = await deviceCli();
    expect((await cli.run(['note', 'create', 'Plan', '--json'])).exitCode).toBe(0);
    await rm(cli.vault, { recursive: true });

    // Act
    const trash = await cli.run(['trash', 'list', '--json']);
    const created = await cli.run(['note', 'create', 'Other', '--json']);

    // Assert
    expect(trash.exitCode).toBe(0);
    expect(warningsOf(trash.stderr).map((line) => line.warning.code)).toEqual(['vault-folder-unavailable']);
    expect(JSON.parse(trash.stdout)).toEqual({ entries: [], outOfDate: false });
    expect(created.exitCode).toBe(4);
    expect(JSON.parse(created.stderr.trim().split('\n').pop() ?? '')).toMatchObject({
      error: { code: 'vault-folder-gone' },
    });
    await expect(readFile(join(cli.vault, 'Other.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
