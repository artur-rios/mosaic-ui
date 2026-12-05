import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { createVaultFor } from '../../../app/e2e/support/vault';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-12 through the built executable, against the server: a CLI that unlocked the vault changes its passphrase with
// both passphrases on standard input, keeps the vault key it holds, and a second CLI of the account then fails to
// unlock with the old passphrase and unlocks with the new one, holding the same vault key. A wrong current passphrase
// is refused and changes nothing (AF-01); without the passphrases under --no-input it fails naming the option
// (FR-CL-10). No passphrase is ever in the output: checked by inclusion, so no failure message shows it.

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';
const VAULT_KEYS_SECRET = 'mosaic.vault-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

async function signedIn(email: string) {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  return { home, env, keyFile: join(home, 'data', 'keys.json') };
}

/** A CLI of the account `email`, signed in and unlocked with `passphrase`. */
async function unlocked(email: string, passphrase: string) {
  const device = await signedIn(email);
  const result = await unlock(device.home, device.env, passphrase);
  expect(result.exitCode).toBe(0);
  return device;
}

/** The vault key the key file holds, in base64, or null. */
async function vaultKeyIn(keyFile: string): Promise<string | null> {
  const secrets = (JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> }).secrets;
  const stored = secrets[VAULT_KEYS_SECRET];
  return stored === undefined ? null : ((JSON.parse(stored) as { vaultKey?: string }).vaultKey ?? null);
}

function unlock(home: string, env: Record<string, string>, passphrase: string) {
  return mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${passphrase}\n`,
  });
}

function changePassphrase(home: string, env: Record<string, string>, current: string, next: string) {
  return mosaic(['vault', 'change-passphrase', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${current}\n${next}\n`,
  });
}

function errorOf(stderr: string): { code: string; message: string } | undefined {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error?: { code: string; message: string } }).error;
}

test('given an unlocked CLI, when it changes the passphrase, then a second CLI unlocks with the new one only, holding the same vault key (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const created = await createVaultFor(email, PASSPHRASE);
  const first = await unlocked(email, PASSPHRASE);

  // Act
  const result = await changePassphrase(first.home, first.env, PASSPHRASE, NEW_PASSPHRASE);

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ changed: true });
  const output = result.stdout + result.stderr;
  expect(output.includes(PASSPHRASE) || output.includes(NEW_PASSPHRASE)).toBe(false);
  // The CLI that changed it keeps its vault key (step 5).
  expect((await vaultKeyIn(first.keyFile)) === created.vaultKey).toBe(true);
  const second = await signedIn(email);
  const withOld = await unlock(second.home, second.env, PASSPHRASE);
  expect(withOld.exitCode).toBe(8);
  expect(errorOf(withOld.stderr)?.code).toBe('vault-secret-wrong');
  const withNew = await unlock(second.home, second.env, NEW_PASSPHRASE);
  expect(withNew.exitCode).toBe(0);
  expect((await vaultKeyIn(second.keyFile)) === created.vaultKey).toBe(true);
});

test('given a wrong current passphrase, when the CLI changes the passphrase, then it fails saying nothing changed, exits 8, and the old passphrase still unlocks (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  const first = await unlocked(email, PASSPHRASE);

  // Act
  const result = await changePassphrase(first.home, first.env, 'a long and quiet river at noon', NEW_PASSPHRASE);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stdout).toBe('');
  const error = errorOf(result.stderr);
  expect(error?.code).toBe('vault-secret-wrong');
  expect(error?.message).toContain('Nothing changed');
  const second = await signedIn(email);
  expect((await unlock(second.home, second.env, PASSPHRASE)).exitCode).toBe(0);
});

test('given --no-input without --passphrase-stdin, when the CLI changes the passphrase, then it fails naming the option and exits 2 (FR-CL-10)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  const first = await unlocked(email, PASSPHRASE);

  // Act
  const result = await mosaic(['vault', 'change-passphrase', '--json', '--no-input'], first.home, { env: first.env });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('--passphrase-stdin');
});
