import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-38 AF-04 through the built executable: one CLI of the account creates a task due today in the Inbox, an overdue
// one in a project and one due tomorrow, and notes, one edited and one pinned; a second CLI prints the dashboard with
// `mosaic today` after its sync, the overdue task first and marked, the one due tomorrow only among the suggestions
// (UC-39), the edited note first among the recent ones and the pinned one apart, and answers the same with --json, a key per section. A CLI holding an agent device's keys answers
// every key, its notes null, saying notes are not available there, and exits 0. No warning prints a title.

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
  const run = (args: string[], input?: string) =>
    mosaic([...args, '--no-input'], home, { env, ...(input === undefined ? {} : { input }) });
  return { home, run };
}

/** A day `ahead` days from today on this computer's calendar, as `mosaic today` reads it: YYYY-MM-DD. */
function dayFromToday(ahead: number): string {
  const now = new Date();
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

interface TodayJson {
  date: string;
  due: {
    id: string;
    title: string;
    project: { key: string };
    dueDate: string;
    dueTime: string | null;
    overdue: boolean;
  }[];
  suggestions: { title: string; reason: string; date: string }[];
  recentNotes: { path: string; title: string; changedAt: string }[] | null;
  pinnedNotes: { path: string; title: string }[] | null;
}

test('given two CLIs of a vault, when one adds due tasks and changes notes, then the other prints them in today’s dashboard after its sync (AF-04)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const today = dayFromToday(0);
  const yesterday = dayFromToday(-1);
  expect((await one.run(['project', 'create', '--kind', 'normal', 'Home', '--json'])).exitCode).toBe(0);
  for (const args of [
    ['Pay rent', '--due', today, '--due-time', '18:00'],
    ['Fix the tap', '--project', 'home', '--due', yesterday],
    ['Plan the trip', '--due', dayFromToday(1)],
  ]) {
    expect((await one.run(['task', 'create', ...args, '--json'])).exitCode).toBe(0);
  }
  for (const name of ['Shopping', 'Plan', 'Journal']) {
    expect((await one.run(['note', 'create', name, '--json'])).exitCode).toBe(0);
  }
  expect((await one.run(['note', 'edit', 'Shopping', '--stdin', '--json'], 'Milk and bread')).exitCode).toBe(0);
  expect((await one.run(['note', 'pin', 'Plan', '--json'])).exitCode).toBe(0);

  // Act
  const text = await two.run(['today']);
  const json = await two.run(['today', '--json']);

  // Assert
  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain('Due today and overdue:');
  const dueLines = text.stdout.split('\n').filter((line) => line.endsWith('Fix the tap') || line.endsWith('Pay rent'));
  expect(dueLines).toHaveLength(2);
  expect(dueLines[0]).toMatch(new RegExp(`overdue\\s+${yesterday}\\s+home\\s+Fix the tap$`, 'u'));
  expect(dueLines[1]).toMatch(new RegExp(`${today} 18:00\\s+inbox\\s+Pay rent$`, 'u'));
  const [duePart, suggestionsPart] = text.stdout.split('Suggestions');
  expect(duePart).not.toContain('Plan the trip');
  expect(suggestionsPart).toMatch(new RegExp(`due ${dayFromToday(1)}\\s+inbox\\s+Plan the trip$`, 'mu'));
  expect(text.stderr).not.toMatch(/Pay rent|Fix the tap|Shopping|Journal/u);
  expect(json.exitCode).toBe(0);
  const report = JSON.parse(json.stdout) as TodayJson;
  expect(Object.keys(report).sort()).toEqual([
    'date',
    'due',
    'focus',
    'milestones',
    'outOfDate',
    'pinnedNotes',
    'planned',
    'recentNotes',
    'suggestions',
  ]);
  expect(report.date).toBe(today);
  expect(report.due.map((task) => [task.title, task.project.key, task.dueDate, task.dueTime, task.overdue])).toEqual([
    ['Fix the tap', 'home', yesterday, null, true],
    ['Pay rent', 'inbox', today, '18:00', false],
  ]);
  expect(report.suggestions.map((task) => [task.title, task.reason, task.date])).toEqual([
    ['Plan the trip', 'due', dayFromToday(1)],
  ]);
  expect(report.recentNotes?.map((note) => note.path)).toEqual(['Shopping.md', 'Journal.md']);
  expect(report.pinnedNotes?.map((note) => note.path)).toEqual(['Plan.md']);
});

test('given a CLI holding an agent device keys, when it prints today’s dashboard, then every key is there, the notes null, and it exits 0 (§7)', async () => {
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
  const text = await agent.run(['today']);
  const json = await agent.run(['today', '--json']);

  // Assert
  expect(text.exitCode).toBe(0);
  expect(text.stdout).toContain('Notes are not available on an agent device.');
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout)).toEqual({
    date: dayFromToday(0),
    due: [],
    planned: [],
    suggestions: [],
    recentNotes: null,
    pinnedNotes: null,
    focus: null,
    milestones: [],
    outOfDate: false,
  });
});
