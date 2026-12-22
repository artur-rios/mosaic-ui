import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { isSea } from 'node:sea';

import { MosaicError } from '@mosaic/core';

// @napi-rs/keyring reaches the OS keychain through a native add-on. The single executable cannot carry one inside,
// so the build ships the platform's `.node` file beside `mosaic` (`mosaic.exe`), and the executable loads it from
// its own folder. Run from the workspace (tests, `node dist/mosaic.cjs`), the package loads its add-on itself.

/** The parts of @napi-rs/keyring's AsyncEntry the CLI uses. */
export interface KeyringEntry {
  getPassword(): Promise<string | null>;
  setPassword(password: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}

export interface KeyringEntryOptions {
  linux?: { store?: 'secret-service' | 'keyutils' };
}

export interface KeyringAddon {
  AsyncEntry: new (service: string, username: string, options?: KeyringEntryOptions) => KeyringEntry;
}

export interface AddonEnvironment {
  isSea: boolean;
  execPath: string;
  platform: NodeJS.Platform;
  arch: string;
  requireFrom(path: string): unknown;
  importPackage(): Promise<unknown>;
}

/** The keychain's add-on could not be loaded: the `.node` file beside the executable is missing or broken. */
export class KeychainNotLoadedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('keychain-not-loaded', "The keychain's add-on could not be loaded beside the mosaic executable.", options);
  }
}

/** The add-on file the build ships beside the executable for a platform, or null where there is none. */
export function addonFileName(platform: NodeJS.Platform, arch: string): string | null {
  if (arch !== 'x64') {
    return null;
  }
  if (platform === 'linux') {
    return 'keyring.linux-x64-gnu.node';
  }
  if (platform === 'win32') {
    return 'keyring.win32-x64-msvc.node';
  }
  return null;
}

export function defaultAddonEnvironment(): AddonEnvironment {
  return {
    isSea: isSea(),
    execPath: process.execPath,
    platform: process.platform,
    arch: process.arch,
    requireFrom: (path): unknown => createRequire(process.execPath)(path) as unknown,
    importPackage: () => import('@napi-rs/keyring'),
  };
}

function isAddon(value: unknown): value is KeyringAddon {
  return typeof (value as Partial<KeyringAddon> | null)?.AsyncEntry === 'function';
}

export async function loadKeyringAddon(environment: AddonEnvironment): Promise<KeyringAddon> {
  let loaded: unknown;
  try {
    if (environment.isSea) {
      const name = addonFileName(environment.platform, environment.arch);
      if (name === null) {
        throw new KeychainNotLoadedError();
      }
      loaded = environment.requireFrom(join(dirname(environment.execPath), name));
    } else {
      loaded = await environment.importPackage();
    }
  } catch (error) {
    throw error instanceof KeychainNotLoadedError ? error : new KeychainNotLoadedError({ cause: error });
  }
  if (!isAddon(loaded)) {
    throw new KeychainNotLoadedError();
  }
  return loaded;
}
