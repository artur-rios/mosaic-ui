import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-05 through the built executable: the CLI renews its device session with the renewal token kept with its keys,
// and the server ends a session whose used renewal token comes back. There is no keychain in CI's container, so
// the session is in the opted-in key file, which a journey copies to present an old renewal token again.

const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

async function signedIn() {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  const signIn = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', `known.${randomUUID()}@example.com`, '--password-stdin'],
    home,
    { env, input: PASSWORD },
  );
  expect(signIn.exitCode).toBe(0);
  return { home, env, keyFile: join(home, 'data', 'keys.json') };
}

function lastError(stderr: string): unknown {
  return JSON.parse(stderr.trim().split('\n').at(-1) ?? '');
}

test('given a signed-in CLI, when it renews its session with --json, then it reports the new expiries without a token and renews again with the new token', async () => {
  // Arrange
  const { home, env } = await signedIn();

  // Act
  const first = await mosaic(['session', 'renew', '--json'], home, { env });
  const second = await mosaic(['session', 'renew', '--json'], home, { env });

  // Assert
  expect(first.exitCode).toBe(0);
  const report = JSON.parse(first.stdout) as Record<string, string>;
  expect(Object.keys(report).sort()).toEqual([
    'accessTokenExpiresAt',
    'accountId',
    'deviceId',
    'renewalTokenExpiresAt',
  ]);
  expect(Date.parse(report.accessTokenExpiresAt ?? '')).toBeGreaterThan(Date.now());
  expect(second.exitCode).toBe(0);
});

test('given a renewal token the CLI already used, when it is presented again, then the session ends and the CLI says to sign in again (AF-01)', async () => {
  // Arrange
  const { home, env, keyFile } = await signedIn();
  const beforeRenewal = await readFile(keyFile);
  expect((await mosaic(['session', 'renew', '--json'], home, { env })).exitCode).toBe(0);
  const afterRenewal = await readFile(keyFile);
  await writeFile(keyFile, beforeRenewal);

  // Act
  const reuse = await mosaic(['session', 'renew', '--json'], home, { env });

  // Assert
  expect(reuse.exitCode).toBe(7);
  expect(lastError(reuse.stderr)).toEqual({
    error: { code: 'session-ended', message: "This device's session has ended. Sign in again." },
  });
  // The session ended for whoever held the newer token too.
  await writeFile(keyFile, afterRenewal);
  const holder = await mosaic(['session', 'renew', '--json'], home, { env });
  expect(holder.exitCode).toBe(7);
  // The ended session was removed: the CLI is no longer signed in.
  const after = await mosaic(['session', 'renew', '--json'], home, { env });
  expect(lastError(after.stderr)).toMatchObject({ error: { code: 'not-signed-in' } });
});

test('given a CLI never set up, when it renews, then it says to run mosaic init first and exits 9 (UC-54)', async () => {
  // Arrange
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };

  // Act
  const result = await mosaic(['session', 'renew', '--json'], home, { env });

  // Assert
  expect(result.exitCode).toBe(9);
  expect(lastError(result.stderr)).toEqual({
    error: {
      code: 'no-vault',
      message: 'There is no vault on this computer yet: run `mosaic init` to choose where to keep the data.',
    },
  });
});

test('given a CLI that keeps the server but never signed in, when it renews, then it says to sign in first and exits 7', async () => {
  // Arrange
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  const init = await mosaic(['init', '--keep', 'server', '--json', '--no-input'], home, { env });
  expect(init.exitCode).toBe(0);

  // Act
  const result = await mosaic(['session', 'renew', '--json'], home, { env });

  // Assert
  expect(result.exitCode).toBe(7);
  expect(lastError(result.stderr)).toEqual({
    error: { code: 'not-signed-in', message: 'This device is not signed in. Sign in first.' },
  });
});
