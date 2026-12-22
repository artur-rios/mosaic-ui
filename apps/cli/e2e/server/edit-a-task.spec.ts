import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-33 through the built executable: one CLI of the account changes a task's fields, its subtasks and its links with
// `mosaic task edit` and `mosaic task subtask`, given by the start of its id, and a second CLI shows each change with
// `mosaic task show` after its sync; edits of different fields on the two merge field by field (AF-02). --project moves
// it to the end of that board's first column. `mosaic task delete` puts it in the Trash on its own, where the other CLI
// finds it under its title with `mosaic trash list` and restores it. Each refusal exits 2 saying why (AF-01); a CLI
// holding an agent device's keys is refused deleting, and exits 8. No warning prints a task's title.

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

interface ShownTask {
  id: string;
  project: { key: string };
  column: { name: string };
  title: string;
  description: string | null;
  startDate: string | null;
  dueDate: string | null;
  tags: string[];
  estimate: number | null;
  links: { path: string | null }[];
  subtasks: { text: string; done: boolean }[];
}

function taskOf(stdout: string): ShownTask {
  return (JSON.parse(stdout) as { task: ShownTask }).task;
}

test('given two CLIs of a vault, when one edits a task, its subtasks, links and project, then the other shows each change; deleted, the other restores it from the Trash (main flow, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Garden', '--json'])).exitCode).toBe(0);
  expect((await one.run(['note', 'create', 'Paint', '--folder', 'House', '--json'])).exitCode).toBe(0);
  const created = await one.run([
    'task',
    'create',
    'Paint the hall',
    '--project',
    'home',
    '--due',
    '2026-12-12',
    '--subtask',
    'Buy paint',
    '--subtask',
    'Tape the edges',
    '--json',
  ]);
  const id = taskOf(created.stdout).id;
  const short = id.slice(0, 8);

  // Act: both change other fields before either sees the other's change (AF-02), then one changes its checklist.
  const edited = await one.run([
    'task',
    'edit',
    short,
    '--title',
    'Paint the hall twice',
    '--add-tag',
    'diy',
    '--estimate',
    '2',
    '--link',
    'House/Paint',
    '--json',
  ]);
  const elsewhere = await two.run([
    'task',
    'edit',
    short,
    '--start',
    '2026-12-10',
    '--description',
    'Two coats',
    '--json',
  ]);
  const subtasks = [
    await one.run(['task', 'subtask', 'check', short, '1', '--json']),
    await one.run(['task', 'subtask', 'add', short, 'Sand the walls', '--at', '1', '--json']),
    await one.run(['task', 'subtask', 'rename', short, '3', 'Tape', '--json']),
    await one.run(['task', 'subtask', 'move', short, '3', '--to', '2', '--json']),
  ];
  const shown = await two.run(['task', 'show', short, '--json']);

  // Assert
  const results = [edited, elsewhere, ...subtasks, shown];
  expect(results.map((result) => result.exitCode)).toEqual(results.map(() => 0));
  expect(taskOf(shown.stdout)).toMatchObject({
    id,
    project: { key: 'home' },
    title: 'Paint the hall twice',
    description: 'Two coats',
    startDate: '2026-12-10',
    dueDate: '2026-12-12',
    tags: ['diy'],
    estimate: 2,
    links: [{ path: 'House/Paint.md' }],
    subtasks: [
      { text: 'Sand the walls', done: false },
      { text: 'Tape', done: false },
      { text: 'Buy paint', done: true },
    ],
  });

  // Act: moved to Garden (step 3), then deleted.
  const moved = await two.run(['task', 'edit', short, '--project', 'garden', '--json']);
  const listed = await one.run(['task', 'list', '--project', 'garden', '--json']);
  const deleted = await one.run(['task', 'delete', short, '--json']);
  const trash = await two.run(['trash', 'list', '--json']);
  const restored = await two.run(['trash', 'restore', 'Paint the hall twice', '--json']);
  const back = await one.run(['task', 'show', short, '--json']);

  // Assert
  expect([moved, listed, deleted, trash, restored, back].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0]);
  expect(JSON.parse(moved.stdout)).toMatchObject({
    task: { project: { key: 'garden' }, column: { name: 'To do' } },
    movedFrom: { key: 'home' },
    synced: true,
  });
  expect((JSON.parse(listed.stdout) as { tasks: ShownTask[] }).tasks.map((task) => task.id)).toEqual([id]);
  expect(JSON.parse(trash.stdout)).toMatchObject({
    entries: [
      { id, kind: 'work-item', path: 'Paint the hall twice', task: { project: { key: 'garden' }, inbox: false } },
    ],
  });
  expect(JSON.parse(restored.stdout)).toMatchObject({ task: { project: { key: 'garden' }, column: 'To do' } });
  expect(taskOf(back.stdout)).toMatchObject({ project: { key: 'garden' }, subtasks: [{}, {}, {}] });
  // The only warning is that this machine has no keychain, and no output but stdout names a task.
  const all = [...results, moved, listed, deleted, trash, restored, back];
  const warnings = all.flatMap((result) =>
    result.stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => (JSON.parse(line) as { warning?: { code: string } }).warning?.code),
  );
  expect(new Set(warnings)).toEqual(new Set(['key-file']));
  expect(all.some((result) => /Paint|Sand|Tape|coats/u.test(result.stderr))).toBe(false);
});

test('given a task, when edited with no title, a due date cleared under its time, an estimate of 0, an unknown project or task, then each is refused saying why and exits 2 (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const created = await cli.run([
    'task',
    'create',
    'Call',
    '--project',
    'home',
    '--due',
    '2026-12-12',
    '--due-time',
    '09:00',
    '--json',
  ]);
  const id = taskOf(created.stdout).id;

  // Act
  const results = [
    await cli.run(['task', 'edit', id, '--title', ' ', '--json']),
    await cli.run(['task', 'edit', id, '--no-due', '--json']),
    await cli.run(['task', 'edit', id, '--estimate', '0', '--json']),
    await cli.run(['task', 'edit', id, '--project', 'work', '--json']),
    await cli.run(['task', 'show', 'ffffffff-none', '--json']),
  ];

  // Assert
  expect(results.map((result) => result.exitCode)).toEqual([2, 2, 2, 2, 2]);
  expect(results.map((result) => errorOf(result.stderr).code)).toEqual([
    'task-title-required',
    'task-due-date-required',
    'task-estimate-invalid',
    'project-not-found',
    'task-not-found',
  ]);
  expect(taskOf((await cli.run(['task', 'show', id, '--json'])).stdout)).toMatchObject({
    title: 'Call',
    dueDate: '2026-12-12',
  });
});

test('given a CLI holding an agent device keys, when it deletes a task, then it is refused and exits 8', async () => {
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
  const result = await agent.run(['task', 'delete', 'abc', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(errorOf(result.stderr).code).toBe('agent-device-refused');
  expect(result.stdout).toBe('');
});
