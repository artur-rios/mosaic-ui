import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-54 through the built executable and mosaic-api: `mosaic init --keep server` checks the address answers as a Mosaic
// server, keeps it, and names the commands that come next; signing in then goes through it. An address that answers,
// but not as Mosaic, is refused and nothing is kept (AF-03).

const PASSWORD = 'correct horse battery';
const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

/** A CLI never set up, with no server named in its environment: what it uses is what `mosaic init` keeps. */
async function freshCli() {
  const home = await folders.make();
  const dataDir = join(home, 'data');
  return { home, dataDir, env: { MOSAIC_CLI_DATA_DIR: dataDir, MOSAIC_CLI_KEY_FILE: '1' } };
}

test('given a CLI never set up, when init keeps the Mosaic server, then it names the next commands, and signing in goes through it (main flow)', async () => {
  // Arrange
  const { home, dataDir, env } = await freshCli();

  // Act
  const init = await mosaic(['init', '--keep', 'server', '--server', WEB_ORIGIN, '--json', '--no-input'], home, {
    env,
  });
  const signIn = await mosaic(
    ['sign-in', '--json', '--no-input', '--email', `known.${randomUUID()}@example.com`, '--password-stdin'],
    home,
    { env, input: PASSWORD },
  );
  const about = await mosaic(['about', '--json'], home, { env });

  // Assert
  expect(init.exitCode).toBe(0);
  expect(JSON.parse(init.stdout)).toEqual({
    keeping: { kind: 'server', url: WEB_ORIGIN },
    joined: false,
    next: ['mosaic sign-in', 'mosaic pair'],
  });
  expect(JSON.parse(await readFile(join(dataDir, 'keeping.json'), 'utf8'))).toEqual({
    kind: 'server',
    url: WEB_ORIGIN,
  });
  expect(signIn.exitCode).toBe(0);
  expect(JSON.parse(about.stdout)).toMatchObject({ server: WEB_ORIGIN });
});

test('given an address that answers, but not as Mosaic, when init checks it, then it exits 8 and keeps nothing (AF-03)', async () => {
  // Arrange: the web app's origin answers its pages, but not /api/about's version, under another path.
  const { home, dataDir, env } = await freshCli();
  const notMosaic = `${WEB_ORIGIN}/not-mosaic`;

  // Act
  const result = await mosaic(['init', '--keep', 'server', '--server', notMosaic, '--json', '--no-input'], home, {
    env,
  });

  // Assert
  expect(result.exitCode).toBe(8);
  // The error is the last line: the key file's warning comes first without a keychain, as in CI's container.
  const error = result.stderr.trim().split('\n').pop() ?? '';
  expect(JSON.parse(error)).toMatchObject({ error: { code: 'not-mosaic-server' } });
  await expect(readFile(join(dataDir, 'keeping.json'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});
