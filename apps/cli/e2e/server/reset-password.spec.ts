import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { lastResetLink } from '../../../app/e2e/support/mailbox';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-04 from the CLI, against the containerized server (the Testing Specification, §8.3): the built executable asks
// for a reset link, then sets the new password with the link the fake Heimdall "mailed" (support/mailbox.ts), and
// the new password signs the CLI in. The server's owner asks with --owner, and their link is the same page's (UC-77).

const NEW_PASSWORD = 'a brand new password';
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

test('given a forgotten password, when the CLI asks for a link and sets the new password with it, then it says the passphrase did not change and the new password signs in (UC-04)', async () => {
  // Arrange
  const { home, env } = await environment();
  const email = `known.${randomUUID()}@example.com`;
  const requested = await mosaic(['forgot-password', '--json', '--no-input', '--email', email], home, { env });
  expect(requested.exitCode).toBe(0);
  expect(JSON.parse(requested.stdout)).toEqual({ requested: true });
  const link = await lastResetLink(email);

  // Act
  const result = await mosaic(['reset-password', '--json', '--no-input', '--token', link, '--password-stdin'], home, {
    env,
    input: `${NEW_PASSWORD}\n`,
  });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ passwordChanged: true, vaultPassphraseChanged: false });
  expect(result.stdout + result.stderr).not.toContain(NEW_PASSWORD);
  const signedIn = await mosaic(['sign-in', '--json', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: NEW_PASSWORD,
  });
  expect(signedIn.exitCode).toBe(0);
});

test("given the server's owner's forgotten password, when the CLI asks with --owner and sets the new password with the link, then the owner signs in with it (UC-77)", async () => {
  // Arrange
  const { home, env } = await environment();
  const email = `owner.${randomUUID()}@example.com`;
  const requested = await mosaic(['forgot-password', '--json', '--no-input', '--owner', '--email', email], home, {
    env,
  });
  expect(requested.exitCode).toBe(0);
  expect(JSON.parse(requested.stdout)).toEqual({ requested: true, owner: true });
  const link = await lastResetLink(email);

  // Act
  const result = await mosaic(['reset-password', '--json', '--no-input', '--token', link, '--password-stdin'], home, {
    env,
    input: NEW_PASSWORD,
  });

  // Assert
  expect(result.exitCode).toBe(0);
  const signedIn = await mosaic(
    ['sign-in', '--json', '--no-input', '--owner', '--email', email, '--password-stdin'],
    home,
    { env, input: NEW_PASSWORD },
  );
  expect(signedIn.exitCode).toBe(0);
});

test('given a link already used, when the CLI sets a password with it again, then it says the link no longer works and exits 8 (AF-01)', async () => {
  // Arrange
  const { home, env } = await environment();
  const email = `known.${randomUUID()}@example.com`;
  await mosaic(['forgot-password', '--json', '--no-input', '--email', email], home, { env });
  const link = await lastResetLink(email);
  const reset = ['reset-password', '--json', '--no-input', '--token', link, '--password-stdin'];
  await mosaic(reset, home, { env, input: NEW_PASSWORD });

  // Act
  const result = await mosaic(reset, home, { env, input: 'yet another password' });

  // Assert
  expect(result.exitCode).toBe(8);
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toEqual({
    error: { code: 'reset-link-unusable', message: 'This link no longer works. Ask for a new one.' },
  });
});
