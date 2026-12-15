import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { WEB_ORIGIN } from '../../../app/e2e/support/web-origin';
import { assertBuilt, mosaic, temporaryFolders } from '../mosaic';

// UC-71 through the built executable: `mosaic plans` reads the end-to-end server's offer, anonymously. That server runs
// without payments (support/environment.ts), so it has no plans and gives its limits: 5 GiB per account and 2 MiB per
// item (AF-01). A server that cannot be reached exits 6, saying the plans cannot be shown now (AF-02).

const folders = temporaryFolders();

test.beforeAll(assertBuilt);
test.afterEach(folders.removeAll);

function environment(home: string, serverUrl = WEB_ORIGIN) {
  return { MOSAIC_CLI_DATA_DIR: join(home, 'data'), MOSAIC_CLI_KEY_FILE: '1', MOSAIC_CLI_SERVER_URL: serverUrl };
}

test('given a server without payments, when the CLI reads the plans with --json, then there are none, only its limits (AF-01)', async () => {
  // Arrange
  const home = await folders.make();

  // Act
  const result = await mosaic(['plans', '--json', '--no-input'], home, { env: environment(home) });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    server: WEB_ORIGIN,
    paymentsEnabled: false,
    usdBeforeTax: true,
    plans: [],
    limits: { quotaBytes: 5 * 1024 ** 3, itemBytes: 2 * 1024 ** 2 },
  });
});

test('given a server without payments, when the CLI reads the plans, then it says so with its limits as text', async () => {
  // Arrange
  const home = await folders.make();

  // Act
  const result = await mosaic(['plans', '--no-input'], home, { env: environment(home) });

  // Assert
  expect(result.exitCode).toBe(0);
  expect(result.stdout.trim().split('\n')).toEqual([
    `The server at ${WEB_ORIGIN} takes no payments, so it has no plans.`,
    'Storage per account: 5 GB',
    'Largest item:        2 MB',
  ]);
});

test('given a server that cannot be reached, when the CLI reads the plans, then they cannot be shown now and it exits 6 (AF-02)', async () => {
  // Arrange
  const home = await folders.make();

  // Act
  const result = await mosaic(['plans', '--json', '--no-input'], home, {
    env: environment(home, 'http://127.0.0.1:9'),
  });

  // Assert
  expect(result.exitCode).toBe(6);
  expect(JSON.parse(result.stderr)).toEqual({
    error: {
      code: 'remote-unavailable',
      message: 'The plans cannot be shown now: the server at http://127.0.0.1:9 cannot be reached.',
    },
  });
  expect(result.stdout).toBe('');
});
