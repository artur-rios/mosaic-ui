import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-28 through the built executable: one CLI of the account creates a normal and an issue project with
// `mosaic project create`, each with its own content key stored on the server ahead of its records, and a second CLI of
// the account lists both after its sync, with their kind, key and open work items, having read the new keys from the
// server. Every vault has its Inbox (FR-PJ-03), listed first, whose name and key no project takes; two CLIs unlocking a
// vault made before the Inbox existed each make it, and end with the one Inbox. A name or key refused says why and
// exits 2 (AF-01 to AF-03); a CLI holding an agent device's keys is refused and exits 8 (AF-04). Neither prints a
// project's name in a warning.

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
  const run = (args: string[]) => mosaic([...args, '--no-input'], home, { env });
  return { home, run };
}

interface ListedProject {
  inbox: boolean;
  kind: string;
  name: string;
  key: string;
  openWorkItems: number;
}

test('given two CLIs of a vault, when one creates a normal and an issue project, then the other lists both with kind and key after its sync', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);

  // Act
  const normal = await one.run(['project', 'create', '--kind', 'normal', 'Home renovation', '--json']);
  const issue = await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json']);
  const listed = await two.run(['project', 'list', '--json']);
  const text = await two.run(['project', 'list']);

  // Assert
  for (const result of [normal, issue, listed, text]) {
    expect(result.exitCode).toBe(0);
  }
  expect(JSON.parse(normal.stdout)).toMatchObject({
    project: { kind: 'normal', name: 'Home renovation', key: 'home-renovation', openWorkItems: 0 },
    board: { view: 'Board', columns: ['To do', 'Doing', 'Done'] },
    synced: true,
  });
  expect(JSON.parse(issue.stdout)).toMatchObject({
    project: { kind: 'issue', name: 'Mosaic app', key: 'app', openWorkItems: 0 },
    board: { view: 'Board', columns: ['To do', 'Doing', 'Closed'] },
    synced: true,
  });
  const projects = (JSON.parse(listed.stdout) as { projects: ListedProject[] }).projects;
  expect(projects.map(({ kind, name, key, openWorkItems }) => ({ kind, name, key, openWorkItems }))).toEqual([
    { kind: 'normal', name: 'Inbox', key: 'inbox', openWorkItems: 0 },
    { kind: 'normal', name: 'Home renovation', key: 'home-renovation', openWorkItems: 0 },
    { kind: 'issue', name: 'Mosaic app', key: 'app', openWorkItems: 0 },
  ]);
  // The only warning is that this machine has no keychain, and no warning names a project.
  const warnings = [normal, issue, listed].flatMap((result) =>
    result.stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { warning?: { code: string; message: string } }).warning),
  );
  expect(new Set(warnings.map((warning) => warning?.code))).toEqual(new Set(['key-file']));
  expect(warnings.some((warning) => /Home renovation|Mosaic app/u.test(warning?.message ?? ''))).toBe(false);
  expect(text.stderr).not.toMatch(/Home renovation|Mosaic app/u);
  expect(text.stdout).toContain('app              issue   0 open work items  Mosaic app');
});

test('given a project, when another is created with no name, a taken name, or a key that is invalid or taken, then each is refused saying why and exits 2 (AF-01 to AF-03)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);

  // Act
  const results = [];
  for (const args of [
    ['project', 'create', '--kind', 'normal', ' '],
    ['project', 'create', '--kind', 'issue', 'HOME', '--key', 'house'],
    ['project', 'create', '--kind', 'normal', 'Office', '--key', 'My Office'],
    ['project', 'create', '--kind', 'normal', 'Office', '--key', 'an-office-key-too-long'],
    ['project', 'create', '--kind', 'normal', 'Office', '--key', 'home'],
    ['project', 'create', '--kind', 'normal', 'inbox', '--key', 'mail'],
    ['project', 'create', '--kind', 'normal', 'Office', '--key', 'inbox'],
  ]) {
    results.push(await cli.run([...args, '--json']));
  }

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2, 2, 2, 2, 2, 2]);
  expect(
    results.map(
      (result) =>
        (JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string } }).error.code,
    ),
  ).toEqual([
    'project-name-required',
    'project-name-taken',
    'project-key-invalid',
    'project-key-too-long',
    'project-key-taken',
    'project-name-taken',
    'project-key-taken',
  ]);
  const listed = JSON.parse((await cli.run(['project', 'list', '--json'])).stdout) as { projects: ListedProject[] };
  expect(listed.projects.map((project) => project.key)).toEqual(['inbox', 'home']);
});

test('given a vault made before the Inbox existed, when two CLIs unlock it, each making the Inbox before either syncs, then both end with the one Inbox and nothing waiting (FR-PJ-03)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create', { inbox: false });

  // Act: each makes the Inbox, the server holding none yet; the second's key is another wrapping of the same key.
  const one = await cliOf(email);
  const two = await cliOf(email);
  const first = await one.run(['project', 'list', '--json']);
  const second = await two.run(['project', 'list', '--json']);
  const synced = await one.run(['sync', '--json']);
  const again = await two.run(['sync', '--json']);

  // Assert
  for (const result of [first, second, synced, again]) {
    expect(result.exitCode).toBe(0);
  }
  for (const result of [first, second]) {
    const listed = (JSON.parse(result.stdout) as { projects: ListedProject[] }).projects;
    expect(listed.map(({ inbox, kind, name, key }) => ({ inbox, kind, name, key }))).toEqual([
      { inbox: true, kind: 'normal', name: 'Inbox', key: 'inbox' },
    ]);
  }
  for (const result of [synced, again]) {
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'synced', pending: 0, conflictCopies: 0, items: 5 });
  }
});

test('given a CLI holding an agent device keys, when it creates a project, then it is refused, exits 8, and nothing is created (AF-04)', async () => {
  // Arrange: an agent device holds only its projects' keys (UC-11), put in its key file as pairing would.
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
  const result = await agent.run(['project', 'create', '--kind', 'normal', 'Home', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}')).toEqual({
    error: { code: 'agent-device-refused', message: 'An agent device cannot create projects. Use a full device.' },
  });
  expect(result.stdout).toBe('');
});
