import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { approveWhenRequested, unlockedDeviceFor } from '../../../app/e2e/support/vault';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-11 through the built executable, the new device's side: an unlocked full device of the account opens a pairing
// through the server, as the app does, and the CLI types its code with `mosaic pair`, waits while that device approves
// it, then claims its device session and the vault key sealed to it, holding the same vault key in its key file and
// signed in as a device of the account. A declined pairing is refused and keeps nothing (AF-03); a code that names no
// pairing is refused (AF-02); without the code under --no-input it fails naming --code (FR-CL-10). The code is never in
// the output: checked by inclusion, so no failure message shows it.

const PASSPHRASE = 'a long and quiet river at night';
const VAULT_KEYS_SECRET = 'mosaic.vault-keys';
const DEVICE_SESSION_SECRET = 'mosaic.device-session';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

async function newCli() {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  return { home, env, keyFile: join(home, 'data', 'keys.json') };
}

async function secretsIn(keyFile: string): Promise<Record<string, string>> {
  return (JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> }).secrets;
}

test('given a pairing opened by an unlocked device, when the CLI pairs with its code and is approved, then it holds the same vault key and a session (main flow)', async () => {
  // Arrange
  const device = await unlockedDeviceFor(`known.${randomUUID()}@example.com`, PASSPHRASE);
  const opened = await device.adding.open('Full');
  const cli = await newCli();

  // Act
  const [result, requester] = await Promise.all([
    mosaic(
      [
        'pair',
        '--json',
        '--no-input',
        '--code',
        `${opened.code.slice(0, 4)}-${opened.code.slice(4)}`,
        '--name',
        'Build box',
      ],
      cli.home,
      {
        env: cli.env,
      },
    ),
    approveWhenRequested(device.adding, opened.pairingId),
  ]);

  // Assert
  expect(result.exitCode).toBe(0);
  expect(requester).toBe('Build box');
  const report = JSON.parse(result.stdout) as Record<string, unknown>;
  expect(report).toMatchObject({ paired: true, deviceKind: 'Full', contentKeyIds: [] });
  expect(result.stderr).toContain('"code":"pairing-waiting"');
  const secrets = await secretsIn(cli.keyFile);
  const vaultKey = (JSON.parse(secrets[VAULT_KEYS_SECRET] ?? '{}') as { vaultKey?: string }).vaultKey;
  expect(vaultKey === device.vaultKey).toBe(true);
  expect(secrets[DEVICE_SESSION_SECRET]).toBeDefined();
  expect((result.stdout + result.stderr).includes(opened.code)).toBe(false);
  // Signed in as a device of the account: its session renews (UC-05), and it holds the vault without the passphrase.
  const renewed = await mosaic(['session', 'renew', '--json'], cli.home, { env: cli.env });
  expect(renewed.exitCode).toBe(0);
  expect(JSON.parse(renewed.stdout)).toMatchObject({ deviceId: report.deviceId, accountId: report.accountId });
  const unlocked = await mosaic(['vault', 'unlock', '--json', '--no-input'], cli.home, { env: cli.env });
  expect(JSON.parse(unlocked.stdout)).toEqual({ unlocked: true, alreadyUnlocked: true });
});

test('given the pairing declined on the other device, when the CLI pairs, then it fails saying so, exits 8 and keeps no session (AF-03)', async () => {
  // Arrange
  const device = await unlockedDeviceFor(`known.${randomUUID()}@example.com`, PASSPHRASE);
  const opened = await device.adding.open('Full');
  const cli = await newCli();
  const decline = async () => {
    for (;;) {
      const state = await device.adding.read(opened.pairingId);
      if (state.status === 'Requested') {
        await device.adding.decline(opened.pairingId);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };

  // Act
  const [result] = await Promise.all([
    mosaic(['pair', '--json', '--no-input', '--code', opened.code], cli.home, { env: cli.env }),
    decline(),
  ]);

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stderr).toContain('"code":"pairing-declined"');
  expect((await secretsIn(cli.keyFile))[DEVICE_SESSION_SECRET]).toBeUndefined();
});

test('given a code that names no pairing, when the CLI pairs, then it fails saying the code does not work and exits 8 (AF-02)', async () => {
  // Arrange
  const cli = await newCli();

  // Act
  const result = await mosaic(['pair', '--json', '--no-input', '--code', '2345-6789'], cli.home, { env: cli.env });

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stderr).toContain('"code":"pairing-not-found"');
});

test('given --no-input without --code, when the CLI pairs, then it fails naming --code and exits 2 (FR-CL-10)', async () => {
  // Arrange
  const cli = await newCli();

  // Act
  const result = await mosaic(['pair', '--json', '--no-input'], cli.home, { env: cli.env });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('--code');
});
