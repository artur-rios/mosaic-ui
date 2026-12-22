import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-45 through the built executable: one CLI starts a focus session and the other shows it, with the same end, after
// its sync (step 3). Starting another with one on asks to confirm, and without a terminal or --yes fails, exit 2, and
// changes nothing (AF-01). Both CLIs then start a session offline (AF-02), each stopping the one on with --yes; once
// both sync, the later start is on everywhere, and the CLI whose session it stopped says so once (the owner's decision
// of 2026-12-10). `mosaic today` shows the session on.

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
  startedAt: string;
  endsAt: string;
  remainingSeconds: number;
}

const sessionOf = (stdout: string) => (JSON.parse(stdout) as { session: Session | null }).session;

/** The warnings and the error of a run, a JSON line each on stderr. */
const linesOf = (stderr: string) =>
  stderr
    .trim()
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { warning?: { code: string; message: string }; error?: { code: string } });

test('given two CLIs, when one starts a session, then the other shows it; another start asks first; two started offline settle on the later one, the stopped CLI saying why once', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);

  // Act: the first starts a session (main flow); the second shows it after its sync (step 3).
  const started = await one.run(['focus', 'start', '--json']);
  const shown = await two.run(['focus', '--json']);

  // Assert
  expect(started.exitCode).toBe(0);
  const first = sessionOf(started.stdout);
  expect(JSON.parse(started.stdout)).toMatchObject({ session: { state: 'running', kind: 'focus' }, synced: true });
  expect(first).not.toBeNull();
  expect(Date.parse(first?.endsAt ?? '') - Date.parse(first?.startedAt ?? '')).toBe(25 * 60_000);
  expect(sessionOf(shown.stdout)).toMatchObject({ id: first?.id, endsAt: first?.endsAt, startedHere: false });

  // Act: the second starts another without --yes and without a terminal (AF-01).
  const unconfirmed = await two.run(['focus', 'start', '--json']);
  const kept = await one.run(['focus', '--json']);

  // Assert
  expect(unconfirmed.exitCode).toBe(2);
  expect(linesOf(unconfirmed.stderr).at(-1)).toMatchObject({ error: { code: 'usage' } });
  expect(sessionOf(kept.stdout)?.id).toBe(first?.id);

  // Act: each starts one offline, stopping the one on (AF-02); the second's is the later.
  const offlineOne = await one.offline(['focus', 'start', '--yes', '--json']);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const offlineTwo = await two.offline(['focus', 'start', '--yes', '--json']);
  const twoSynced = await two.run(['focus', '--json']);
  const oneSynced = await one.run(['focus', '--json']);
  const oneAgain = await one.run(['focus', '--json']);
  const today = await one.run(['today', '--json']);

  // Assert: started offline, each waits to upload; once both synced, the second's is on for both.
  expect(offlineOne.exitCode).toBe(0);
  expect(JSON.parse(offlineOne.stdout)).toMatchObject({ synced: false });
  expect(offlineTwo.exitCode).toBe(0);
  const mine = (JSON.parse(offlineOne.stdout) as { session: Session }).session;
  const later = (JSON.parse(offlineTwo.stdout) as { session: Session }).session;
  expect(sessionOf(twoSynced.stdout)?.id).toBe(later.id);
  expect(sessionOf(oneSynced.stdout)).toMatchObject({ id: later.id, startedHere: false });
  const said = linesOf(oneSynced.stderr).filter(({ warning }) => warning?.code === 'focus-session-stopped');
  expect(said).toHaveLength(1);
  expect(said[0]?.warning?.message).toContain(
    `The focus session started here at ${mine.startedAt} was stopped: a session started later on `,
  );
  expect(linesOf(oneAgain.stderr).filter(({ warning }) => warning?.code === 'focus-session-stopped')).toEqual([]);
  expect(sessionOf(oneAgain.stdout)?.id).toBe(later.id);
  expect((JSON.parse(today.stdout) as { focus: Session | null }).focus).toMatchObject({ id: later.id });
});
