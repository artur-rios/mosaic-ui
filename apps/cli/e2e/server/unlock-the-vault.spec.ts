import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { createVaultFor } from '../../../app/e2e/support/vault';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-10 (and UC-70 step 2) through the built executable: another device of the account creates the vault through the
// core, as the app does (UC-09), and the CLI signs in, is told to unlock it, and joins it as a full device with the
// passphrase on standard input, holding the same vault key in its key file. A wrong passphrase is refused and keeps
// nothing (AF-01); without the passphrase under --no-input it fails naming the option (FR-CL-10). The passphrase is
// never in the output: checked by inclusion, so no failure message shows it.

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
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
  return { home, env, signIn, keyFile: join(home, 'data', 'keys.json') };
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

test('given a vault created on another device, when the CLI unlocks it with the passphrase, then it holds the same vault key (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const created = await createVaultFor(email, PASSPHRASE);
  const { home, env, signIn, keyFile } = await signedIn(email);

  // Act
  const result = await unlock(home, env, PASSPHRASE);

  // Assert
  expect(signIn.stdout).toContain('This account has a vault: unlock it on this device with `mosaic vault unlock`.');
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ unlocked: true, alreadyUnlocked: false });
  const same = (await vaultKeyIn(keyFile)) === created.vaultKey;
  expect(same).toBe(true);
  expect((result.stdout + result.stderr).includes(PASSPHRASE)).toBe(false);
  // The passphrase is asked once per device (FR-VK-08).
  const again = await mosaic(['vault', 'unlock', '--json', '--no-input'], home, { env });
  expect(again.exitCode).toBe(0);
  expect(JSON.parse(again.stdout)).toEqual({ unlocked: true, alreadyUnlocked: true });
});

test('given a wrong passphrase, when the CLI unlocks the vault, then it fails naming the recovery key, exits 8 and keeps nothing (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  const { home, env, keyFile } = await signedIn(email);

  // Act
  const result = await unlock(home, env, 'a long and quiet river at noon');

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stdout).toBe('');
  const error = (
    JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '{}') as { error?: { code: string; message: string } }
  ).error;
  expect(error?.code).toBe('vault-secret-wrong');
  expect(error?.message).toContain('the recovery key opens the vault');
  expect(await vaultKeyIn(keyFile)).toBeNull();
});

test('given --no-input without --passphrase-stdin, when the CLI unlocks the vault, then it fails naming the option and exits 2 (FR-CL-10)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  const { home, env } = await signedIn(email);

  // Act
  const result = await mosaic(['vault', 'unlock', '--json', '--no-input'], home, { env });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('--passphrase-stdin');
});

test('given an account without a vault, when the CLI unlocks, then it fails saying there is none and exits 8', async () => {
  // Arrange
  const { home, env, signIn } = await signedIn(`known.${randomUUID()}@example.com`);

  // Act
  const result = await unlock(home, env, PASSPHRASE);

  // Assert
  expect(signIn.stdout).toContain('This account has no vault yet: create it in the Mosaic app');
  expect(result.exitCode).toBe(8);
  expect(result.stderr).toContain('"code":"vault-not-found"');
});
