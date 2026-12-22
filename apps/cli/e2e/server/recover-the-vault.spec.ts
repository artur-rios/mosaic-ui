import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { createVaultFor } from '../../../app/e2e/support/vault';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-13 through the built executable, against the server: the vault is created on another device of the account
// (UC-09), whose passphrase the User then forgets. A CLI signed in to the account recovers it with the recovery key and
// a new passphrase on standard input, and keeps the vault key; a second CLI then fails to unlock with the forgotten
// passphrase and unlocks with the new one, holding the same vault key. A recovery key that is not one, or not this
// vault's, is refused and changes nothing (AF-01); without them under --no-input it fails naming the option
// (FR-CL-10). Neither the recovery key nor a passphrase is ever in the output: checked by inclusion, so no failure
// message shows them.

const PASSWORD = 'correct horse battery';
const FORGOTTEN = 'a long and quiet river at night';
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

function recover(home: string, env: Record<string, string>, recoveryKey: string, next: string) {
  return mosaic(['vault', 'recover', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${recoveryKey}\n${next}\n`,
  });
}

function errorOf(stderr: string): { code: string; message: string } | undefined {
  return (JSON.parse(stderr.trim().split('\n').at(-1) ?? '{}') as { error?: { code: string; message: string } }).error;
}

test('given a forgotten passphrase, when a CLI recovers the vault with the recovery key, then it keeps the vault key and a second CLI unlocks with the new passphrase only (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const created = await createVaultFor(email, FORGOTTEN);
  const first = await signedIn(email);

  // Act: typed back in lower case with spaces, as read from paper.
  const result = await recover(
    first.home,
    first.env,
    created.recoveryKey.toLowerCase().replaceAll('-', ' '),
    NEW_PASSPHRASE,
  );

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ recovered: true });
  const output = (result.stdout + result.stderr).toLowerCase();
  const compact = created.recoveryKey.replaceAll('-', '').toLowerCase();
  expect(
    [created.recoveryKey.toLowerCase(), compact, FORGOTTEN, NEW_PASSPHRASE].some((secret) => output.includes(secret)),
  ).toBe(false);
  expect((await vaultKeyIn(first.keyFile)) === created.vaultKey).toBe(true);
  const already = await unlock(first.home, first.env, NEW_PASSPHRASE);
  expect(JSON.parse(already.stdout)).toEqual({ unlocked: true, alreadyUnlocked: true });
  const second = await signedIn(email);
  const withForgotten = await unlock(second.home, second.env, FORGOTTEN);
  expect(withForgotten.exitCode).toBe(8);
  expect(errorOf(withForgotten.stderr)?.message).toContain('mosaic vault recover');
  const withNew = await unlock(second.home, second.env, NEW_PASSPHRASE);
  expect(withNew.exitCode).toBe(0);
  expect((await vaultKeyIn(second.keyFile)) === created.vaultKey).toBe(true);
});

test('given a recovery key that is not one, or not this vault’s, when the CLI recovers the vault, then it fails saying so, and the passphrase still unlocks (AF-01)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, FORGOTTEN);
  const first = await signedIn(email);

  // Act
  const notOne = await recover(first.home, first.env, 'not my recovery key', NEW_PASSPHRASE);
  const notThis = await recover(first.home, first.env, '7K2Q-XM4D-0000-1111-2222-3333-4444-5555', NEW_PASSPHRASE);

  // Assert
  expect(notOne.exitCode).toBe(2);
  expect(errorOf(notOne.stderr)?.code).toBe('recovery-key-invalid');
  expect(notThis.exitCode).toBe(8);
  expect(notThis.stdout).toBe('');
  const error = errorOf(notThis.stderr);
  expect(error?.code).toBe('vault-secret-wrong');
  expect(error?.message).toContain('the vault cannot be recovered');
  expect(error?.message).toContain('Nothing changed');
  expect((await unlock(first.home, first.env, FORGOTTEN)).exitCode).toBe(0);
});

test('given --no-input without --passphrase-stdin, when the CLI recovers the vault, then it fails naming the option and exits 2 (FR-CL-10)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, FORGOTTEN);
  const first = await signedIn(email);

  // Act
  const result = await mosaic(['vault', 'recover', '--json', '--no-input'], first.home, { env: first.env });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('--passphrase-stdin');
});
