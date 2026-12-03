import type { PlatformAdapters } from '../services';
import { BrowserStorageUnavailableError } from '../errors';
import { OpfsVaultStore, type OpfsDirectoryHandle } from './opfs-vault-store';
import { WebNotifier, browserNotificationApi } from './web-notifier';
import { WebSecureStorage } from './web-secure-storage';
import { WebSqlExecutor, type SqlWorkerPort } from './web-sql-executor';

/** The part of the browser's StorageManager the web platform uses. */
export interface BrowserStorage {
  getDirectory(): Promise<OpfsDirectoryHandle>;
  persist(): Promise<boolean>;
}

export interface WebPlatformOptions {
  storage: BrowserStorage | undefined;
  indexedDB?: IDBFactory;
  subtle?: SubtleCrypto;
  /** Starts the SQLite worker. */
  startSqlWorker?: () => SqlWorkerPort;
}

/**
 * The browser's storage manager when it offers the Origin Private File System: an insecure page has none, and an
 * old browser one without getDirectory.
 */
export function browserStorage(navigator: { storage?: unknown }): BrowserStorage | undefined {
  const storage = navigator.storage as Partial<BrowserStorage> | undefined;
  return typeof storage?.getDirectory === 'function' && typeof storage.persist === 'function'
    ? (storage as BrowserStorage)
    : undefined;
}

function startSqliteWorker(): SqlWorkerPort {
  return new Worker(new URL('./sqlite.worker.ts', import.meta.url), { type: 'module', name: 'mosaic-sqlite' });
}

/**
 * The web version's implementations (IR-12): SQLite in WebAssembly and the vault's files on the Origin Private
 * File System, secrets wrapped by a non-extractable key in IndexedDB, and the browser's notifications.
 */
export function createWebPlatform(options: WebPlatformOptions): PlatformAdapters {
  const { storage } = options;
  return {
    kind: 'web',
    openSqlExecutor: () => Promise.resolve(new WebSqlExecutor((options.startSqlWorker ?? startSqliteWorker)())),
    async openVaultStore() {
      if (storage === undefined) {
        throw new BrowserStorageUnavailableError();
      }
      // Asks the browser not to evict the vault when space runs short; it may say no, and the vault still works.
      await storage.persist().catch(() => false);
      const root = await storage.getDirectory();
      return new OpfsVaultStore(await root.getDirectoryHandle('vault', { create: true }));
    },
    openSecureStorage: () => WebSecureStorage.open({ indexedDB: options.indexedDB, subtle: options.subtle }),
    notifier: new WebNotifier(browserNotificationApi()),
  };
}
