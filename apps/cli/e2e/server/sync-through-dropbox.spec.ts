import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';
import { build } from 'vite';

import {
  consentToDropbox,
  DROPBOX_ORIGIN,
  dropboxPaths,
  dropboxTokensHeld,
  E2E_DROPBOX_APP_KEY,
  newDropboxAccount,
} from '../../../app/e2e/support/fake-dropbox';
import { mosaic, temporaryFolders } from '../mosaic';

// UC-57 through the CLI's bundle, against the suite's fake Dropbox (apps/app/e2e/support/fake-dropbox-server.ts): two
// CLIs, each with its own data folder and key file, connect the same Dropbox account by opening the address printed and
// passing the code Dropbox shows; the first makes the vault in Mosaic's empty app folder, the second unlocks it with
// the passphrase, and notes go both ways at each command. `mosaic dropbox disconnect` revokes the access and the next
// sync says Dropbox is not connected, the note kept (AF-04). The released executables name no Dropbox app, so this
// journey builds its own bundle, with the suite's app key and fake, under the suite's ignored build folder.

const PASSPHRASE = 'correct horse battery staple';
const APP_ROOT = join(import.meta.dirname, '..', '..');
const BUNDLE = join(import.meta.dirname, '..', '..', '..', 'app', 'e2e', '.build', 'cli-dropbox');
const EXECUTABLE = join(BUNDLE, 'mosaic');
const folders = temporaryFolders();

test.describe.configure({ timeout: 120_000 });
test.afterEach(folders.removeAll);

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const saved = { key: process.env.VITE_DROPBOX_APP_KEY, api: process.env.VITE_DROPBOX_TEST_API_URL };
  process.env.VITE_DROPBOX_APP_KEY = E2E_DROPBOX_APP_KEY;
  process.env.VITE_DROPBOX_TEST_API_URL = DROPBOX_ORIGIN;
  try {
    await build({
      root: APP_ROOT,
      configFile: join(APP_ROOT, 'vite.config.ts'),
      logLevel: 'warn',
      build: { outDir: BUNDLE, emptyOutDir: true },
    });
  } finally {
    if (saved.key === undefined) {
      delete process.env.VITE_DROPBOX_APP_KEY;
    } else {
      process.env.VITE_DROPBOX_APP_KEY = saved.key;
    }
    if (saved.api === undefined) {
      delete process.env.VITE_DROPBOX_TEST_API_URL;
    } else {
      process.env.VITE_DROPBOX_TEST_API_URL = saved.api;
    }
  }
  await mkdir(BUNDLE, { recursive: true });
  await writeFile(EXECUTABLE, `#!/bin/sh\nexec '${process.execPath}' '${join(BUNDLE, 'mosaic.cjs')}' "$@"\n`);
  await chmod(EXECUTABLE, 0o755);
});

test.afterAll(async () => {
  await rm(BUNDLE, { recursive: true, force: true });
});

interface Cli {
  vault: string;
  run: (args: string[], input?: string) => ReturnType<typeof mosaic>;
}

/** A CLI never set up, with its own data folder and key file under its own home. */
async function freshCli(): Promise<Cli> {
  const home = await folders.make();
  const env = { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1' };
  return {
    vault: join(home, 'data', 'vault'),
    run: (args, input) =>
      mosaic([...args, '--json', '--no-input'], home, {
        env,
        executable: EXECUTABLE,
        ...(input === undefined ? {} : { input }),
      }),
  };
}

/** The address a command printed as its `dropbox-connect` warning. */
function printedAddress(stderr: string): string {
  const warning = stderr
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { warning?: { code?: string; message?: string } })
    .find((line) => line.warning?.code === 'dropbox-connect');
  const url = /https:\S+/u.exec(warning?.warning?.message ?? '')?.[0];
  if (url === undefined) {
    throw new Error(`No Dropbox address was printed: ${stderr}`);
  }
  return url;
}

/** The error a command printed: the last line of stderr. */
function errorOf(stderr: string): { code?: string; message?: string } {
  const line = stderr.trim().split('\n').pop() ?? '{}';
  return (JSON.parse(line) as { error?: { code?: string; message?: string } }).error ?? {};
}

