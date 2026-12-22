import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-22 through the built executable: one CLI of the account writes notes with tags, a second CLI writes another.
// `mosaic note search` lists the notes matching the words, in any case and without accents, best first, with their
// context and its matches; with --tag those with the tag, and the second CLI's note among the matches once the
// command's own sync brought it. `mosaic note tags` lists the tags. A note another app wrote in the vault folder is
// found the next time, and a search nothing matches answers no result and exits 0 (AF-01). What the commands print to
// stderr holds neither the notes' text nor the search.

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

async function edit(cli: { home: string; env: Record<string, string> }, note: string, text: string) {
  const file = join(cli.home, 'draft.md');
  await writeFile(file, text);
  const result = await mosaic(['note', 'edit', note, '--from', file, '--json', '--no-input'], cli.home, {
    env: cli.env,
  });
  expect(result.exitCode).toBe(0);
}

test('given two CLIs of a vault, when one searches the notes and lists the tags, then the matches come with their context, the other CLI’s note among them after the sync', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  const run = (cli: typeof first, args: string[]) =>
    mosaic([...args, '--json', '--no-input'], cli.home, { env: cli.env });
  expect((await run(first, ['note', 'create', 'Launch', '--folder', 'Projects'])).exitCode).toBe(0);
  expect((await run(first, ['note', 'create', 'Groceries'])).exitCode).toBe(0);
  await edit(first, 'Projects/Launch', '# Launch\n\nThe café opens on Monday. #Work/Plan\n');
  await edit(first, 'Groceries', 'Milk and bread. #home\n');
  expect((await run(second, ['sync'])).exitCode).toBe(0);
  expect((await run(second, ['note', 'create', 'Harbour'])).exitCode).toBe(0);
  await edit(second, 'Harbour', 'The café by the harbour. #work\n');

  // Act
  const search = await run(first, ['note', 'search', 'CAFE']);
  const tagged = await run(first, ['note', 'search', '--tag', 'WORK']);
  const tags = await run(first, ['note', 'tags']);
  const none = await run(first, ['note', 'search', 'zebra']);
  await writeFile(join(first.vault, 'Outside.md'), 'Written by another app at the harbour.\n');
  const outside = await run(first, ['note', 'search', 'harbour', 'another']);
  const text = await mosaic(['note', 'search', 'monday', '--no-input'], first.home, { env: first.env });

  // Assert
  expect(search.exitCode).toBe(0);
  const searched = JSON.parse(search.stdout) as { total: number; results: { path: string }[] };
  expect(searched.total).toBe(2);
  expect(searched.results.map((result) => result.path).sort()).toEqual(['Harbour.md', 'Projects/Launch.md']);
  expect(searched.results.find((result) => result.path === 'Projects/Launch.md')).toEqual({
    path: 'Projects/Launch.md',
    title: { text: 'Launch', matches: [] },
    context: { text: '# Launch The café opens on Monday. #Work/Plan', matches: [{ start: 13, end: 17 }] },
    line: 3,
  });
  expect(tagged.exitCode).toBe(0);
  expect(JSON.parse(tagged.stdout)).toMatchObject({
    tag: 'work',
    total: 2,
    results: [
      { path: 'Harbour.md', context: { text: 'The café by the harbour. #work' } },
      { path: 'Projects/Launch.md', line: 3 },
    ],
  });
  expect(JSON.parse(tags.stdout)).toEqual({
    tags: [
      { tag: 'home', notes: 1 },
      { tag: 'work', notes: 1 },
      { tag: 'work/plan', notes: 1 },
    ],
    outOfDate: false,
  });
  expect(none.exitCode).toBe(0);
  expect(JSON.parse(none.stdout)).toEqual({ tag: null, total: 0, results: [], outOfDate: false });
  expect((JSON.parse(outside.stdout) as { results: { path: string }[] }).results.map((r) => r.path)).toEqual([
    'Outside.md',
  ]);
  expect(text.exitCode).toBe(0);
  expect(text.stdout).toBe(
    '1 note matches:\nProjects/Launch.md\n  line 3: # Launch The café opens on **Monday**. #Work/Plan\n',
  );
  expect([search, tagged, tags, none, outside, text].map((result) => result.stderr).join('')).not.toMatch(
    /café|harbour|monday|zebra|milk/iu,
  );
});
