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

test('given two-factor authentication and no terminal, when the CLI signs in without a code, then the sign-in waits for it, a new code can be emailed, and a later command answers it (AF-01, UC-70)', async () => {
  // Arrange
  const { home, env } = await environment();
  const email = `two-factor.${randomUUID()}@example.com`;
  const run = (args: string[], input?: string) =>
    mosaic([...args, '--json', '--no-input'], home, { env, ...(input === undefined ? {} : { input }) });

  // Act
  const waiting = await run(['sign-in', '--email', email, '--password-stdin'], PASSWORD);
  const resent = await run(['sign-in', '--resend-code']);
  const answered = await run(['sign-in', '--code', '246810']);
  const again = await run(['sign-in', '--code', '246810']);

  // Assert
  expect(waiting.exitCode).toBe(2);
  expect(JSON.parse(waiting.stderr.trim().split('\n').pop() ?? '')).toMatchObject({
    error: { code: 'two-factor-code-needed', message: expect.stringContaining('mosaic sign-in --code') as unknown },
  });
  expect(resent.exitCode, resent.stderr).toBe(0);
  expect(JSON.parse(resent.stdout)).toEqual({ resent: true });
  expect(answered.exitCode, answered.stderr).toBe(0);
  expect(JSON.parse(answered.stdout)).toMatchObject({ hasVault: false });
  // The challenge is spent once answered: nothing waits any more.
  expect(again.exitCode).toBe(2);
  expect(again.stderr).toContain('No sign-in is waiting for a code');
  for (const result of [waiting, resent, answered, again]) {
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/challenge-[0-9a-f]{8}/u);
  }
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
