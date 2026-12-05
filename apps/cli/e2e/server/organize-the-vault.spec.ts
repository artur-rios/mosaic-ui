import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-20 through the built executable: one CLI of the account makes an empty folder, moves a note another links to into
// it, and renames the folder, with `mosaic folder create|rename` and `mosaic note move|rename`. The linking note's path
// link follows each time (its name link still leads to the note, so it stays, as in Obsidian), only its link text
// changing (its CRLF breaks stay). A folder moved into itself exits 2 with folder-into-itself (AF-02). A second CLI of
// the account syncs and has the new structure, the empty folders (the one made and the one the move emptied) and the
// rewritten link. No note's text is in what the commands print.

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

/** Every file and folder under `root`, `/`-separated, sorted. */
async function entries(root: string): Promise<string[]> {
  const found = await readdir(root, { recursive: true });
  return found.map((path) => path.split('\\').join('/')).sort();
}

test('given two CLIs of a vault, when one makes a folder, moves a linked note into it and renames the folder, then links follow and the other has the new structure after a sync', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  const run = (args: string[]) => mosaic([...args, '--json', '--no-input'], first.home, { env: first.env });
  expect((await run(['note', 'create', 'Idea', '--folder', 'Inbox'])).exitCode).toBe(0);
  expect((await run(['note', 'create', 'Index'])).exitCode).toBe(0);
  await writeFile(join(first.home, 'index.md'), 'See [[Idea|the idea]] and [it](Inbox/Idea.md)\r\n');
  expect(
    (
      await mosaic(
        ['note', 'edit', 'Index', '--from', join(first.home, 'index.md'), '--json', '--no-input'],
        first.home,
        {
          env: first.env,
        },
      )
    ).exitCode,
  ).toBe(0);

  // Act
  const created = await run(['folder', 'create', 'Projects']);
  const empty = await run(['folder', 'create', 'Later']);
  const moved = await run(['note', 'move', 'inbox/idea', 'Projects']);
  const renamed = await run(['folder', 'rename', 'projects', 'Work']);
  const intoItself = await run(['folder', 'move', 'Work', 'Work/Deeper']);
  const synced = await mosaic(['sync', '--json', '--no-input'], second.home, { env: second.env });

  // Assert
  expect(JSON.parse(created.stdout)).toMatchObject({ path: 'Projects', synced: true });
  expect(empty.exitCode).toBe(0);
  expect(JSON.parse(moved.stdout)).toMatchObject({
    kind: 'note',
    from: 'Inbox/Idea.md',
    to: 'Projects/Idea.md',
    updated: ['Index.md'],
    links: 1,
    synced: true,
  });
  expect(JSON.parse(renamed.stdout)).toMatchObject({
    kind: 'folder',
    from: 'Projects',
    to: 'Work',
    moved: [{ from: 'Projects/Idea.md', to: 'Work/Idea.md' }],
    updated: ['Index.md'],
    links: 1,
    synced: true,
  });
  expect(intoItself.exitCode).toBe(2);
  expect(errorOf(intoItself.stderr)).toMatchObject({ error: { code: 'folder-into-itself' } });
  const linked = 'See [[Idea|the idea]] and [it](Work/Idea.md)\r\n';
  expect(await readFile(join(first.vault, 'Index.md'), 'utf8')).toBe(linked);
  expect(synced.exitCode).toBe(0);
  expect(await entries(second.vault)).toEqual(['Inbox', 'Index.md', 'Later', 'Work', 'Work/Idea.md']);
  expect((await stat(join(second.vault, 'Later'))).isDirectory()).toBe(true);
  expect(await readFile(join(second.vault, 'Index.md'), 'utf8')).toBe(linked);
  const printed = [created, empty, moved, renamed, intoItself, synced].map((result) => result.stdout + result.stderr);
  expect(printed.join('')).not.toMatch(/the idea|See /u);
});
