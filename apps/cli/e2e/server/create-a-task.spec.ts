import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-32 through the built executable: one CLI of the account creates a task with every detail in a project, linking a
// note, and one in the Inbox, with `mosaic task create`; a second CLI lists them with `mosaic task list` after its sync,
// each at the end of its board's first column. Each refusal exits 2 saying why (AF-01 to AF-05), a link to a note that
// does not exist among them when nobody can be asked; a CLI holding an agent device's keys is refused a task outside
// its projects, and exits 8. No warning prints a task's title.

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

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

interface ListedTask {
  project: { key: string };
  column: { name: string };
  position: number;
  title: string;
}

test('given two CLIs of a vault, when one creates a task with every detail and one in the Inbox, then the other lists both after its sync (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  expect((await one.run(['note', 'create', 'Paint', '--folder', 'House', '--json'])).exitCode).toBe(0);

  // Act
  const created = await one.run([
    'task',
    'create',
    'Paint the hall',
    '--project',
    'home',
    '--description',
    'Two **coats**',
    '--start',
    '2026-12-10',
    '--due',
    '2026-12-12',
    '--due-time',
    '18:30',
    '--tag',
    'diy',
    '--tag',
    'paint',
    '--estimate',
    '3',
    '--link',
    'House/Paint',
    '--subtask',
    'Buy paint',
    '--subtask',
    'Tape the edges',
    '--json',
  ]);
  const second = await two.run(['task', 'create', 'Call the plumber', '--project', 'home', '--json']);
  const inbox = await two.run(['task', 'create', 'Call the bank', '--json']);
  const listed = await one.run(['task', 'list', '--json']);
  const projects = await one.run(['project', 'list', '--json']);

  // Assert
  const results = [created, second, inbox, listed, projects];
  expect(results.map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
  expect(JSON.parse(created.stdout)).toMatchObject({
    task: {
      project: { key: 'home', name: 'Home' },
      column: { name: 'To do' },
      title: 'Paint the hall',
      description: 'Two **coats**',
      startDate: '2026-12-10',
      dueDate: '2026-12-12',
      dueTime: '18:30',
      tags: ['diy', 'paint'],
      estimate: 3,
      done: false,
      links: [{ path: 'House/Paint.md' }],
      subtasks: [
        { text: 'Buy paint', done: false },
        { text: 'Tape the edges', done: false },
      ],
    },
    synced: true,
  });
  const tasks = (JSON.parse(listed.stdout) as { tasks: ListedTask[] }).tasks;
  expect(tasks.map((task) => [task.project.key, task.column.name, task.title])).toEqual([
    ['inbox', 'To do', 'Call the bank'],
    ['home', 'To do', 'Paint the hall'],
    ['home', 'To do', 'Call the plumber'],
  ]);
  expect(
    (JSON.parse(projects.stdout) as { projects: { key: string; openWorkItems: number }[] }).projects.map((project) => [
      project.key,
      project.openWorkItems,
    ]),
  ).toEqual([
    ['inbox', 1],
    ['home', 2],
  ]);
  // The only warning is that this machine has no keychain, and no output but stdout names a task.
  const warnings = results.flatMap((result) =>
    result.stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { warning?: { code: string } }).warning?.code),
  );
  expect(new Set(warnings)).toEqual(new Set(['key-file']));
  expect(results.some((result) => /Paint|plumber|bank/u.test(result.stderr))).toBe(false);
});

test('given a project, when tasks are created with no title, a time without a date, an estimate of 0, a start after the due date, or a link to no note, then each is refused saying why and exits 2 (AF-01 to AF-05)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const base = ['task', 'create', '--project', 'home', '--json'];

  // Act
  const results = [
    await cli.run([...base, ' ']),
    await cli.run([...base, 'Call', '--due-time', '09:00']),
    await cli.run([...base, 'Call', '--estimate', '0']),
    await cli.run([...base, 'Call', '--start', '2026-12-13', '--due', '2026-12-12']),
    await cli.run([...base, 'Call', '--link', 'House/Plumbers']),
  ];

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2, 2, 2, 2]);
  expect(results.map((result) => errorOf(result.stderr).code)).toEqual([
    'task-title-required',
    'task-due-date-required',
    'task-estimate-invalid',
    'task-start-after-due',
    'linked-note-not-found',
  ]);
  expect(errorOf(results[4]?.stderr ?? '').message).toContain('mosaic note create');
  expect((JSON.parse((await cli.run(['task', 'list', '--json'])).stdout) as { tasks: unknown[] }).tasks).toEqual([]);
});

test('given a CLI holding an agent device keys, when it creates a task outside its projects, then it is refused and exits 8', async () => {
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
  const result = await agent.run(['task', 'create', 'Triage', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(errorOf(result.stderr).code).toBe('agent-device-refused');
  expect(result.stdout).toBe('');
});
