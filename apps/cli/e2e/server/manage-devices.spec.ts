import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { createVaultFor } from '../../../app/e2e/support/vault';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-14 through the built executable: two CLIs signed in to an account whose vault another device created; one lists
// the devices and removes the other, which finds itself signed out at its next command, its session and keys gone from
// its key file (step 5). Removing needs --yes without a terminal (FR-CL-10); this CLI itself is refused, pointing to
// `mosaic sign-out` (AF-01); a device the account does not have is not found (AF-02). This CLI holds no vault key,
// so the keys the removed one held stay due (UC-59). Nothing secret is in the output.

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
const DEVICE_SESSION_SECRET = 'mosaic.device-session';
const DEVICE_KEYS_SECRET = 'mosaic.device-keys';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

interface DeviceListed {
  id: string;
  name: string;
  current: boolean;
  kind: string;
}

async function signedInCli(email: string) {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: WEB_ORIGIN };
  const signIn = await mosaic(['sign-in', '--json', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const { deviceId } = JSON.parse(signIn.stdout) as { deviceId: string };
  return { home, env, deviceId, keyFile: join(home, 'data', 'keys.json') };
}

async function secretsIn(keyFile: string): Promise<Record<string, string>> {
  return (JSON.parse(await readFile(keyFile, 'utf8')) as { secrets: Record<string, string> }).secrets;
}

async function listed(cli: { home: string; env: Record<string, string> }) {
  const result = await mosaic(['device', 'list', '--json'], cli.home, { env: cli.env });
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout) as {
    devices: DeviceListed[];
    keysDue: { vaultKey: boolean; contentKeyIds: string[]; retiringKeyIds: string[]; claim: unknown } | null;
  };
}

test('given two CLIs of an account with a vault, when one removes the other, then the removed one is signed out at its next command and the vault key is due (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await createVaultFor(email, PASSPHRASE);
  const remover = await signedInCli(email);
  const removed = await signedInCli(email);
  const before = await listed(remover);
  expect(before.devices).toHaveLength(3);
  expect(before.devices.filter((device) => device.current).map((device) => device.id)).toEqual([remover.deviceId]);
  expect(before.keysDue).toEqual({ vaultKey: false, contentKeyIds: [], retiringKeyIds: [], claim: null });
  const text = await mosaic(['device', 'list'], remover.home, { env: remover.env });
  expect(text.stdout).toContain('(this device)');
  expect(text.stdout).toContain(`  id: ${removed.deviceId}`);

  // Act
  const result = await mosaic(['device', 'remove', removed.deviceId, '--yes', '--json', '--no-input'], remover.home, {
    env: remover.env,
  });

  // Assert
  expect(result.exitCode).toBe(0);
  // This CLI holds no vault key, so the keys stay due for a full device to replace (UC-59): the vault key and, as a
  // full device held them, every content key.
  const report = JSON.parse(result.stdout) as { keysDue: { contentKeyIds: string[] } };
  expect(report).toMatchObject({
    removed: true,
    deviceId: removed.deviceId,
    keyReplacement: 'deferred',
    keysDue: { vaultKey: true },
  });
  expect(report.keysDue.contentKeyIds.length).toBeGreaterThan(0);
  const after = await listed(remover);
  expect(after.devices.map((device) => device.id)).not.toContain(removed.deviceId);
  expect(after.keysDue).toEqual({
    vaultKey: true,
    contentKeyIds: report.keysDue.contentKeyIds,
    retiringKeyIds: [],
    claim: null,
  });
  // The removed CLI's next command finds its session ended, and removes what it held of the account.
  const renew = await mosaic(['session', 'renew', '--json'], removed.home, { env: removed.env });
  expect(renew.exitCode).toBe(7);
  expect(renew.stderr).toContain('"code":"session-ended"');
  const secrets = await secretsIn(removed.keyFile);
  expect(secrets[DEVICE_SESSION_SECRET]).toBeUndefined();
  expect(secrets[DEVICE_KEYS_SECRET]).toBeUndefined();
  // Removing it again changes nothing: it is off the list, so it is not found.
  const again = await mosaic(['device', 'remove', removed.deviceId, '--yes', '--json'], remover.home, {
    env: remover.env,
  });
  expect(again.exitCode).toBe(8);
  expect(again.stderr).toContain('"code":"device-not-found"');
});

test('given --no-input without --yes, when a CLI removes a device, then it fails naming --yes, exits 2 and removes nothing (FR-CL-10)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const remover = await signedInCli(email);
  const other = await signedInCli(email);

  // Act
  const result = await mosaic(['device', 'remove', other.deviceId, '--json', '--no-input'], remover.home, {
    env: remover.env,
  });

  // Assert
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toContain('--yes');
  expect((await listed(remover)).devices.map((device) => device.id)).toContain(other.deviceId);
});

test('given a CLI, when it removes itself, then it is refused pointing to mosaic sign-out and exits 8 (AF-01)', async () => {
  // Arrange
  const cli = await signedInCli(`known.${randomUUID()}@example.com`);

  // Act
  const result = await mosaic(['device', 'remove', cli.deviceId, '--yes', '--json'], cli.home, { env: cli.env });

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stderr).toContain('"code":"current-device-removal"');
  expect(result.stderr).toContain('mosaic sign-out');
  expect((await secretsIn(cli.keyFile))[DEVICE_SESSION_SECRET]).toBeDefined();
});

test("given another account's device, when a CLI removes it, then it is not found and exits 8 (AF-02)", async () => {
  // Arrange
  const cli = await signedInCli(`known.${randomUUID()}@example.com`);
  const stranger = await signedInCli(`known.${randomUUID()}@example.com`);

  // Act
  const result = await mosaic(['device', 'remove', stranger.deviceId, '--yes', '--json'], cli.home, { env: cli.env });

  // Assert
  expect(result.exitCode).toBe(8);
  expect(result.stderr).toContain('"code":"device-not-found"');
  expect((await listed(stranger)).devices.map((device) => device.id)).toEqual([stranger.deviceId]);
});
