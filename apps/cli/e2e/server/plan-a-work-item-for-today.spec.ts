import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-39 through the built executable: one CLI of the account creates a task, one started yesterday and one due today;
// a second CLI sees the started one among the suggestions of `mosaic today`, adds the first to today by the start of its
// id, and is refused, exit 2, adding the one due today (AF-01); the first CLI then lists it as planned, with
// `mosaic task show` and `task list --json` giving the plan, removes it from today, and is refused, exit 2, removing it
// again. No warning prints a title.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of `email`'s account, signed in, holding the vault's keys. */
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
  return (args: string[]) => mosaic([...args, '--no-input'], home, { env });
}

/** A day `ahead` days from today on this computer's calendar, as `mosaic today` reads it: YYYY-MM-DD. */
function dayFromToday(ahead: number): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

interface TodayJson {
  planned: { id: string; title: string; project: { key: string }; plannedFor: string; earlier: boolean }[];
  suggestions: { id: string; title: string; reason: string; date: string }[];
}

test('given two CLIs of a vault, when one adds a task to today and the other removes it, then each sees the plan as it syncs, and the refusals exit 2', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const today = dayFromToday(0);
  const created = await one(['task', 'create', 'Sort the post', '--json']);
  const { task } = JSON.parse(created.stdout) as { task: { id: string } };
  expect((await one(['task', 'create', 'Paint the hall', '--start', dayFromToday(-1), '--json'])).exitCode).toBe(0);
  const due = await one(['task', 'create', 'Pay rent', '--due', today, '--json']);
  const dueId = (JSON.parse(due.stdout) as { task: { id: string } }).task.id;

  // Act: the second CLI reads the suggestions and adds the first task to today (steps 1 and 2).
  const suggested = JSON.parse((await two(['today', '--json'])).stdout) as TodayJson;
  const added = await two(['today', 'add', task.id.slice(0, 8)]);
  const refused = await two(['today', 'add', dueId, '--json']);

  // Assert
  expect(suggested.suggestions.map(({ title, reason }) => [title, reason])).toEqual([['Paint the hall', 'started']]);
  expect(suggested.planned).toEqual([]);
  expect(added.exitCode).toBe(0);
  expect(added.stdout).toBe('Added the task to today, and uploaded it.\n');
  expect(refused.exitCode).toBe(2);
  expect(JSON.parse(refused.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({
    error: { code: 'task-already-due' },
  });

  // Act: the first CLI, after its sync, lists it planned, shows the plan, and removes it (step 3).
  const listed = await one(['today']);
  const json = JSON.parse((await one(['today', '--json'])).stdout) as TodayJson;
  const shown = await one(['task', 'show', task.id]);
  const tasks = JSON.parse((await one(['task', 'list', '--json'])).stdout) as {
    tasks: { id: string; plannedFor: string | null }[];
  };
  const removed = await one(['today', 'remove', task.id, '--json']);
  const again = await one(['today', 'remove', task.id]);
  const after = JSON.parse((await two(['today', '--json'])).stdout) as TodayJson;

  // Assert
  expect(listed.exitCode).toBe(0);
  expect(listed.stdout).toContain('Planned for today:');
  expect(listed.stdout).toMatch(/inbox\s+Sort the post\n/u);
  expect(json.planned.map(({ title, plannedFor, earlier }) => [title, plannedFor, earlier])).toEqual([
    ['Sort the post', today, false],
  ]);
  expect(shown.stdout).toContain(`Planned for ${today}`);
  expect(tasks.tasks.find(({ id }) => id === task.id)?.plannedFor).toBe(today);
  expect(removed.exitCode).toBe(0);
  expect(JSON.parse(removed.stdout)).toMatchObject({ action: 'removed', synced: true, task: { plannedFor: null } });
  expect(again.exitCode).toBe(2);
  expect(again.stderr).toContain('not planned');
  expect(after.planned).toEqual([]);
  for (const result of [added, refused, listed, removed, again]) {
    expect(result.stderr).not.toMatch(/Sort the post|Paint the hall|Pay rent/u);
  }
});
