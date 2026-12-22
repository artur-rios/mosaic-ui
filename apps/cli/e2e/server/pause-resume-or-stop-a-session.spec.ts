import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-46 through the built executable: one CLI starts a focus session and pauses it (step 1); the other shows it paused
// with the same time left after its sync (step 4) and resumes it (step 2), which the first then shows running to its new
// end; resuming it again there, running, is refused, exit 2. The second then stops it offline (step 3, AF-02): the first
// still shows it running until the second's next sync uploads the stop, then none on; with none on, a stop is refused,
// exit 2.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
/** A loopback port nothing listens on: the server cannot be reached. */
const UNREACHABLE = 'http://127.0.0.1:9';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI of `email`'s account, signed in and holding the vault's keys; `offline` runs it with the server unreachable. */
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
  return {
    run: (args: string[]) => mosaic([...args, '--no-input'], home, { env }),
    offline: (args: string[]) =>
      mosaic([...args, '--no-input'], home, { env: { ...env, MOSAIC_CLI_SERVER_URL: UNREACHABLE } }),
  };
}

interface Session {
  id: string;
  state: string;
  endsAt: string;
  pausedAt: string | null;
  remainingSeconds: number;
}

const sessionOf = (stdout: string) => (JSON.parse(stdout) as { session: Session | null }).session;

/** The error of a failed run: the last JSON line on stderr. */
const errorOf = (stderr: string) =>
  (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error?: { code: string } }).error;

test('given two CLIs, when one pauses a session and the other resumes it, then both show each change; stopped offline, it stops for both once synced', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const started = sessionOf((await one.run(['focus', 'start', '--json'])).stdout);

  // Act: the first pauses it (step 1); the second shows it after its sync (step 4).
  const paused = await one.run(['focus', 'pause', '--json']);
  const shownPaused = await two.run(['focus', '--json']);

  // Assert
  expect(paused.exitCode).toBe(0);
  expect(JSON.parse(paused.stdout)).toMatchObject({ session: { id: started?.id, state: 'paused' }, synced: true });
  const pausedSession = sessionOf(paused.stdout);
  expect(sessionOf(shownPaused.stdout)).toMatchObject({
    id: started?.id,
    state: 'paused',
    pausedAt: pausedSession?.pausedAt,
    remainingSeconds: pausedSession?.remainingSeconds,
  });

  // Act: the second resumes it (step 2); the first shows it, and cannot resume it again.
  const resumed = await two.run(['focus', 'resume', '--json']);
  const shownRunning = await one.run(['focus', '--json']);
  const resumedAgain = await one.run(['focus', 'resume', '--json']);

  // Assert
  expect(resumed.exitCode).toBe(0);
  const running = sessionOf(resumed.stdout);
  expect(running).toMatchObject({ state: 'running', pausedAt: null });
  expect(Date.parse(running?.endsAt ?? '')).toBeGreaterThan(Date.parse(started?.endsAt ?? ''));
  expect(sessionOf(shownRunning.stdout)).toMatchObject({ state: 'running', endsAt: running?.endsAt });
  expect(resumedAgain.exitCode).toBe(2);
  expect(errorOf(resumedAgain.stderr)).toMatchObject({ code: 'pomodoro-session-not-paused' });

  // Act: the second stops it offline (step 3, AF-02); the first reads before and after the second's next sync.
  const stopped = await two.offline(['focus', 'stop', '--json']);
  const beforeSync = await one.run(['focus', '--json']);
  const synced = await two.run(['sync']);
  const afterSync = await one.run(['focus', '--json']);
  const stopAgain = await one.run(['focus', 'stop', '--json']);

  // Assert
  expect(stopped.exitCode).toBe(0);
  expect(JSON.parse(stopped.stdout)).toMatchObject({ session: { state: 'stopped' }, synced: false });
  expect(sessionOf(beforeSync.stdout)).toMatchObject({ id: started?.id, state: 'running' });
  expect(synced.exitCode).toBe(0);
  expect(sessionOf(afterSync.stdout)).toBeNull();
  expect(stopAgain.exitCode).toBe(2);
  expect(errorOf(stopAgain.stderr)).toMatchObject({ code: 'pomodoro-session-not-on' });
});
