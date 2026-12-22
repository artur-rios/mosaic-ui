import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import {
  POMODORO_SESSION_KIND,
  writeSessionRecord,
  type SessionRecord,
} from '../../../../packages/core/src/pomodoro/session-records';
import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-48 through the built executable. Another device completed focus sessions in the week of Monday 2 November 2026: two
// for a task of the project Home, one of them paused for 10 minutes on the way, one for a task of the Inbox, one on its
// own, and a stopped one and a break, which never count. The CLI deletes the Home task to the Trash, and the Inbox task
// for good. `mosaic focus history --from --to` sums the week per day, per project and per task, with the total (steps 1
// and 2): the task in the Trash keeps its title and project, marked so, and the one deleted for good is "deleted work
// item" (AF-02); --json answers the same. This week, with nothing in it, says so (AF-01). A CLI holding an agent device's
// keys is refused, exit 8 (§7).

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
const MINUTE = 60_000;
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of `email`'s account, signed in, holding the vault's keys unless `unlocked` is false. */
async function cliOf(email: string, unlocked = true) {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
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
  return { home, run: (args: string[]) => mosaic([...args, '--no-input'], home, { env }) };
}

/** An instant on this computer's clock, the one the CLI reads its days by: `at(2, 10, 30)` is 2 November, 10:30. */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();

/** A session another device made: a focus session of 25 minutes that ran to its end, unless said otherwise. */
function sessionEnding(endsAt: number, given: Partial<SessionRecord> = {}): SessionRecord {
  return {
    kind: 'focus',
    workItemId: null,
    startedAt: endsAt - 25 * MINUTE,
    endsAt,
    pausedAt: null,
    state: 'completed',
    deviceId: null,
    supersededBy: null,
    lengthMs: 25 * MINUTE,
    ...given,
  };
}

interface History {
  period: { kind: string; from: string; to: string };
  totalSeconds: number;
  sessions: number;
  days: { date: string; focusSeconds: number; sessions: number }[];
  projects: { project: { name: string } | null; focusSeconds: number; sessions: number }[];
  workItems: { kind: string; title: string | null; inTrash: boolean; focusSeconds: number; sessions: number }[];
}

test('given focus sessions another device completed in a week, a task since in the Trash and one deleted for good, when the CLI reviews that week, then it sums it per day, project and task (main flow, AF-02); this week says it has none (AF-01)', async () => {
  // Arrange: two tasks, one in Home and one in the Inbox, and the other device's sessions for them.
  const email = `known.${randomUUID()}@example.com`;
  const other = await syncingDevice(email, PASSPHRASE, 'create');
  const cli = await cliOf(email);
  expect((await cli.run(['project', 'create', '--kind', 'normal', 'Home', '--key', 'home'])).exitCode).toBe(0);
  const created = await cli.run(['task', 'create', 'Write the report', '--project', 'home', '--json']);
  const report = (JSON.parse(created.stdout) as { task: { id: string } }).task;
  const call = (
    JSON.parse((await cli.run(['task', 'create', 'Call the bank', '--json'])).stdout) as {
      task: { id: string };
    }
  ).task;
  await other.sync();
  const sessions = [
    sessionEnding(at(2, 10), { workItemId: report.id }),
    sessionEnding(at(2, 11, 35), { workItemId: report.id, startedAt: at(2, 11) }),
    sessionEnding(at(4, 9), { workItemId: call.id }),
    sessionEnding(at(4, 15)),
    sessionEnding(at(5, 9), { workItemId: report.id, state: 'stopped' }),
    sessionEnding(at(5, 10), { kind: 'short-break', lengthMs: 5 * MINUTE }),
    sessionEnding(at(9, 10)),
  ];
  for (const record of sessions) {
    await other.save({
      itemId: randomUUID(),
      kind: POMODORO_SESSION_KIND,
      name: POMODORO_SESSION_KIND,
      body: writeSessionRecord(record, record.startedAt),
    });
  }
  expect((await other.sync()).state.status).toBe('synced');
  expect((await cli.run(['task', 'delete', report.id])).exitCode).toBe(0);
  expect((await cli.run(['task', 'delete', call.id])).exitCode).toBe(0);
  expect((await cli.run(['trash', 'delete', call.id, '--yes'])).exitCode).toBe(0);

  // Act
  const json = await cli.run(['focus', 'history', '--from', '2026-11-02', '--to', '2026-11-08', '--json']);
  const text = await cli.run(['focus', 'history', '--from', '2026-11-02', '--to', '2026-11-08']);
  const thisWeek = await cli.run(['focus', 'history']);

  // Assert: 25 minutes each, the paused one too; the stopped one, the break and the one of the next week left out.
  expect([json.exitCode, text.exitCode, thisWeek.exitCode]).toEqual([0, 0, 0]);
  const history = JSON.parse(json.stdout) as History;
  expect(history).toMatchObject({
    period: { kind: 'range', from: '2026-11-02', to: '2026-11-08' },
    totalSeconds: 100 * 60,
    sessions: 4,
    days: [
      { date: '2026-11-02', focusSeconds: 50 * 60, sessions: 2 },
      { date: '2026-11-04', focusSeconds: 50 * 60, sessions: 2 },
    ],
    projects: [
      { project: { name: 'Home' }, focusSeconds: 50 * 60, sessions: 2 },
      { project: null, focusSeconds: 50 * 60, sessions: 2 },
    ],
    workItems: [
      { kind: 'task', title: 'Write the report', inTrash: true, focusSeconds: 50 * 60, sessions: 2 },
      { kind: 'deleted', title: null, focusSeconds: 25 * 60, sessions: 1 },
      { kind: 'none', title: null, focusSeconds: 25 * 60, sessions: 1 },
    ],
  });
  expect(text.stdout).toBe(
    [
      'Focus from Monday, November 2, 2026 to Sunday, November 8, 2026: 1 h 40 min in 4 sessions.',
      '',
      'By day:',
      '  Mon, Nov 2: 50 min, 2 sessions',
      '  Wed, Nov 4: 50 min, 2 sessions',
      '',
      'By project:',
      '  Home: 50 min, 2 sessions',
      '  No project: 50 min, 2 sessions',
      '',
      'By work item:',
      '  “Write the report” (Home, in the Trash): 50 min, 2 sessions',
      '  Deleted work item: 25 min, 1 session',
      '  No work item: 25 min, 1 session',
      '',
    ].join('\n'),
  );
  expect(thisWeek.stdout).toMatch(/^No completed focus sessions from Monday, .+ to Sunday, .+\.\n$/u);
});

test('given a CLI holding an agent device keys, when it reviews the focus history, then it is refused, exit 8 (§7)', async () => {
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
  const result = await agent.run(['focus', 'history', '--json']);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stdout).toBe('');
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}')).toMatchObject({
    error: { code: 'agent-device-refused', message: 'An agent device cannot use Pomodoro. Use a full device.' },
  });
});
