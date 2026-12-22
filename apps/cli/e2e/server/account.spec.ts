import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-07 through the built executable: the CLI signs in with a password, mosaic-api copies the identity's name and
// email from the fake Heimdall, and `mosaic account` reports them with the creation date and the storage against the
// end-to-end server's self-hosted quota (5 GiB, no payments: no plan). Offline, it reports the details it kept and
// warns that they may be out of date (AF-01). No token is ever printed: the output is checked for the stored ones.

const PASSWORD = 'correct horse battery';
const SESSION_SECRET = 'mosaic.device-session';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, serverUrl = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: serverUrl };
}

async function signedIn() {
  const home = await folders.make();
  const env = environment(home);
  const email = `known.${randomUUID()}@example.com`;
  const signIn = await mosaic(['sign-in', '--json', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  return { home, env, email, keyFile: join(home, 'data', 'keys.json') };
}

/** The stored session's tokens, to check the output holds neither. */
async function tokensIn(keyFile: string): Promise<string[]> {
  const secrets = (JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> }).secrets;
  const session = JSON.parse(secrets[SESSION_SECRET] ?? '{}') as { accessToken?: string; renewalToken?: string };
  return [session.accessToken ?? '', session.renewalToken ?? ''].filter((token) => token !== '');
}

function holdsNone(output: string, tokens: string[]): boolean {
  return tokens.every((token) => !output.includes(token));
}

test('given a signed-in CLI, when it reads the account with --json, then it reports the name, email, creation date and storage (main flow)', async () => {
  // Arrange
  const { home, env, email, keyFile } = await signedIn();

  // Act
  const result = await mosaic(['account', '--json'], home, { env });

  // Assert
  expect(result.exitCode).toBe(0);
  const report = JSON.parse(result.stdout) as Record<string, unknown>;
  expect(report).toMatchObject({
    name: 'Ada Lovelace',
    email,
    plan: null,
    storage: { storedBytes: 0, quotaBytes: 5368709120, itemBytes: 2097152 },
    current: true,
  });
  expect(Math.abs(Date.parse(String(report.createdAt)) - Date.now())).toBeLessThan(10 * 60_000);
  // Only the key file's warning (there is no keychain in CI's container): the details are current.
  expect(result.stderr).not.toContain('account-out-of-date');
  expect(holdsNone(result.stdout + result.stderr, await tokensIn(keyFile))).toBe(true);
});

test('given a signed-in CLI, when it reads the account as text, then it shows the details line by line', async () => {
  // Arrange
  const { home, env, email } = await signedIn();

  // Act
  const result = await mosaic(['account'], home, { env });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain('Name:     Ada Lovelace');
  expect(result.stdout).toContain(`Email:    ${email}`);
  expect(result.stdout).toContain('Storage:  0 B of 5 GB stored');
  expect(result.stdout).not.toContain('Plan:');
});

test('given details read before, when the server cannot be reached, then it reports them and warns they may be out of date (AF-01)', async () => {
  // Arrange
  const { home, env, email, keyFile } = await signedIn();
  expect((await mosaic(['account', '--json'], home, { env })).exitCode).toBe(0);
  // A loopback port nothing listens on: the connection is refused.
  const offline = environment(home, 'http://127.0.0.1:9');

  // Act
  const result = await mosaic(['account', '--json'], home, { env: offline });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ name: 'Ada Lovelace', email, current: false });
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({
    warning: { code: 'account-out-of-date' },
  });
  expect(holdsNone(result.stdout + result.stderr, await tokensIn(keyFile))).toBe(true);
});

test('given details read before, when the CLI signs out and is offline, then nothing of the account is reported', async () => {
  // Arrange
  const { home, env } = await signedIn();
  expect((await mosaic(['account', '--json'], home, { env })).exitCode).toBe(0);
  expect((await mosaic(['sign-out', '--json', '--no-input'], home, { env })).exitCode).toBe(0);

  // Act
  const result = await mosaic(['account', '--json'], home, { env: environment(home, 'http://127.0.0.1:9') });

  // Assert
  expect(result.exitCode).toBe(7);
  expect(result.stdout).toBe('');
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({ error: { code: 'not-signed-in' } });
});
