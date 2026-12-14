import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-21 through the built executable: one CLI of the account writes a note linking to another, at a heading, and to a
// note not made yet; a second CLI writes a note linking to the first. `mosaic note links` lists where each link leads,
// or that nothing is there, and `mosaic note backlinks` lists the notes linking to a note with each link's line: the
// second CLI's note among them once the command's own sync brought it. A note changed in the vault folder by another
// app is read again the next time. What the commands print to stderr holds no note's text.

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

async function edit(cli: { home: string; env: Record<string, string> }, note: string, text: string) {
  const file = join(cli.home, 'draft.md');
  await writeFile(file, text);
  const result = await mosaic(['note', 'edit', note, '--from', file, '--json', '--no-input'], cli.home, {
    env: cli.env,
  });
  expect(result.exitCode).toBe(0);
}

test("given two CLIs of a vault, when one lists a note's links and backlinks, then they lead where Obsidian would and include the other's note after the sync", async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  const run = (cli: typeof first, args: string[]) =>
    mosaic([...args, '--json', '--no-input'], cli.home, { env: cli.env });
  expect((await run(first, ['note', 'create', 'Idea', '--folder', 'Projects'])).exitCode).toBe(0);
  expect((await run(first, ['note', 'create', 'Index'])).exitCode).toBe(0);
  await edit(first, 'Projects/Idea', '# Idea\n\n## Plan\n');
  await edit(first, 'Index', 'See [[Idea#Plan|the plan]]\nand [[Later]]\n');
  expect((await run(second, ['sync'])).exitCode).toBe(0);
  expect((await run(second, ['note', 'create', 'From second'])).exitCode).toBe(0);
  await edit(second, 'From second', 'secret words [[Projects/Idea]]\n');

  // Act
  const links = await run(first, ['note', 'links', 'index']);
  const backlinks = await run(first, ['note', 'backlinks', 'Projects/Idea']);
  await writeFile(join(first.vault, 'Index.md'), 'no link now\n');
  const again = await run(first, ['note', 'backlinks', 'Projects/Idea']);
  const missing = await run(first, ['note', 'links', 'Gone']);

  // Assert
  expect(links.exitCode).toBe(0);
  expect(JSON.parse(links.stdout)).toEqual({
    path: 'Index.md',
    links: [
      {
        syntax: 'wikilink',
        embed: false,
        path: 'Idea',
        subpath: '#Plan',
        display: 'the plan',
        target: 'Projects/Idea.md',
        line: 1,
      },
      { syntax: 'wikilink', embed: false, path: 'Later', subpath: null, display: null, target: null, line: 2 },
    ],
    outOfDate: false,
  });
  expect(backlinks.exitCode).toBe(0);
  expect(JSON.parse(backlinks.stdout)).toMatchObject({
    path: 'Projects/Idea.md',
    backlinks: [
      { source: 'From second.md', links: [{ context: { line: 1, text: 'secret words [[Projects/Idea]]' } }] },
      { source: 'Index.md', links: [{ subpath: '#Plan', display: 'the plan', context: { line: 1 } }] },
    ],
  });
  expect((JSON.parse(again.stdout) as { backlinks: { source: string }[] }).backlinks.map((b) => b.source)).toEqual([
    'From second.md',
  ]);
  expect(missing.exitCode).toBe(2);
  expect(errorOf(missing.stderr)).toMatchObject({ error: { code: 'note-not-found' } });
  expect([links, backlinks, again].map((result) => result.stderr).join('')).not.toMatch(/secret|plan/iu);
});
