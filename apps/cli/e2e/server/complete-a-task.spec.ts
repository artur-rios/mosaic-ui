import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-36 through the built executable: one CLI of the account marks a task repeating every week on Monday and Wednesday
// done with `mosaic task done`, which makes its next occurrence in the first column and names it (step 3, `next`), and a
// second CLI lists both after its sync; there the done occurrence is reopened (AF-02), the next one staying, and done
// again, which makes no second one (AF-01), and the first CLI still lists one open occurrence. No warning prints a task's
// title.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const TITLE = 'Water the plants';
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
  return { home, run };
}

interface ListedTask {
  id: string;
  title: string;
  column: { name: string };
  dueDate: string | null;
  done: boolean;
}

/** The tasks of Home as `mosaic task list --json` gives them, each as "<title> <due date>", a done one marked ✓. */
async function homeOf(cli: { run: (args: string[]) => ReturnType<typeof mosaic> }): Promise<string[]> {
  const listed = await cli.run(['task', 'list', '--project', 'home', '--json']);
  expect(listed.exitCode).toBe(0);
  const { tasks } = JSON.parse(listed.stdout) as { tasks: ListedTask[] };
  return tasks.map((task) => `${task.column.name}: ${task.title} ${task.dueDate ?? '-'}${task.done ? ' ✓' : ''}`);
}

/** The first Monday or Wednesday after `from` (YYYY-MM-DD), or from today, today included, when absent. */
function mondayOrWednesday(from?: string): string {
  const [year, month, day] = (from ?? '').split('-').map(Number);
  const now = from === undefined ? new Date() : new Date(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 1);
  for (let ahead = 0; ; ahead++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    if (date.getDay() === 1 || date.getDay() === 3) {
      const two = (value: number) => String(value).padStart(2, '0');
      return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
    }
  }
}

test('given two CLIs of a vault, when one marks a weekly task done and the other reopens it and marks it done again, then one next occurrence is made, listed on both (main flow, AF-01, AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  const created = await one.run(['task', 'create', TITLE, '--project', 'home', '--json']);
  const short = (JSON.parse(created.stdout) as { task: ListedTask }).task.id.slice(0, 8);
  expect((await one.run(['task', 'repeat', short, '--weekdays', 'mon,wed'])).exitCode).toBe(0);
  const due = mondayOrWednesday();
  const next = mondayOrWednesday(due);

  // Act: done on the first CLI (steps 1 to 3).
  const done = await one.run(['task', 'done', short, '--json']);

  // Assert: the next occurrence named, open at the end of the first column, and listed on the second CLI.
  expect(done.exitCode).toBe(0);
  expect(done.stderr).not.toContain(TITLE);
  const report = JSON.parse(done.stdout) as { next: { task: ListedTask; dueDate: string } | null };
  expect(report).toMatchObject({
    action: 'done',
    changed: true,
    task: { done: true, column: { name: 'Done' }, dueDate: due },
    next: {
      dueDate: next,
      task: {
        title: TITLE,
        column: { name: 'To do' },
        done: false,
        dueDate: next,
        recurrence: { kind: 'Schedule', weekdays: ['mon', 'wed'] },
      },
    },
    synced: true,
  });
  expect(report.next?.task.id.startsWith(short)).toBe(false);
  expect(await homeOf(two)).toEqual([`To do: ${TITLE} ${next}`, `Done: ${TITLE} ${due} ✓`]);

  // Act: reopened on the second CLI (AF-02), then done again (AF-01).
  const reopened = await two.run(['task', 'reopen', short]);
  const listedOpen = await homeOf(two);
  const again = await two.run(['task', 'done', short]);

  // Assert: the next occurrence stayed, and no second one was made, on either CLI.
  expect(reopened.stdout).toBe('Reopened the task, in To do, and uploaded it.\n');
  expect(listedOpen).toEqual([`To do: ${TITLE} ${next}`, `To do: ${TITLE} ${due}`]);
  expect(again.exitCode).toBe(0);
  expect(again.stdout).toBe(`Marked the task done, in Done, and uploaded it. Next on ${next}.\n`);
  expect(again.stderr).not.toContain(TITLE);
  expect(await homeOf(one)).toEqual([`To do: ${TITLE} ${next}`, `Done: ${TITLE} ${due} ✓`]);
});
