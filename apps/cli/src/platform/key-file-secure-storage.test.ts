import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeSecureStorageContract } from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { KeyFileInsecureError, SecureStorageUnavailableError } from './errors';
import { KeyFileSecureStorage } from './key-file-secure-storage';

const folders: string[] = [];

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-key-file-'));
  folders.push(folder);
  return folder;
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

describeSecureStorageContract('KeyFileSecureStorage', async () =>
  KeyFileSecureStorage.open(join(await temporaryFolder(), 'keys.json')),
);

describe('KeyFileSecureStorage', () => {
  it('given a secret, when stored, then the file and its new folder are private to the user', async () => {
    // Arrange
    const folder = join(await temporaryFolder(), 'data');
    const path = join(folder, 'keys.json');
    const storage = await KeyFileSecureStorage.open(path);

    // Act
    await storage.set('vault-key', 'secret');

    // Assert
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
  });

  it('given a stored secret, when reopened, then answers it', async () => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    await (await KeyFileSecureStorage.open(path)).set('vault-key', 'secret');

    // Act
    const secret = await (await KeyFileSecureStorage.open(path)).get('vault-key');

    // Assert
    expect(secret).toBe('secret');
  });

  it.each([0o640, 0o604, 0o660, 0o666])('given a key file with mode %o, when opened, then refuses it', async (mode) => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    await (await KeyFileSecureStorage.open(path)).set('vault-key', 'secret');
    await chmod(path, mode);

    // Act
    const act = KeyFileSecureStorage.open(path);

    // Assert
    await expect(act).rejects.toThrow(KeyFileInsecureError);
  });

  it('given a key file made readable by others after opening, when read, then refuses it', async () => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    const storage = await KeyFileSecureStorage.open(path);
    await storage.set('vault-key', 'secret');
    await chmod(path, 0o644);

    // Act
    const act = storage.get('vault-key');

    // Assert
    await expect(act).rejects.toThrow(KeyFileInsecureError);
    await expect(act).rejects.not.toThrow(/secret$/u);
  });

  it('given a key file that is a link, when opened, then refuses it', async () => {
    // Arrange
    const folder = await temporaryFolder();
    const target = join(folder, 'elsewhere.json');
    await writeFile(target, '{"format":1,"secrets":{}}', { mode: 0o600 });
    await symlink(target, join(folder, 'keys.json'));

    // Act
    const act = KeyFileSecureStorage.open(join(folder, 'keys.json'));

    // Assert
    await expect(act).rejects.toThrow(KeyFileInsecureError);
  });

  it('given a key file owned by another user, when opened, then refuses it', async () => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    await (await KeyFileSecureStorage.open(path)).set('vault-key', 'secret');
    const uid = process.getuid?.() ?? 0;

    // Act
    const act = KeyFileSecureStorage.open(path, { platform: 'linux', uid: uid + 1 });

    // Assert
    await expect(act).rejects.toThrow(KeyFileInsecureError);
  });

  it.each([
    ['not JSON', 'not json'],
    ['another format', '{"format":2,"secrets":{}}'],
    ['secrets that are not strings', '{"format":1,"secrets":{"vault-key":5}}'],
  ])('given a key file holding %s, when opened, then fails without quoting it', async (_case, content) => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    await writeFile(path, content, { mode: 0o600 });

    // Act
    const act = KeyFileSecureStorage.open(path);

    // Assert
    await expect(act).rejects.toThrow(SecureStorageUnavailableError);
    await expect(act).rejects.toThrow('The key file cannot be read.');
  });

  it('given Windows, when a key file is opened, then its POSIX mode is not checked', async () => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    await writeFile(path, '{"format":1,"secrets":{"a":"b"}}', { mode: 0o644 });

    // Act
    const storage = await KeyFileSecureStorage.open(path, { platform: 'win32' });

    // Assert
    expect(await storage.get('a')).toBe('b');
  });

  it('given secrets, when stored, then the file holds them under its format', async () => {
    // Arrange
    const path = join(await temporaryFolder(), 'keys.json');
    const storage = await KeyFileSecureStorage.open(path);

    // Act
    await storage.set('device-session', 'token');

    // Assert
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ format: 1, secrets: { 'device-session': 'token' } });
  });

  it('given a key file path under a file, when a secret is stored, then fails as unavailable', async () => {
    // Arrange
    const folder = await temporaryFolder();
    await writeFile(join(folder, 'file'), 'x');
    const storage = await KeyFileSecureStorage.open(join(folder, 'file', 'keys.json'));

    // Act
    const act = storage.set('vault-key', 'secret');

    // Assert
    await expect(act).rejects.toThrow(SecureStorageUnavailableError);
  });
});
