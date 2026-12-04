import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { protectedStatus } from '../../../app/e2e/support/device-session';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-08 through the built executable: the CLI closes its account with the password on standard input, the server
// deletes it, and the CLI's session and keys leave the key file (there is no keychain in CI's container). A second CLI
// of the same account finds its session ended on its next command and removes its own. Tokens are read from the key
// files only to be sent to the server, and compared by status, never printed.

const PASSWORD = 'correct horse battery';
const SESSION_SECRET = 'mosaic.device-session';
const KEYS_SECRET = 'mosaic.device-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, serverUrl = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: serverUrl };
}

async function signedIn(email: string) {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--json', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  return { home, env, keyFile: join(home, 'data', 'keys.json') };
}

async function secretsIn(keyFile: string): Promise<string[]> {
  return Object.keys((JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> }).secrets);
}

async function accessTokenIn(keyFile: string): Promise<string> {
  const { secrets } = JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> };
  return (JSON.parse(secrets[SESSION_SECRET] ?? '{}') as { accessToken?: string }).accessToken ?? '';
}

function lastError(stderr: string): unknown {
  return JSON.parse(stderr.trim().split('\n').at(-1) ?? '');
}

test('given two CLIs of one account, when one closes it with --yes and the password on standard input, then the account is gone and the other removes its secrets on its next command', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const closing = await signedIn(email);
  const other = await signedIn(email);
  const accessToken = await accessTokenIn(closing.keyFile);
  expect(await protectedStatus(accessToken)).toBe(200);

  // Act
  const result = await mosaic(['account', 'close', '--json', '--no-input', '--yes', '--password-stdin'], closing.home, {
    env: closing.env,
    input: PASSWORD,
  });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ closed: true });
  expect(await secretsIn(closing.keyFile)).not.toContain(SESSION_SECRET);
  expect(await secretsIn(closing.keyFile)).not.toContain(KEYS_SECRET);
  expect(await protectedStatus(accessToken)).toBe(401);
  // Step 5: the other CLI's next command finds the session ended, and its session and keys leave its key file.
  const account = await mosaic(['account', '--json'], other.home, { env: other.env });
  expect(account.exitCode).toBe(7);
  expect(lastError(account.stderr)).toMatchObject({ error: { code: 'session-ended' } });
  expect(await secretsIn(other.keyFile)).not.toContain(SESSION_SECRET);
  expect(await secretsIn(other.keyFile)).not.toContain(KEYS_SECRET);
});

test('given a wrong password, when account close runs, then it fails with exit 8 and deletes nothing (AF-01)', async () => {
  // Arrange
  const { home, env, keyFile } = await signedIn(`known.${randomUUID()}@example.com`);

  // Act
  const result = await mosaic(['account', 'close', '--json', '--no-input', '--yes', '--password-stdin'], home, {
    env,
    input: 'not the password',
  });

  // Assert
  expect(result.exitCode).toBe(8);
  expect(lastError(result.stderr)).toEqual({
    error: { code: 'reauthentication-failed', message: 'The password is wrong. Nothing was deleted.' },
  });
  expect(await secretsIn(keyFile)).toContain(SESSION_SECRET);
  expect(await protectedStatus(await accessTokenIn(keyFile))).toBe(200);
});

test('given two-factor authentication, when account close runs with --code, then the account is closed', async () => {
  // Arrange
  const home = await folders.make();
  const env = environment(home);
  const email = `two-factor.${randomUUID()}@example.com`;
  const signIn = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', email, '--password-stdin', '--code', '246810'],
    home,
    { env, input: PASSWORD },
  );
  expect(signIn.exitCode).toBe(0);

  // Act
  const result = await mosaic(
    ['account', 'close', '--json', '--no-input', '--yes', '--password-stdin', '--code', '246810'],
    home,
    { env, input: PASSWORD },
  );

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ closed: true });
});

test('given --no-input without --yes, when account close runs, then it fails naming --yes and deletes nothing (FR-CL-10)', async () => {
  // Arrange
  const { home, env, keyFile } = await signedIn(`known.${randomUUID()}@example.com`);

  // Act
  const result = await mosaic(['account', 'close', '--json', '--no-input', '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(lastError(result.stderr)).toMatchObject({ error: { code: 'usage' } });
  expect(await protectedStatus(await accessTokenIn(keyFile))).toBe(200);
});

test('given a CLI whose server cannot be reached, when account close runs, then it fails with exit 6 and keeps its secrets (AF-04)', async () => {
  // Arrange
  const { home, keyFile } = await signedIn(`known.${randomUUID()}@example.com`);
  // A loopback port nothing listens on: the connection is refused.
  const offline = environment(home, 'http://127.0.0.1:9');

  // Act
  const result = await mosaic(['account', 'close', '--json', '--no-input', '--yes', '--password-stdin'], home, {
    env: offline,
    input: PASSWORD,
  });

  // Assert
  expect(result.exitCode).toBe(6);
  expect(await secretsIn(keyFile)).toContain(SESSION_SECRET);
  expect(await secretsIn(keyFile)).toContain(KEYS_SECRET);
});
