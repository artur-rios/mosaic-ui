import { chmod, copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { assertBuilt, executable, mosaic, temporaryFolders } from './mosaic';

const folders = temporaryFolders();

beforeAll(assertBuilt);
afterEach(folders.removeAll);

interface Report {
  keychain: string;
  secureStorage: string;
}

describe("the executable's secure storage", () => {
  it('given the add-on beside the executable, when about --json runs, then the add-on loads', async () => {
    // Arrange
    const home = await folders.make();

    // Act
    const result = await mosaic(['about', '--json'], home, { env: { MOSAIC_CLI_DATA_DIR: join(home, 'data') } });

    // Assert
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as Report;
    expect(['available', 'unavailable']).toContain(report.keychain);
    expect(report.secureStorage).toBe(report.keychain === 'available' ? 'keychain' : 'none');
  });

  it('given an executable without its add-on, when about --json runs, then says the add-on did not load', async () => {
    // Arrange
    const home = await folders.make();
    const alone = join(home, 'mosaic');
    await copyFile(executable, alone);
    await chmod(alone, 0o755);

    // Act
    const result = await mosaic(['about', '--json'], home, {
      executable: alone,
      env: { MOSAIC_CLI_DATA_DIR: join(home, 'data') },
    });

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ keychain: 'not-loaded', secureStorage: 'none' });
  });

  it('given the key file opt-in, when about --json runs, then uses the keychain or else a key file with a warning', async () => {
    // Arrange
    const home = await folders.make();
    const dataDir = join(home, 'data');

    // Act
    const result = await mosaic(['about', '--json'], home, {
      env: { MOSAIC_CLI_DATA_DIR: dataDir, MOSAIC_CLI_KEY_FILE: '1' },
    });

    // Assert
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as Report;
    if (report.keychain === 'available') {
      expect(report.secureStorage).toBe('keychain');
      expect(result.stderr).toBe('');
    } else {
      expect(report.secureStorage).toBe('key-file');
      expect(JSON.parse(result.stderr)).toEqual({
        warning: {
          code: 'key-file',
          message: `There is no system keychain: keys are kept in ${join(dataDir, 'keys.json')}, readable only by you. A key file is weaker than a keychain.`,
        },
      });
    }
  });

  it('given the opt-in and a key file others can read, when about --json runs, then refuses it unless a keychain is used', async () => {
    // Arrange
    const home = await folders.make();
    const dataDir = join(home, 'data');
    const probe = JSON.parse(
      (await mosaic(['about', '--json'], home, { env: { MOSAIC_CLI_DATA_DIR: dataDir } })).stdout,
    ) as Report;
    await writeFile(join(dataDir, 'keys.json'), '{"format":1,"secrets":{}}');
    await chmod(join(dataDir, 'keys.json'), 0o644);

    // Act
    const result = await mosaic(['about', '--json'], home, {
      env: { MOSAIC_CLI_DATA_DIR: dataDir, MOSAIC_CLI_KEY_FILE: '1' },
    });

    // Assert
    if (probe.keychain === 'available') {
      expect(result.exitCode).toBe(0);
    } else {
      expect(result.exitCode).toBe(5);
      expect(result.stdout).toBe('');
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'key-file-insecure' } });
    }
  });
});
