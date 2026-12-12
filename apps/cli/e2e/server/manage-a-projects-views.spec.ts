import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-66 through the built executable: two CLIs of the account and a third holding only the project Home's key, as an
// agent device does. One CLI adds a list view to Home, filters it by a tag and a due date range and sorts it; the other
// lists it and shows its work items as JSON, the same ones as the board (steps 1 to 3, AF-05, FR-TK-09). Made a table
// and renamed, it keeps its filter and sorting and prints a table (FR-VW-04, step 4); each CLI opens the project on the
// view it showed last (FR-VW-08). A name taken in other case is refused, exit 2 (AF-03), and so is deleting the last view
// (AF-02). The agent device adds, renames and edits views and is refused, exit 8, deleting one (AF-04). Nothing depends
// on the day or the hour: dates are fixed days in 2030, never compared against a clock.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const VAULT_KEYS_SECRET = 'mosaic.vault-keys';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function cliOf(email: string) {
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
  const run = (args: string[]) => mosaic([...args, '--no-input'], home, { env });
  return { home, env, run };
}

/** The error a failed command printed last on stderr. */
function errorOf(stderr: string): { code: string; message: string } {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error: { code: string; message: string } }).error;
}

/**
 * Two CLIs of a new account whose vault holds the project Home (`home`) with Paint (tagged house, from 2030-03-01, due
 * 2030-03-20), Shop (due 2030-03-15) and Call (tagged house), all in To do.
 */
async function twoClis() {
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const project = await one.run(['project', 'create', '--kind', 'normal', 'Home', '--key', 'home', '--json']);
  expect(project.exitCode).toBe(0);
  for (const task of [
    ['Paint', '--tag', 'house', '--start', '2030-03-01', '--due', '2030-03-20'],
    ['Shop', '--due', '2030-03-15'],
    ['Call', '--tag', 'house'],
  ]) {
    expect((await one.run(['task', 'create', ...task, '--project', 'home', '--json'])).exitCode).toBe(0);
  }
  const projectId = (JSON.parse(project.stdout) as { project: { id: string } }).project.id;
  return { email, one, two, projectId };
}

/**
 * A CLI of `email`'s account holding only the content key of the project `projectId`, which `holder` holds, as an agent
 * device given that project holds it (UC-11), put in its key file as pairing would. The CLI cannot add an agent device
 * yet (its device list of projects is empty), so the server lists this one as a full device: it shows what an agent
 * device does on its own side, not what the other devices mark or reject.
 */
async function agentOf(email: string, holder: { home: string }, projectId: string) {
  const keys = JSON.parse(await readFile(join(holder.home, 'data', 'keys.json'), 'utf8')) as {
    secrets: Record<string, string>;
  };
  const vault = JSON.parse(keys.secrets[VAULT_KEYS_SECRET] ?? '{}') as {
    contentKeys: Record<string, string>;
    projectKeys: Record<string, string>;
  };
  const keyId = vault.projectKeys[projectId] ?? '';
  const projectKey = vault.contentKeys[keyId];
  expect(projectKey).toBeDefined();
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const keyFile = join(home, 'data', 'keys.json');
  const stored = JSON.parse(await readFile(keyFile, 'utf8')) as { format: number; secrets: Record<string, string> };
  stored.secrets[AGENT_KEYS_SECRET] = JSON.stringify({ format: 1, contentKeys: { [keyId]: projectKey } });
  await writeFile(keyFile, JSON.stringify(stored));
  return { run: (args: string[]) => mosaic([...args, '--no-input'], home, { env }) };
}

interface ListedView {
  id: string;
  name: string;
  type: string;
  filter: string;
  sorting: { field: string; direction: string } | null;
}

function viewsOf(stdout: string): { views: ListedView[]; opening: string | null } {
  return JSON.parse(stdout) as { views: ListedView[]; opening: string | null };
}

interface ShownView {
  view: ListedView;
  groups: { name: string | null; workItems: { title: string; dueDate: string | null; column: { name: string } }[] }[];
  undated: { title: string }[] | null;
  count: number;
}

