import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-50 through the built executable: one CLI of the account deletes a note, a drawing, an attachment and a folder with
// what is in it with `mosaic note|drawing|attachment|folder delete`, each syncing once, and a second CLI of the account
// finds them gone from its vault folder after its sync, kept in its own Trash area in its data folder, and the links to
// them leading nowhere. A CLI holding an agent device's keys is refused (AF-05). Neither prints a note's text.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in, holding the vault's keys unless `unlocked` is false. */
async function cliOf(email: string, unlocked = true) {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  if (unlocked) {
    const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
      env,
      input: `${PASSPHRASE}\n`,
    });
    expect(unlock.exitCode).toBe(0);
  }
  const run = (args: string[]) => mosaic([...args, '--json', '--no-input'], home, { env });
  return { home, run, vault: join(home, 'data', 'vault'), trash: join(home, 'data', 'trash') };
}

async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(folder.length + 1)
        .replaceAll('\\', '/'),
    )
    .sort();
}

test('given two CLIs of a vault, when one deletes a note, a drawing, an attachment and a folder, then the other finds them gone after its sync, kept in its Trash area', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const image = join(one.home, 'scan.png');
  await writeFile(image, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  for (const args of [
    ['note', 'create', 'Plan', '--folder', 'Work'],
    ['note', 'create', 'Index'],
    ['note', 'create', 'Old', '--folder', 'Archive/2026'],
    ['drawing', 'create', 'Sketch'],
    ['note', 'attach', 'Index', image],
    ['note', 'pin', 'Work/Plan'],
  ]) {
    expect((await one.run(args)).exitCode).toBe(0);
  }
  const edited = await mosaic(['note', 'edit', 'Work/Plan', '--stdin', '--json', '--no-input'], one.home, {
    env: environment(one.home),
    input: 'the roadmap\n',
  });
  expect(edited.exitCode).toBe(0);
  expect((await two.run(['sync'])).exitCode).toBe(0);
  expect(JSON.parse((await two.run(['note', 'search', 'roadmap'])).stdout)).toMatchObject({ total: 1 });
  expect(await filesIn(two.vault)).toEqual([
    'Archive/2026/Old.md',
    'Index.md',
    'Sketch.excalidraw',
    'Work/Plan.md',
    'attachments/scan.png',
  ]);

  // Act
  const note = await one.run(['note', 'delete', 'work/plan']);
  const drawing = await one.run(['drawing', 'delete', 'sketch']);
  const attachment = await one.run(['attachment', 'delete', 'attachments/scan.png']);
  const folder = await one.run(['folder', 'delete', 'Archive']);
  const synced = await two.run(['sync']);

  // Assert
  for (const result of [note, drawing, attachment, folder, synced]) {
    expect(result.exitCode).toBe(0);
  }
  expect(JSON.parse(note.stdout)).toMatchObject({
    kind: 'note',
    path: 'Work/Plan.md',
    files: ['Work/Plan.md'],
    unpinned: 1,
    synced: true,
  });
  expect(JSON.parse(drawing.stdout)).toMatchObject({ kind: 'file', path: 'Sketch.excalidraw', synced: true });
  expect(JSON.parse(attachment.stdout)).toMatchObject({ kind: 'file', path: 'attachments/scan.png', synced: true });
  expect(JSON.parse(folder.stdout)).toMatchObject({
    kind: 'folder',
    path: 'Archive',
    files: ['Archive/2026/Old.md'],
    folders: expect.arrayContaining(['Archive']),
    synced: true,
  });
  expect(await filesIn(one.vault)).toEqual(['Index.md']);
  expect(await filesIn(two.vault)).toEqual(['Index.md']);
  expect((await filesIn(one.trash)).length).toBe(4);
  expect((await filesIn(two.trash)).length).toBe(4);
  const links = JSON.parse((await two.run(['note', 'links', 'Index'])).stdout) as { links: { target: unknown }[] };
  expect(links.links.map((link) => link.target)).toEqual([null]);
  expect(JSON.parse((await two.run(['note', 'pinned'])).stdout)).toEqual({ notes: [], outOfDate: false });
  expect(JSON.parse((await two.run(['drawing', 'list'])).stdout)).toEqual({ drawings: [], outOfDate: false });
  expect(JSON.parse((await two.run(['note', 'search', 'roadmap'])).stdout)).toMatchObject({ total: 0 });
});

test('given a CLI holding an agent device keys, when it deletes, then it is refused, exits 8, and nothing is deleted (AF-05)', async () => {
  // Arrange: an agent device holds only its projects' keys (UC-11); projects arrive with later use cases, so its keys are
  // put in its key file as pairing would.
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const agent = await cliOf(email, false);
  const keyFile = join(agent.home, 'data', 'keys.json');
  const stored = JSON.parse(await readFile(keyFile, 'utf8')) as { format: number; secrets: Record<string, string> };
  stored.secrets[AGENT_KEYS_SECRET] = JSON.stringify({
    format: 1,
    contentKeys: { [randomUUID()]: randomBytes(32).toString('base64') },
  });
  await writeFile(keyFile, JSON.stringify(stored));

  // Act
  const results = [];
  for (const args of [
    ['note', 'delete', 'Plan'],
    ['folder', 'delete', 'Work'],
    ['drawing', 'delete', 'Sketch'],
    ['attachment', 'delete', 'scan.png'],
  ]) {
    results.push(await agent.run(args));
  }

  // Assert
  for (const result of results) {
    expect(result.exitCode).toBe(8);
    const error = result.stderr.trim().split('\n').at(-1) ?? '{}';
    expect(JSON.parse(error)).toMatchObject({ error: { code: 'agent-device-refused' } });
    expect(result.stdout).toBe('');
  }
  expect(await filesIn(join(agent.home, 'data', 'trash'))).toEqual([]);
});
