import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// The CLI's journeys against the containerized server (the Testing Specification, §8.3): the built executable,
// pointed at mosaic-api through the suite's loopback origin, with the fake Heimdall behind it
// (apps/app/e2e/support/fake-heimdall.mjs says which addresses make it answer what). Playwright runs them, since
// its global setup starts the server; `npm run build:cli` builds the executable first. There is no keychain in CI's
// container, so the keys and the session go to the opted-in key file.

const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

async function environment() {
  const home = await folders.make();
  return {
    home,
    env: { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN },
  };
}

test('given an identity of the scope, when the CLI signs in with --json, then it is a device of a new account (UC-02)', async () => {
  // Arrange
  const { home, env } = await environment();
  const email = `known.${randomUUID()}@example.com`;

  // Act
  const result = await mosaic(['sign-in', '--json', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: `${PASSWORD}\n`,
  });

  // Assert
  expect(result.exitCode).toBe(0);
  const report = JSON.parse(result.stdout) as Record<string, unknown>;
  expect(Object.keys(report).sort()).toEqual(['accountId', 'deviceId', 'hasVault']);
  expect(report.hasVault).toBe(false);
  expect(result.stdout).not.toContain(PASSWORD);
});

test('given two-factor authentication, when the CLI signs in with --code, then the challenge is answered on the same command (AF-01)', async () => {
  // Arrange
  const { home, env } = await environment();
  const email = `two-factor.${randomUUID()}@example.com`;

  // Act
  const result = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', email, '--password-stdin', '--code', '246810'],
    home,
    { env, input: PASSWORD },
  );

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ hasVault: false });
});

test('given a wrong password, when the CLI signs in, then it says so and exits 8 (AF-02)', async () => {
  // Arrange
  const { home, env } = await environment();

  // Act
  const result = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', `known.${randomUUID()}@example.com`, '--password-stdin'],
    home,
    { env, input: 'not the password' },
  );

  // Assert
  expect(result.exitCode).toBe(8);
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toEqual({
    error: { code: 'credentials-wrong', message: 'The email or password is wrong.' },
  });
});
