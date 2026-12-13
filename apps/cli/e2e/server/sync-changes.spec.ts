import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { syncingDevice } from '../../../app/e2e/support/sync-device';
import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-15 through the built executable: another device of the account creates the vault, with its Inbox (FR-PJ-03), and
// saves a note through the core's sync engine, as the app does; the CLI signs in, unlocks the vault, and `mosaic sync`
// downloads the note and the Inbox, checked against the device list and decrypted, then `mosaic sync status` reports
// them from the data folder alone; the note is a file of the CLI's vault folder.
// Unreachable, `mosaic sync` exits 6 (AF-02). A note whose last writer was removed since still syncs, its signer
// checked against the removed signers up to its removal (AF-08). Nothing of the note is ever in the output.

const PASSWORD = 'correct horse battery';
const PASSPHRASE = 'a long and quiet river at night';
const NOTE_TEXT = 'a secret recipe for bread';
/** The items of the Inbox every vault is created with: its project, three columns and board view (FR-PJ-03). */
const INBOX_ITEMS = 5;
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, serverUrl = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: serverUrl };
}

/** A CLI of `email`'s account, signed in and holding the vault's keys. */
async function unlockedCli(email: string) {
  const home = await folders.make();
  const env = environment(home);
  const signIn = await mosaic(['sign-in', '--no-input', '--email', email, '--password-stdin'], home, {
    env,
    input: PASSWORD,
  });
  expect(signIn.exitCode).toBe(0);
  const unlock = await mosaic(['vault', 'unlock', '--json', '--no-input', '--passphrase-stdin'], home, {
    env,
    input: `${PASSPHRASE}\n`,
  });
  expect(unlock.exitCode).toBe(0);
  return { home, env };
}

test('given a note saved on another device, when the CLI syncs, then it downloads it and its status reports it (main flow)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const other = await syncingDevice(email, PASSPHRASE, 'create');
  await other.save({ kind: 'note', name: 'Bread.md', body: new TextEncoder().encode(NOTE_TEXT) });
  expect((await other.sync()).state.status).toBe('synced');
  const { home, env } = await unlockedCli(email);

  // Act
  const result = await mosaic(['sync', '--json', '--no-input'], home, { env });
  const status = await mosaic(['sync', 'status', '--json'], home, { env });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    status: 'synced',
    pulled: 1 + INBOX_ITEMS,
    pushed: 0,
    merged: 0,
    conflictCopies: 0,
    rejected: 0,
    pending: 0,
    items: 1 + INBOX_ITEMS,
  });
  expect(status.exitCode).toBe(0);
  expect(JSON.parse(status.stdout)).toEqual({
    items: 1 + INBOX_ITEMS,
    pending: 0,
    rejected: 0,
    failures: [],
    unreadable: [],
  });
  // The note is a Markdown file of the CLI's vault folder (UC-18).
  expect(await readFile(join(home, 'data', 'vault', 'Bread.md'), 'utf8')).toBe(NOTE_TEXT);
  const shown = result.stdout + result.stderr + status.stdout + status.stderr;
  expect(shown.includes(NOTE_TEXT)).toBe(false);
  // A second sync has nothing new: the feed is read from the last revision seen (AF-03).
  const again = await mosaic(['sync', '--json'], home, { env });
  expect(JSON.parse(again.stdout)).toMatchObject({ pulled: 0, pushed: 0, items: 1 + INBOX_ITEMS });
});

test('given a note last written by a device removed since, when the CLI syncs, then it still reads it (AF-08)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  const other = await syncingDevice(email, PASSPHRASE, 'create');
  await other.save({ kind: 'note', name: 'Bread.md', body: new TextEncoder().encode(NOTE_TEXT) });
  expect((await other.sync()).state.status).toBe('synced');
  const { home, env } = await unlockedCli(email);
  const listed = await mosaic(['device', 'list', '--json'], home, { env });
  const devices = (JSON.parse(listed.stdout) as { devices: { id: string; current: boolean }[] }).devices;
  const writer = devices.find((device) => !device.current);
  expect(writer).toBeDefined();
  const removal = await mosaic(['device', 'remove', writer?.id ?? '', '--yes', '--json', '--no-input'], home, { env });
  expect(removal.exitCode).toBe(0);

  // Act
  const result = await mosaic(['sync', '--json', '--no-input'], home, { env });

  // Assert: the removed writer is off the device list, yet its note, written before the removal, is read.
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: 'synced',
    pulled: 1 + INBOX_ITEMS,
    rejected: 0,
    items: 1 + INBOX_ITEMS,
  });
  const after = await mosaic(['device', 'list', '--json'], home, { env });
  expect((JSON.parse(after.stdout) as { devices: { id: string }[] }).devices.map((device) => device.id)).not.toContain(
    writer?.id,
  );
});

test('given the server unreachable, when the CLI syncs, then it exits 6 saying the server cannot be reached (AF-02)', async () => {
  // Arrange
  const email = `known.${randomUUID()}@example.com`;
  await syncingDevice(email, PASSPHRASE, 'create');
  const { home } = await unlockedCli(email);

  // Act: a loopback port nothing listens on, so the connection is refused.
  const result = await mosaic(['sync', '--json'], home, { env: environment(home, 'http://127.0.0.1:9') });

  // Assert
  expect(result.exitCode).toBe(6);
  expect(result.stdout).toBe('');
  expect(JSON.parse(result.stderr.trim().split('\n').at(-1) ?? '')).toMatchObject({
    error: { code: 'remote-unavailable' },
  });
});
