import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-29 through the built executable: one CLI of the account renames a project and gives it another key with
// `mosaic project rename`, and a second CLI lists it under both after its sync; the old key then addresses nothing
// (FR-PJ-11). The Inbox can be renamed too, and its name and key stay left to it (System Requirements Document §4.10).
// A name or key refused says why and exits 2 (AF-01, AF-02); a CLI holding an agent device's keys is refused and exits 8.
// No warning prints a project's name.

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
  id: string;
  inbox: boolean;
  kind: string;
  name: string;
  key: string;
}

function projectsOf(stdout: string): ListedProject[] {
  return (JSON.parse(stdout) as { projects: ListedProject[] }).projects;
}

/** The error code a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

test('given two CLIs of a vault, when one renames a project and gives it another key, then the other lists both after its sync and the old key addresses nothing (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const created = await one.run(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json']);
  expect(created.exitCode).toBe(0);
  const id = (JSON.parse(created.stdout) as { project: { id: string } }).project.id;

  // Act
  const renamed = await one.run(['project', 'rename', 'app', '--name', 'Mosaic', '--key', 'mosaic', '--json']);
  const listed = await two.run(['project', 'list', '--json']);
  const byOldKey = await two.run(['project', 'rename', 'app', '--name', 'Other', '--json']);

  // Assert
  expect([renamed.exitCode, listed.exitCode]).toEqual([0, 0]);
  expect(JSON.parse(renamed.stdout)).toMatchObject({
    project: { id, kind: 'issue', name: 'Mosaic', key: 'mosaic', inbox: false },
    previous: { name: 'Mosaic app', key: 'app' },
    synced: true,
  });
  const projects = projectsOf(listed.stdout);
  expect(projects.map(({ name, key }) => `${name}/${key}`)).toEqual(['Inbox/inbox', 'Mosaic/mosaic']);
  expect(projects[1]?.id).toBe(id);
  expect(byOldKey.exitCode).toBe(2);
  expect(errorOf(byOldKey.stderr).code).toBe('project-not-found');
  // The only warning is that this machine has no keychain, and no warning names a project.
  const warnings = [renamed, listed].flatMap((result) =>
    result.stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { warning?: { code: string; message: string } }).warning),
  );
  expect(new Set(warnings.map((warning) => warning?.code))).toEqual(new Set(['key-file']));
  expect([renamed, listed, byOldKey].some((result) => result.stderr.includes('Mosaic'))).toBe(false);
});

test('given the Inbox, when it is renamed and given another key, then no other project takes its name or key, and it takes them back', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);

  // Act
  const renamed = await cli.run(['project', 'rename', 'inbox', '--name', 'Triage', '--key', 'triage', '--json']);
  const byName = await cli.run(['project', 'create', '--kind', 'normal', 'Inbox', '--key', 'mail', '--json']);
  const byKey = await cli.run(['project', 'create', '--kind', 'normal', 'Mail', '--key', 'inbox', '--json']);
  const back = await cli.run(['project', 'rename', 'triage', '--name', 'Inbox', '--key', 'inbox', '--json']);

  // Assert
  expect(renamed.exitCode).toBe(0);
  expect(JSON.parse(renamed.stdout)).toMatchObject({ project: { name: 'Triage', key: 'triage', inbox: true } });
  expect([byName.exitCode, byKey.exitCode]).toEqual([2, 2]);
  expect([errorOf(byName.stderr).code, errorOf(byKey.stderr).code]).toEqual([
    'project-name-reserved',
    'project-key-reserved',
  ]);
  expect(back.exitCode).toBe(0);
  expect(JSON.parse(back.stdout)).toMatchObject({ project: { name: 'Inbox', key: 'inbox', inbox: true } });
});

test('given two projects, when one is renamed with no name, a taken name, or a key that is invalid, too long, taken or the Inbox’s, then each is refused saying why and exits 2 (AF-01, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  for (const name of ['Home', 'Office']) {
    expect((await cli.run(['project', 'create', '--kind', 'normal', name, '--json'])).exitCode).toBe(0);
  }

  // Act
  const results = [];
  for (const args of [
    ['project', 'rename', 'home'],
    ['project', 'rename', 'home', '--name', ' '],
    ['project', 'rename', 'home', '--name', 'OFFICE'],
    ['project', 'rename', 'home', '--name', 'inbox'],
    ['project', 'rename', 'home', '--key', 'My Home'],
    ['project', 'rename', 'home', '--key', 'a-home-key-far-too-long'],
    ['project', 'rename', 'home', '--key', 'office'],
    ['project', 'rename', 'home', '--key', 'inbox'],
  ]) {
    results.push(await cli.run([...args, '--json']));
  }

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
  expect(results.map((result) => errorOf(result.stderr).code)).toEqual([
    'usage',
    'project-name-required',
    'project-name-taken',
    // The Inbox has its name and key here: they are taken; once it is renamed, they are left to it (the test above).
    'project-name-taken',
    'project-key-invalid',
    'project-key-too-long',
    'project-key-taken',
    'project-key-taken',
  ]);
  const listed = projectsOf((await cli.run(['project', 'list', '--json'])).stdout);
  expect(listed.map(({ name, key }) => `${name}/${key}`)).toEqual(['Inbox/inbox', 'Home/home', 'Office/office']);
});

test('given a CLI holding an agent device keys, when it renames a project, then it is refused and exits 8', async () => {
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
  const result = await agent.run(['project', 'rename', 'inbox', '--name', 'Triage', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(errorOf(result.stderr)).toEqual({
    code: 'agent-device-refused',
    message: 'An agent device cannot rename projects. Use a full device.',
  });
  expect(result.stdout).toBe('');
});
