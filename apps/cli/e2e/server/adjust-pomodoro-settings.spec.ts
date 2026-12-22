import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-49 through the built executable: one CLI shows the vault's Pomodoro settings, 25, 5 and 15 minutes and 4 sessions
// (step 1), with a focus session running; it changes the focus length and the short break (step 2): the session on keeps
// its end (AF-02), and the other CLI shows the new settings after its sync and starts its next session for the new
// length. A value out of its range, or not a whole number, is refused, exit 2, and nothing changes (AF-01). A change made
// offline waits, and reaches the other CLI after the next sync. A CLI holding an agent device's keys is refused, exit 8
// (§7). Nothing here depends on the hour it runs at: no session is run to its end.

const PASSPHRASE = 'a long and quiet river at night';
const PASSWORD = 'correct horse battery';
const AGENT_KEYS_SECRET = 'mosaic.agent-keys';
/** A loopback port nothing listens on: the server cannot be reached. */
const UNREACHABLE = 'http://127.0.0.1:9';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/**
 * A CLI of `email`'s account, signed in and holding the vault's keys unless `unlocked` is false; `offline` runs it with
 * the server unreachable.
 */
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
  return {
    home,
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
}

const sessionOf = (stdout: string) => (JSON.parse(stdout) as { session: Session | null }).session;

const settingsOf = (stdout: string) => (JSON.parse(stdout) as { settings: Record<string, number> }).settings;

/** How long a session runs, in minutes, from its start to its end. */
const minutesOf = (session: Session | null) =>
  (Date.parse(session?.endsAt ?? '') - Date.parse(session?.startedAt ?? '')) / 60_000;

/** The error of a failed run: the last JSON line on stderr. */
const errorOf = (stderr: string) =>
  (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error?: { code: string; message: string } }).error;

test('given two CLIs, when one changes the Pomodoro settings, then the session on keeps its end and the other CLI’s next session takes them; values out of range are refused; a change made offline arrives after a sync (main flow, AF-01, AF-02)', async () => {
  // Arrange: a focus session running on the first.
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const one = await cliOf(email);
  const two = await cliOf(email);
  const running = sessionOf((await one.run(['focus', 'start', '--json'])).stdout);

  // Act: the settings as they are (step 1).
  const shown = await one.run(['focus', 'settings']);

  // Assert
  expect(shown.exitCode).toBe(0);
  expect(shown.stdout).toBe(
    'Focus: 25 minutes.\nShort break: 5 minutes.\nLong break: 15 minutes, after 4 focus sessions.\n',
  );
  expect(minutesOf(running)).toBe(25);

  // Act: values out of range, or not whole numbers (AF-01).
  const refused = [];
  for (const given of [
    ['--focus', '0'],
    ['--focus', '241'],
    ['--short-break', '7.5'],
    ['--long-break', '121'],
    ['--sessions', '13'],
  ]) {
    refused.push(await one.run(['focus', 'settings', ...given, '--json']));
  }

  // Assert: each refused, exit 2, saying why; nothing changed.
  for (const each of refused) {
    expect(each.exitCode).toBe(2);
    expect(errorOf(each.stderr)).toMatchObject({ code: 'pomodoro-settings-invalid' });
  }
  expect(errorOf(refused[0]?.stderr ?? '')?.message).toBe(
    'The focus length must be a whole number of minutes, from 1 to 240.',
  );
  expect(settingsOf((await one.run(['focus', 'settings', '--json'])).stdout)).toEqual({
    focusMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    sessionsBeforeLongBreak: 4,
  });

  // Act: the focus length and the short break change (step 2).
  const changed = await one.run(['focus', 'settings', '--focus', '50', '--short-break', '10', '--json']);

  // Assert: saved and uploaded; the session on keeps its end (AF-02).
  expect(changed.exitCode).toBe(0);
  expect(JSON.parse(changed.stdout)).toEqual({
    settings: { focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 15, sessionsBeforeLongBreak: 4 },
    changed: ['focusMinutes', 'shortBreakMinutes'],
    synced: true,
  });
  expect(sessionOf((await one.run(['focus', '--json'])).stdout)).toMatchObject({
    id: running?.id,
    state: 'running',
    endsAt: running?.endsAt,
  });

  // Act: the second CLI reads them after its sync, and starts its next session (postcondition).
  const theirs = await two.run(['focus', 'settings', '--json']);
  const next = await two.run(['focus', 'start', '--yes', '--json']);

  // Assert
  expect(settingsOf(theirs.stdout)).toMatchObject({ focusMinutes: 50, shortBreakMinutes: 10 });
  expect(next.exitCode).toBe(0);
  expect(minutesOf(sessionOf(next.stdout))).toBe(50);

  // Act: the second, offline, sets 2 sessions before a long break; the first reads before and after its next sync.
  const offline = await two.offline(['focus', 'settings', '--sessions', '2', '--json']);
  const beforeSync = await one.run(['focus', 'settings', '--json']);
  const synced = await two.run(['sync']);
  const afterSync = await one.run(['focus', 'settings', '--json']);

  // Assert
  expect(offline.exitCode).toBe(0);
  expect(JSON.parse(offline.stdout)).toMatchObject({ changed: ['sessionsBeforeLongBreak'], synced: false });
  expect(settingsOf(beforeSync.stdout).sessionsBeforeLongBreak).toBe(4);
  expect(synced.exitCode).toBe(0);
  expect(settingsOf(afterSync.stdout)).toEqual({
    focusMinutes: 50,
    shortBreakMinutes: 10,
    longBreakMinutes: 15,
    sessionsBeforeLongBreak: 2,
  });
});

test('given a CLI holding an agent device keys, when it shows or changes the Pomodoro settings, then it is refused, exit 8 (§7)', async () => {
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
  const shown = await agent.run(['focus', 'settings', '--json']);
  const changed = await agent.run(['focus', 'settings', '--focus', '50', '--json']);

  // Assert
  for (const result of [shown, changed]) {
    expect(result.exitCode).toBe(8);
    expect(result.stdout).toBe('');
    expect(errorOf(result.stderr)).toMatchObject({
      code: 'agent-device-refused',
      message: 'An agent device cannot use Pomodoro. Use a full device.',
    });
  }
});
