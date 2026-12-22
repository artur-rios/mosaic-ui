import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-37 through the built executable: one CLI of the account writes a note with checklist lines, and a second, after a
// sync, turns its line 2 into a task with `mosaic task from-line` while the first has added lines above it: the task is
// in the Inbox, titled with the line's text and linking to the note, and the line, found again by its text, links to the
// task (step 4); the first CLI has both after its sync. A ticked line is refused with exit 2 (step 1), and AF-01's long
// line gives its first 200 characters to the title and the rest to the description. No warning prints the line's text.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const LINE = 'Buy paint for the hall';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function cliOf(email: string) {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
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
    mosaic([...args, '--no-input'], home, { env, ...(input === undefined ? {} : { input }) });
  return { run, note: (path: string) => readFile(join(home, 'data', 'vault', path), 'utf8') };
}

interface Reported {
  task: { id: string; title: string; description: string | null; project: { key: string }; links: { path: string }[] };
  note: { path: string; line: number };
  rewritten: boolean;
  split: boolean;
  synced: boolean;
}

test('given two CLIs of a vault, when one turns a checklist line into a task while the other added lines above it, then the task is in the Inbox and the line links to it on both (main flow, step 4, AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const long = `${'Paint '.repeat(35)}the hall and the stairs`;
  expect((await one.run(['note', 'create', 'Plans', '--json'])).exitCode).toBe(0);
  const text = `# Plans\n- [ ] ${LINE}\n- [x] Sand the walls\n- [ ] ${long}\n`;
  expect((await one.run(['note', 'edit', 'Plans', '--stdin', '--json'], text)).exitCode).toBe(0);
  expect((await two.run(['sync'])).exitCode).toBe(0);
  expect(
    (await one.run(['note', 'edit', 'Plans', '--stdin', '--json'], `From the first CLI\n\n${text}`)).exitCode,
  ).toBe(0);

  // Act: line 2 as the second CLI holds the note, before its sync brings the first CLI's lines.
  const made = await two.run(['task', 'from-line', 'Plans', '2', '--json']);

  // Assert
  expect(made.exitCode).toBe(0);
  expect(made.stderr).not.toContain(LINE);
  const report = JSON.parse(made.stdout) as Reported;
  expect(report).toMatchObject({
    task: { title: LINE, description: null, project: { key: 'inbox' }, links: [{ path: 'Plans.md' }] },
    note: { path: 'Plans.md', line: 2 },
    rewritten: true,
    split: false,
    synced: true,
  });
  const linked = `From the first CLI\n\n# Plans\n- [${LINE}](mosaic://task/${report.task.id})\n- [x] Sand the walls\n- [ ] ${long}\n`;
  expect(await two.note('Plans.md')).toBe(linked);
  expect((await one.run(['sync'])).exitCode).toBe(0);
  expect(await one.note('Plans.md')).toBe(linked);
  const listed = await one.run(['task', 'list', '--project', 'inbox', '--json']);
  expect((JSON.parse(listed.stdout) as { tasks: { title: string }[] }).tasks.map((task) => task.title)).toEqual([LINE]);

  // Act: a ticked line, then the long one (AF-01).
  const ticked = await one.run(['task', 'from-line', 'Plans', '5', '--json']);
  const split = await one.run(['task', 'from-line', 'Plans', '6']);

  // Assert
  expect(ticked.exitCode).toBe(2);
  expect(JSON.parse(ticked.stderr.trim().split('\n').at(-1) ?? '')).toEqual({
    error: {
      code: 'checklist-line-not-found',
      message: 'Line 5 of Plans.md is not an unticked checklist line with text, such as “- [ ] Buy paint”.',
    },
  });
  expect(split.exitCode).toBe(0);
  expect(split.stdout).toBe(
    [
      'Created the task in Inbox (key inbox), column To do, and uploaded it.',
      'The line is longer than 200 characters: its first 200 are the title, and the rest the description.',
      'Line 6 of Plans.md now links to it.',
      '',
    ].join('\n'),
  );
  expect(split.stderr).not.toContain('Paint');
  const tasks = JSON.parse((await two.run(['task', 'list', '--project', 'inbox', '--json'])).stdout) as {
    tasks: { title: string; description: string | null }[];
  };
  expect(tasks.tasks.map((task) => [task.title.length, task.description])).toEqual([
    [LINE.length, null],
    [200, long.slice(200).trim()],
  ]);
});
