import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { approveWhenRequested, unlockedDeviceFor } from '../../../app/e2e/support/vault';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, mosaicInTerminal, temporaryFolders } from '../mosaic';

// UC-11 through the built executable, the new device's side: an unlocked full device of the account opens a pairing
// through the server, as the app does, and the CLI types its code with `mosaic pair`, waits while that device approves
// it, then claims its device session and the vault key sealed to it, holding the same vault key in its key file and
// signed in as a device of the account. A declined pairing is refused and keeps nothing (AF-03); a code that names no
// pairing is refused (AF-02); without the code under --no-input it fails naming --code (FR-CL-10). The code is never in
// the output: checked by inclusion, so no failure message shows it. A CLI that holds the vault adds another with
// `mosaic device add` at a terminal: both show the same security code, and the new one holds the same vault key.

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
  expect(requester.name).toBe('Build box');
  const report = JSON.parse(result.stdout) as Record<string, unknown>;
  expect(report).toMatchObject({ paired: true, deviceKind: 'Full', contentKeyIds: [] });
  // The security code the CLI showed is the one the approving device computed from the keys it received.
  expect(report.fingerprint).toBe(requester.fingerprint);
  expect(result.stderr).toContain(`Security code: ${requester.fingerprint}.`);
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

test('given an unlocked CLI adding a device at a terminal, when another CLI pairs with its code and it is approved, then both show the same security code and the new one holds the same vault key', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const created = await unlockedDeviceFor(email, PASSPHRASE);
  const adder = await newCli();
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], adder.home, {
    env: adder.env,
    input: 'correct horse battery',
  });
  expect(signIn.exitCode).toBe(0);
  const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], adder.home, {
    env: adder.env,
    input: `${PASSPHRASE}\n`,
  });
  expect(unlock.exitCode).toBe(0);
  const joiner = await newCli();
  const adding = mosaicInTerminal(['device', 'add', '--json'], adder.home, { env: adder.env });
  const code = (await adding.waitFor(/type ([2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})\./u))[1] ?? '';

  // Act
  const pairing = mosaic(['pair', '--json', '--no-input', '--code', code], joiner.home, { env: joiner.env });
  const shown = (await adding.waitFor(/Security code: ([0-9A-Z]{4}(?: [0-9A-Z]{4}){3})\./u))[1];
  await adding.waitFor(/Approve this device\? \[y\/N\]/u);
  adding.type('y\n');
  const [added, paired] = await Promise.all([adding.done, pairing]);

  // Assert
  expect(added.exitCode).toBe(0);
  expect(paired.exitCode).toBe(0);
  const result = added.output.split('\n').find((line) => line.startsWith('{"approved"'));
  expect(JSON.parse(result ?? '{}')).toMatchObject({ approved: true, deviceKind: 'Full', fingerprint: shown });
  expect((JSON.parse(paired.stdout) as { fingerprint?: string }).fingerprint).toBe(shown);
  const secrets = await secretsIn(joiner.keyFile);
  const vaultKey = (JSON.parse(secrets[VAULT_KEYS_SECRET] ?? '{}') as { vaultKey?: string }).vaultKey;
  expect(vaultKey === created.vaultKey).toBe(true);
});

test('given --no-input, when the CLI adds a device, then it fails saying approval needs a terminal and exits 2', async () => {
  // Arrange
  const cli = await newCli();

  // Act
  const result = await mosaic(['device', 'add', '--json', '--no-input'], cli.home, { env: cli.env });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('No option approves it for you.');
});
