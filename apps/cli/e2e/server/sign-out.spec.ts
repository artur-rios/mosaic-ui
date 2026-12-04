import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { protectedStatus } from '../../../app/e2e/support/device-session';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-06 through the built executable: the CLI signs out, the server ends its device session, and its session and
// keys leave the key file (there is no keychain in CI's container). Tokens are read from the key file only to be sent
// to the server, and compared by status, never printed.

const PASSWORD = 'correct horse battery';
const SESSION_SECRET = 'mosaic.device-session';
const KEYS_SECRET = 'mosaic.device-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, serverUrl = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: serverUrl };
}

async function signedIn() {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', `known.${randomUUID()}@example.com`, '--password-stdin'],
    home,
    { env, input: PASSWORD },
  );
  expect(signIn.exitCode).toBe(0);
  return { home, env, keyFile: join(home, 'data', 'keys.json') };
}

async function secretsIn(keyFile: string): Promise<Record<string, string>> {
  return (JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> }).secrets;
}

async function accessTokenIn(keyFile: string): Promise<string> {
  const session = (await secretsIn(keyFile))[SESSION_SECRET] ?? '{}';
  return (JSON.parse(session) as { accessToken?: string }).accessToken ?? '';
}

test('given a signed-in CLI, when it signs out with --json, then the server ends its session and its session and keys leave the key file', async () => {
  // Arrange
  const { home, env, keyFile } = await signedIn();
  const beforeSignOut = await readFile(keyFile);
  const accessToken = await accessTokenIn(keyFile);
  expect(await protectedStatus(accessToken)).toBe(200);

  // Act
  const result = await mosaic(['sign-out', '--json', '--no-input'], home, { env });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ signedOut: true, serverSession: 'ended' });
  const secrets = await secretsIn(keyFile);
  expect(Object.keys(secrets)).not.toContain(SESSION_SECRET);
  expect(Object.keys(secrets)).not.toContain(KEYS_SECRET);
  // The access token has not expired, yet the server no longer accepts it; nor the renewal token.
  expect(await protectedStatus(accessToken)).toBe(401);
  await writeFile(keyFile, beforeSignOut);
  const renew = await mosaic(['session', 'renew', '--json'], home, { env });
  expect(renew.exitCode).toBe(7);
  expect(JSON.parse(renew.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({ error: { code: 'session-ended' } });
});

test('given a CLI whose server cannot be reached, when it signs out, then its secrets are removed and the session is left to expire (AF-02)', async () => {
  // Arrange
  const { home, keyFile } = await signedIn();
  const accessToken = await accessTokenIn(keyFile);
  // A loopback port nothing listens on: the connection is refused.
  const offline = environment(home, 'http://127.0.0.1:9');

  // Act
  const result = await mosaic(['sign-out', '--json', '--no-input'], home, { env: offline });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ signedOut: true, serverSession: 'not-ended' });
  expect(Object.keys(await secretsIn(keyFile))).not.toContain(SESSION_SECRET);
  expect(await protectedStatus(accessToken)).toBe(200);
});

test('given a CLI that never signed in, when it signs out, then it says there was no session and exits 0', async () => {
  // Arrange
  const home = await folders.make();

  // Act
  const result = await mosaic(['sign-out', '--json', '--no-input'], home, { env: environment(home) });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ signedOut: true, serverSession: 'none' });
});
