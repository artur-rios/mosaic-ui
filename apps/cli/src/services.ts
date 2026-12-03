import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createRecordStore, MosaicError, type MigrationReport, type RecordStore, type VaultStore } from '@mosaic/core';
import { NodeVaultStore, openNodeSqlite } from '@mosaic/core/node';

import { buildConfig } from './build-config';
import { resolveDataDir } from './platform/data-dir';
import { DataFolderUnusableError } from './platform/errors';
import { defaultAddonEnvironment, loadKeyringAddon, type KeyringAddon } from './platform/keyring-addon';
import { chooseSecureStorage, KEY_FILE_OPT_IN, type SecureStorageChoice } from './platform/secure-storage';
import { version } from './version';

/** The CLI's data folder, opened: its database migrated (IR-13) and its copy of the vault. */
export interface DataFolder {
  dataDir: string;
  store: RecordStore;
  vault: VaultStore;
  /** What opening it applied. */
  migration: MigrationReport;
  close(): void;
}

/** What the commands reach the platform through, so their tests can stand in for it. */
export interface Services {
  readonly version: string;
  /** The default server, from the build (VITE_MOSAIC_API_URL), or null. */
  readonly serverUrl: string | null;
  openDataFolder(): Promise<DataFolder>;
  chooseSecureStorage(warn: (code: string, message: string) => void): Promise<SecureStorageChoice>;
}

export interface NodeServicesOptions {
  env: Readonly<Record<string, string | undefined>>;
  platform: NodeJS.Platform;
  homedir: string;
  loadAddon?: () => Promise<KeyringAddon>;
}

export function createNodeServices(options: NodeServicesOptions): Services {
  const dataDir = () => resolveDataDir(options);
  const loadAddon = options.loadAddon ?? (() => loadKeyringAddon(defaultAddonEnvironment()));

  return {
    version,
    serverUrl: buildConfig.serverUrl,

    async openDataFolder() {
      const folder = dataDir();
      let sqlite;
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        sqlite = openNodeSqlite(join(folder, 'mosaic.db'));
      } catch (error) {
        throw new DataFolderUnusableError(folder, { cause: error });
      }
      const store = createRecordStore(sqlite.executor);
      let migration: MigrationReport;
      try {
        migration = await store.migrate();
      } catch (error) {
        sqlite.close();
        throw error instanceof MosaicError ? error : new DataFolderUnusableError(folder, { cause: error });
      }
      return {
        dataDir: folder,
        store,
        vault: new NodeVaultStore(join(folder, 'vault')),
        migration,
        close: () => {
          sqlite.close();
        },
      };
    },

    chooseSecureStorage(warn) {
      return chooseSecureStorage({
        loadAddon,
        keyFilePath: join(dataDir(), 'keys.json'),
        allowKeyFile: options.env[KEY_FILE_OPT_IN] === '1',
        warn,
      });
    },
  };
}
