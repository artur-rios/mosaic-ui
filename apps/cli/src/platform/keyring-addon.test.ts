import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createFakeKeyringAddon } from './fake-keyring-addon';
import {
  KeychainNotLoadedError,
  addonFileName,
  defaultAddonEnvironment,
  loadKeyringAddon,
  type AddonEnvironment,
} from './keyring-addon';

const addon = createFakeKeyringAddon({ available: true }).addon;

function environment(overrides: Partial<AddonEnvironment>) {
  const requireFrom = vi.fn<(path: string) => unknown>(() => addon);
  const importPackage = vi.fn((): Promise<unknown> => Promise.resolve(addon));
  const env: AddonEnvironment = {
    isSea: false,
    execPath: '/opt/mosaic/mosaic',
    platform: 'linux',
    arch: 'x64',
    requireFrom,
    importPackage,
    ...overrides,
  };
  return { env, requireFrom, importPackage };
}

describe('addonFileName', () => {
  it.each([
    ['linux', 'x64', 'keyring.linux-x64-gnu.node'],
    ['win32', 'x64', 'keyring.win32-x64-msvc.node'],
    ['linux', 'arm64', null],
    ['darwin', 'x64', null],
  ] as const)('given %s on %s, when named, then answers %s', (platform, arch, expected) => {
    // Act
    const name = addonFileName(platform, arch);

    // Assert
    expect(name).toBe(expected);
  });
});

describe('loadKeyringAddon', () => {
  it('given a single executable, when loaded, then requires the add-on beside the executable', async () => {
    // Arrange
    const { env, requireFrom, importPackage } = environment({ isSea: true });

    // Act
    const loaded = await loadKeyringAddon(env);

    // Assert
    expect(loaded).toBe(addon);
    expect(requireFrom).toHaveBeenCalledExactlyOnceWith(join('/opt/mosaic', 'keyring.linux-x64-gnu.node'));
    expect(importPackage).not.toHaveBeenCalled();
  });

  it('given a single executable without its add-on, when loaded, then fails as not loaded', async () => {
    // Arrange
    const { env } = environment({
      isSea: true,
      requireFrom: () => {
        throw new Error('Cannot find module');
      },
    });

    // Act
    const act = loadKeyringAddon(env);

    // Assert
    await expect(act).rejects.toThrow(KeychainNotLoadedError);
    await expect(act).rejects.toMatchObject({ code: 'keychain-not-loaded' });
  });

  it('given a single executable for a platform without an add-on, when loaded, then fails as not loaded', async () => {
    // Arrange
    const { env, requireFrom } = environment({ isSea: true, platform: 'darwin' });

    // Act
    const act = loadKeyringAddon(env);

    // Assert
    await expect(act).rejects.toThrow(KeychainNotLoadedError);
    expect(requireFrom).not.toHaveBeenCalled();
  });

  it('given a run from the workspace, when loaded, then imports the package', async () => {
    // Arrange
    const { env, requireFrom } = environment({ isSea: false });

    // Act
    const loaded = await loadKeyringAddon(env);

    // Assert
    expect(loaded).toBe(addon);
    expect(requireFrom).not.toHaveBeenCalled();
  });

  it('given a package that fails to load, when loaded, then fails as not loaded', async () => {
    // Arrange
    const { env } = environment({ importPackage: () => Promise.reject(new Error('no binding')) });

    // Act
    const act = loadKeyringAddon(env);

    // Assert
    await expect(act).rejects.toThrow(KeychainNotLoadedError);
  });

  it('given something without AsyncEntry, when loaded, then fails as not loaded', async () => {
    // Arrange
    const { env } = environment({ importPackage: () => Promise.resolve({}) });

    // Act
    const act = loadKeyringAddon(env);

    // Assert
    await expect(act).rejects.toThrow(KeychainNotLoadedError);
  });

  it('given this process, when the real add-on is loaded from the workspace, then it offers keychain entries', async () => {
    // Act
    const loaded = await loadKeyringAddon(defaultAddonEnvironment());

    // Assert
    expect(typeof loaded.AsyncEntry).toBe('function');
  });

  it('given this process, when its environment is read, then it is not a single executable', () => {
    // Act
    const env = defaultAddonEnvironment();

    // Assert
    expect(env.isSea).toBe(false);
    expect(env.execPath).toBe(process.execPath);
  });
});