test('given a project, when one CLI adds, filters, sorts, retypes and renames a view and the other shows it, then both show the same work items, each opening the project on its own last view (steps 1 to 4, AF-02, AF-03, AF-05)', async () => {
  // Arrange
  const { one, two } = await twoClis();

  // Act: a list, filtered and sorted (steps 2 and 3).
  const added = await one.run(['view', 'add', 'home', '--name', 'House jobs', '--type', 'list', '--json']);
  const edited = await one.run([
    'view',
    'edit',
    'home',
    'house jobs',
    '--filter',
    'tag:HOUSE due:..2030-12-31',
    '--sort',
    'title:desc',
    '--json',
  ]);
  const taken = await one.run(['view', 'add', 'home', '--name', 'HOUSE JOBS', '--type', 'table', '--json']);
  const listed = await two.run(['view', 'list', 'home', '--json']);
  const shown = await two.run(['view', 'show', 'home', 'House jobs', '--json']);

  // Assert
  expect([added, edited, listed, shown].map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
  expect(JSON.parse(added.stdout)).toMatchObject({ action: 'added', synced: true, view: { name: 'House jobs' } });
  expect(taken.exitCode).toBe(2);
  expect(errorOf(taken.stderr).code).toBe('view-name-taken');
  expect(viewsOf(listed.stdout).views.map((view) => [view.name, view.type, view.filter])).toEqual([
    ['Board', 'Board', ''],
    ['House jobs', 'List', 'tag:HOUSE due:..2030-12-31'],
  ]);
  const list = JSON.parse(shown.stdout) as ShownView;
  expect(list.count).toBe(1);
  expect(list.groups).toMatchObject([
    { name: null, workItems: [{ title: 'Paint', dueDate: '2030-03-20', column: { name: 'To do' } }] },
  ]);

  // Act: the first makes it a table and renames it (step 4).
  const retyped = await one.run(['view', 'type', 'home', 'House jobs', 'table']);
  const renamed = await one.run(['view', 'rename', 'home', 'House jobs', 'Chores']);
  await one.run(['view', 'edit', 'home', 'Chores', '--filter', 'tag:house', '--json']);
  const table = await two.run(['view', 'show', 'home', 'chores']);

  // Assert: its sorting kept, a table of its default fields.
  expect([retyped, renamed, table].map((result) => result.exitCode)).toEqual([0, 0, 0]);
  expect(retyped.stdout).toContain('is a table now, its filters, sorting and grouping kept');
  expect(renamed.stdout).toBe('Renamed the view House jobs of Home (key home) to Chores, and uploaded it.\n');
  expect(table.stdout).toBe(
    [
      'Chores, a table of Home (key home): 2 work items (filter tag:house; sorted by title desc).',
      '  Title  State  Column  Start       Due         Tags',
      '  Paint  open   To do   2030-03-01  2030-03-20  house',
      '  Call   open   To do   -           -           house',
      '',
    ].join('\n'),
  );

  // Act: a roadmap shown on the first; each CLI shows the project without naming a view.
  await one.run(['view', 'add', 'home', '--name', 'Plan', '--type', 'roadmap']);
  const roadmap = await one.run(['view', 'show', 'home', 'Plan', '--json']);
  const onOne = await one.run(['view', 'show', 'home', '--json']);
  const onTwo = await two.run(['view', 'show', 'home', '--json']);

  // Assert: the dated ones by their dates, the others apart; each CLI on its own last view (FR-VW-08).
  const plan = JSON.parse(roadmap.stdout) as ShownView;
  expect(plan.groups.flatMap((group) => group.workItems.map((item) => item.title))).toEqual(['Paint', 'Shop']);
  expect(plan.undated?.map((item) => item.title)).toEqual(['Call']);
  expect((JSON.parse(onOne.stdout) as ShownView).view.name).toBe('Plan');
  expect((JSON.parse(onTwo.stdout) as ShownView).view.name).toBe('Chores');

  // Act: the views deleted down to the last, which is refused (AF-02).
  const deletions = [
    await two.run(['view', 'delete', 'home', 'Plan', '--json']),
    await two.run(['view', 'delete', 'home', 'Chores', '--json']),
  ];
  const last = await one.run(['view', 'delete', 'home', 'Board', '--json']);
  const left = await one.run(['view', 'list', 'home', '--json']);

  // Assert: the Board alone, on both, the project opening on it.
  expect(deletions.map((result) => result.exitCode)).toEqual([0, 0]);
  expect(last.exitCode).toBe(2);
  expect(errorOf(last.stderr)).toEqual({
    code: 'view-minimum-reached',
    message: 'A project keeps at least 1 view: add another before deleting this one.',
  });
  const remaining = viewsOf(left.stdout);
  expect(remaining.views.map((view) => view.name)).toEqual(['Board']);
  expect(remaining.opening).toBe(remaining.views[0]?.id);
  const tasks = await one.run(['task', 'list', '--project', 'home', '--json']);
  expect((JSON.parse(tasks.stdout) as { tasks: unknown[] }).tasks).toHaveLength(3);
});

test('given an agent device of the project, when it adds, renames and edits a view and deletes it, then its changes are taken and the deletion refused naming the rule (AF-04)', async () => {
  // Arrange
  const { email, one, two, projectId } = await twoClis();
  const agent = await agentOf(email, one, projectId);

  // Act
  const added = await agent.run(['view', 'add', 'home', '--name', 'Agent work', '--type', 'list', '--json']);
  const renamed = await agent.run(['view', 'rename', 'home', 'Agent work', 'Agent jobs', '--json']);
  const edited = await agent.run([
    'view',
    'edit',
    'home',
    'Agent jobs',
    '--filter',
    'state:open',
    '--group',
    'state',
    '--json',
  ]);
  const shown = await agent.run(['view', 'show', 'home', 'Agent jobs', '--json']);
  const refused = await agent.run(['view', 'delete', 'home', 'Agent jobs', '--json']);
  const listed = await two.run(['view', 'list', 'home', '--json']);

  // Assert
  expect([added, renamed, edited, shown, listed].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
  expect((JSON.parse(shown.stdout) as ShownView).groups).toMatchObject([{ name: 'Open' }]);
  expect(refused.exitCode).toBe(8);
  expect(errorOf(refused.stderr)).toEqual({
    code: 'agent-device-refused',
    message: 'An agent device cannot delete views. Use a full device.',
  });
  expect(viewsOf(listed.stdout).views.map((view) => [view.name, view.filter])).toEqual([
    ['Board', ''],
    ['Agent jobs', 'state:open'],
  ]);
});