/** Runs `mosaic init --keep dropbox` twice: once for the address, once with the code `account` was given there. */
async function initInDropbox(cli: Cli, account: string, extra: string[] = [], input?: string) {
  const started = await cli.run(['init', '--keep', 'dropbox']);
  expect(started.exitCode, started.stderr).toBe(0);
  expect(JSON.parse(started.stdout)).toMatchObject({ next: ['mosaic init --keep dropbox --dropbox-code <code>'] });
  const { code } = await consentToDropbox(printedAddress(started.stderr), account);
  return cli.run(['init', '--keep', 'dropbox', '--dropbox-code', code, ...extra], input);
}

test('given an empty app folder, when one CLI makes the vault there and another unlocks it with the passphrase, then notes go both ways at each command (main flow)', async () => {
  // Arrange
  const account = await newDropboxAccount();
  const first = await freshCli();
  const second = await freshCli();

  // Act
  const made = await initInDropbox(first, account, ['--passphrase-stdin', '--yes'], PASSPHRASE);
  const joined = await initInDropbox(second, account);
  const unlocked = await second.run(['vault', 'unlock', '--passphrase-stdin'], `${PASSPHRASE}\n`);
  const created = await first.run(['note', 'create', 'Groceries']);
  const pulled = await second.run(['sync']);
  const fromSecond = await second.run(['note', 'create', 'Errands']);
  const pulledBack = await first.run(['sync']);
  const devices = await first.run(['device', 'list']);

  // Assert
  expect(made.exitCode, made.stderr).toBe(0);
  expect(JSON.parse(made.stdout)).toMatchObject({ keeping: { kind: 'dropbox' }, next: [] });
  expect(await dropboxPaths(account)).toContain('/vault/envelopes');
  expect(JSON.parse(joined.stdout)).toEqual({
    keeping: { kind: 'dropbox' },
    joined: false,
    next: ['mosaic vault unlock', 'mosaic pair'],
  });
  expect(unlocked.exitCode, unlocked.stderr).toBe(0);
  expect(created.exitCode, created.stderr).toBe(0);
  expect(pulled.exitCode, pulled.stderr).toBe(0);
  expect(fromSecond.exitCode, fromSecond.stderr).toBe(0);
  expect(pulledBack.exitCode, pulledBack.stderr).toBe(0);
  expect(await readFile(join(second.vault, 'Groceries.md'), 'utf8')).toBe('');
  expect(await readFile(join(first.vault, 'Errands.md'), 'utf8')).toBe('');
  expect((JSON.parse(devices.stdout) as { devices: unknown[] }).devices).toHaveLength(2);
  // Only what FR-RM-04 lists is in the app folder: nothing named after a note.
  const paths = await dropboxPaths(account);
  expect(paths.every((path) => /^\/(items\/[1-9][0-9]*-[0-9a-f]{32}|keys\/|vault\/|pairing\/)/u.test(path))).toBe(true);
});

test('given a CLI synced through Dropbox, when it disconnects Dropbox, then the access is revoked and the next sync says Dropbox is not connected, exit 7 (AF-04)', async () => {
  // Arrange
  const account = await newDropboxAccount();
  const cli = await freshCli();
  const made = await initInDropbox(cli, account, ['--passphrase-stdin', '--yes'], PASSPHRASE);
  expect(made.exitCode, made.stderr).toBe(0);

  // Act
  const disconnected = await cli.run(['dropbox', 'disconnect']);
  const created = await cli.run(['note', 'create', 'Kept here']);
  const synced = await cli.run(['sync']);

  // Assert
  expect(disconnected.exitCode, disconnected.stderr).toBe(0);
  expect(JSON.parse(disconnected.stdout)).toEqual({ revoked: true });
  expect(await dropboxTokensHeld(account)).toBe(false);
  expect(created.exitCode, created.stderr).toBe(0);
  expect(synced.exitCode).toBe(7);
  expect(errorOf(synced.stderr)).toMatchObject({ code: 'drive-not-connected' });
});
