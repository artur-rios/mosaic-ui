import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-18 through the built executable: one CLI of the account creates notes with `mosaic note create`, in a folder and
// from a template once `mosaic note templates-folder` set one (AF-02), a name it cannot have refused with exit 2
// (AF-01); each note is a Markdown file of its vault folder and is uploaded at once. A second CLI of the account syncs
// and finds them as files of its own vault folder. Neither the note's name nor its text is in what the commands print
// beyond the path the person asked for.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const TEMPLATE = '# Meeting\n\n## Attendees\n';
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

test('given two CLIs of a vault, when one creates notes, then they are files of its vault folder and the other has them after a sync (main flow, AF-01, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const first = await unlockedCli(email);
  const second = await unlockedCli(email);
  await mkdir(join(first.vault, 'Templates'), { recursive: true });
  await writeFile(join(first.vault, 'Templates', 'Meeting.md'), TEMPLATE);

  // Act
  const blank = await mosaic(['note', 'create', 'Idea', '--folder', 'Projects', '--json'], first.home, {
    env: first.env,
  });
  const refused = await mosaic(['note', 'create', 'idea.md', '--folder', 'projects', '--json'], first.home, {
    env: first.env,
  });
  const noTemplates = await mosaic(['note', 'create', 'Standup', '--template', 'Meeting', '--json'], first.home, {
    env: first.env,
  });
  const set = await mosaic(['note', 'templates-folder', 'Templates', '--json'], first.home, { env: first.env });
  const fromTemplate = await mosaic(['note', 'create', 'Standup', '--template', 'Meeting', '--json'], first.home, {
    env: first.env,
  });
  const synced = await mosaic(['sync', '--json', '--no-input'], second.home, { env: second.env });

  // Assert
  expect(blank.exitCode).toBe(0);
  expect(JSON.parse(blank.stdout)).toMatchObject({ path: 'Projects/Idea.md', synced: true });
  expect(await readFile(join(first.vault, 'Projects', 'Idea.md'), 'utf8')).toBe('');
  expect(refused.exitCode).toBe(2);
  expect(JSON.parse(refused.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({
    error: { code: 'name-invalid' },
  });
  expect(noTemplates.exitCode).toBe(2);
  expect(JSON.parse(noTemplates.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({
    error: { code: 'templates-folder-not-set' },
  });
  expect(set.exitCode).toBe(0);
  expect(fromTemplate.exitCode).toBe(0);
  expect(JSON.parse(fromTemplate.stdout)).toMatchObject({ path: 'Standup.md', synced: true });
  expect(synced.exitCode).toBe(0);
  // The two notes, the template written into the vault folder from outside, which the commands took in as a note
  // (UC-17), and the Inbox the vault was created with: its project, three columns and board view (FR-PJ-03).
  expect(JSON.parse(synced.stdout)).toMatchObject({ status: 'synced', pulled: 3 + 5, rejected: 0, items: 3 + 5 });
  expect(await readFile(join(second.vault, 'Templates', 'Meeting.md'), 'utf8')).toBe(TEMPLATE);
  expect(await readFile(join(second.vault, 'Projects', 'Idea.md'), 'utf8')).toBe('');
  expect(await readFile(join(second.vault, 'Standup.md'), 'utf8')).toBe(TEMPLATE);
  const printed = [blank, refused, noTemplates, set, fromTemplate, synced]
    .map((result) => result.stdout + result.stderr)
    .join('');
  expect(printed.includes('Attendees')).toBe(false);
});
