import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KeyFileInsecureError, SecureStorageUnavailableError } from './errors';
import { createFakeKeyringAddon } from './fake-keyring-addon';
import { KeychainSecureStorage } from './keychain-secure-storage';
import { KeyFileSecureStorage } from './key-file-secure-storage';
import { KeychainNotLoadedError } from './keyring-addon';
import { chooseSecureStorage, requireSecureStorage, type SecureStorageOptions } from './secure-storage';

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

async function options(overrides: Partial<SecureStorageOptions>): Promise<SecureStorageOptions> {
  const folder = await mkdtemp(join(tmpdir(), 'mosaic-secure-storage-'));
  folders.push(folder);
  return {
    loadAddon: () => Promise.resolve(createFakeKeyringAddon({ available: true }).addon),
    keyFilePath: join(folder, 'keys.json'),
    allowKeyFile: false,
    warn: vi.fn(),
    ...overrides,
  };
}

describe('chooseSecureStorage', () => {
  it('given a keychain, when chosen, then uses it and warns of nothing', async () => {
    // Arrange
    const settings = await options({ allowKeyFile: true });

    // Act
    const choice = await chooseSecureStorage(settings);

    // Assert
    expect(choice.keychain).toBe('available');
    expect(choice.backend).toBe('keychain');
    expect(choice.storage).toBeInstanceOf(KeychainSecureStorage);
    expect(settings.warn).not.toHaveBeenCalled();
  });

  it('given no keychain and no opt-in, when chosen, then has no storage', async () => {
    // Arrange
    const settings = await options({
      loadAddon: () => Promise.resolve(createFakeKeyringAddon({ available: false }).addon),
    });

    // Act
    const choice = await chooseSecureStorage(settings);

    // Assert
    expect(choice).toEqual({ keychain: 'unavailable', backend: 'none', storage: null });
    expect(settings.warn).not.toHaveBeenCalled();
  });

  it('given no keychain and the opt-in, when chosen, then uses the key file and warns that it is weaker', async () => {
    // Arrange
    const settings = await options({
      loadAddon: () => Promise.resolve(createFakeKeyringAddon({ available: false }).addon),
      allowKeyFile: true,
    });

    // Act
    const choice = await chooseSecureStorage(settings);

    // Assert
    expect(choice.keychain).toBe('unavailable');
    expect(choice.backend).toBe('key-file');
    expect(choice.storage).toBeInstanceOf(KeyFileSecureStorage);
    expect(settings.warn).toHaveBeenCalledExactlyOnceWith(
      'key-file',
      `There is no system keychain: keys are kept in ${settings.keyFilePath}, readable only by you. A key file is weaker than a keychain.`,
    );
  });

  it('given an add-on that does not load, when chosen, then reports it not loaded', async () => {
    // Arrange
    const settings = await options({ loadAddon: () => Promise.reject(new KeychainNotLoadedError()) });

    // Act
    const choice = await chooseSecureStorage(settings);

    // Assert
    expect(choice).toEqual({ keychain: 'not-loaded', backend: 'none', storage: null });
  });

  it('given an add-on that does not load and the opt-in, when chosen, then uses the key file', async () => {
    // Arrange
    const settings = await options({
      loadAddon: () => Promise.reject(new KeychainNotLoadedError()),
      allowKeyFile: true,
    });

    // Act
    const choice = await chooseSecureStorage(settings);

    // Assert
    expect(choice.keychain).toBe('not-loaded');
    expect(choice.backend).toBe('key-file');
  });

  it('given the opt-in and a key file others can read, when chosen, then refuses it', async () => {
    // Arrange
    const settings = await options({
      loadAddon: () => Promise.resolve(createFakeKeyringAddon({ available: false }).addon),
      allowKeyFile: true,
    });
    await writeFile(settings.keyFilePath, '{"format":1,"secrets":{}}');
    await chmod(settings.keyFilePath, 0o644);

    // Act
    const act = chooseSecureStorage(settings);

    // Assert
    await expect(act).rejects.toThrow(KeyFileInsecureError);
  });
});

describe('requireSecureStorage', () => {
  it('given a chosen storage, when required, then answers it', async () => {
    // Arrange
    const choice = await chooseSecureStorage(await options({}));

    // Act
    const storage = requireSecureStorage(choice);

    // Assert
    expect(storage).toBe(choice.storage);
  });

  it('given no storage, when required, then fails naming the opt-in', () => {
    // Act
    const act = () => requireSecureStorage({ keychain: 'unavailable', backend: 'none', storage: null });

    // Assert
    expect(act).toThrow(SecureStorageUnavailableError);
    expect(act).toThrow(
      'There is no system keychain. To keep the keys in a file readable only by you, which is weaker, set MOSAIC_CLI_KEY_FILE=1.',
    );
  });
});
