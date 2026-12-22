import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { POMODORO_SESSION_KIND, writeSessionRecord } from '../../../../packages/core/src/pomodoro/session-records';
import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-47 through the built executable. Another device started a focus session for a task estimated at two sessions, which
// ended an hour ago while no device ran (AF-01): two CLIs opened at once both mark it completed, the same record, and it
// counts once toward the task (step 3), which `mosaic task show` gives beside the estimate; `mosaic focus` says the
// count and offers a short break (step 4). One CLI starts it with `mosaic focus break`, which the other shows; starting
// another break there with the first on is refused without --yes, exit 2 (FR-PO-05), and --long with --short is refused,
// exit 2. The CLI never notifies.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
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
  return { run: (args: string[]) => mosaic([...args, '--no-input'], home, { env }) };
}

interface Session {
  id: string;
  kind: string;
  state: string;
  startedAt: string;
  endsAt: string;
}

interface Focus {
  session: Session | null;
  completed: Session[];
  offer: { next: string; minutes: number; after: Session; count: { done: number; estimate: number | null } | null };
}

/** The error of a failed run: the last JSON line on stderr. */
const errorOf = (stderr: string) =>
  (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error?: { code: string } }).error;

test('given a session ended while no device ran, when two CLIs open at once, then both complete it alike, it counts once, and the break offered starts on one and shows on the other (AF-01, steps 2 to 4)', async () => {
  // Arrange: a task estimated at two sessions, and a session for it that another device started 85 minutes ago.
  const email = `known.${randomUUID()}@example.com`;
  const other = await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const created = await one.run(['task', 'create', 'Write the report', '--estimate', '2', '--json']);
  expect(created.exitCode).toBe(0);
  const task = (JSON.parse(created.stdout) as { task: { id: string } }).task;
  await other.sync();
  const startedAt = Date.now() - 85 * 60_000;
  const sessionId = randomUUID();
  await other.save({
    itemId: sessionId,
    kind: POMODORO_SESSION_KIND,
    name: POMODORO_SESSION_KIND,
    body: writeSessionRecord(
      {
        kind: 'focus',
        workItemId: task.id,
        startedAt,
        endsAt: startedAt + 25 * 60_000,
        pausedAt: null,
        state: 'running',
        deviceId: null,
        supersededBy: null,
        lengthMs: 25 * 60_000,
      },
      startedAt,
    ),
  });
  expect((await other.sync()).state.status).toBe('synced');

  // Act: both CLIs open at once (AF-01), then each reads again.
  const [first, second] = await Promise.all([one.run(['focus', '--json']), two.run(['focus', '--json'])]);
  const onOne = await one.run(['focus', '--json']);
  const onTwo = await two.run(['focus']);
  const shown = await two.run(['task', 'show', task.id, '--json']);
  const shownText = await one.run(['task', 'show', task.id]);

  // Assert: completed, by one or both, never left running; counted once, with a short break offered (steps 3 and 4).
  expect([first.exitCode, second.exitCode]).toEqual([0, 0]);
  const completedBy = [first, second].flatMap(({ stdout }) =>
    (JSON.parse(stdout) as Focus).completed.map(({ id }) => id),
  );
  expect(completedBy.length).toBeGreaterThan(0);
  expect(new Set(completedBy)).toEqual(new Set([sessionId]));
  const focus = JSON.parse(onOne.stdout) as Focus;
  expect(focus).toMatchObject({
    session: null,
    completed: [],
    offer: {
      next: 'short-break',
      minutes: 5,
      after: { id: sessionId, state: 'completed' },
      count: { done: 1, estimate: 2 },
    },
  });
  expect(onTwo.stdout).toContain('“Write the report”: 1 of 2 sessions.\n');
  expect(onTwo.stdout).toContain('Next: a 5-minute short break. Start it with `mosaic focus break`.');
  expect(JSON.parse(shown.stdout)).toMatchObject({ task: { id: task.id, estimate: 2 }, focusSessions: 1 });
  expect(shownText.stdout).toContain('Estimate 1 of 2 sessions');

  // Act: the first starts the break offered (step 4); the second shows it, and cannot start another without --yes.
  const started = await one.run(['focus', 'break', '--json']);
  const onTwoAfter = await two.run(['focus', '--json']);
  const refused = await two.run(['focus', 'break', '--long', '--json']);
  const both = await two.run(['focus', 'break', '--long', '--short', '--json']);

  // Assert
  expect(started.exitCode).toBe(0);
  const pause = (JSON.parse(started.stdout) as { session: Session; synced: boolean }).session;
  expect(JSON.parse(started.stdout)).toMatchObject({
    session: { kind: 'short-break', state: 'running' },
    synced: true,
  });
  expect(Date.parse(pause.endsAt) - Date.parse(pause.startedAt)).toBe(5 * 60_000);
  expect(JSON.parse(onTwoAfter.stdout)).toMatchObject({ session: { id: pause.id, kind: 'short-break' }, offer: null });
  expect(refused.exitCode).toBe(2);
  expect(errorOf(refused.stderr)).toMatchObject({ code: 'usage' });
  expect(both.exitCode).toBe(2);
  expect(errorOf(both.stderr)).toMatchObject({ code: 'usage' });
  expect(JSON.parse((await one.run(['focus', '--json'])).stdout)).toMatchObject({ session: { id: pause.id } });
});
