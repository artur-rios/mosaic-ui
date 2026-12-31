import type { PreferenceStorage } from '../../stores/theme-store';
import type { PlatformAdapters } from '../services';
import { cameraQrScanner, type CameraEnvironment } from '../camera-qr-scanner';
import { BrowserStorageUnavailableError } from '../errors';
import { downloadFile, downloadVaultFile } from './download-file';
import { createWebGoogleIdentity, type WebGoogleIdentityOptions } from './web-google-identity';
import { OpfsVaultStore, type OpfsDirectoryHandle } from './opfs-vault-store';
import { WebNotifier, browserNotificationApi } from './web-notifier';
import { WebSecureStorage } from './web-secure-storage';
import { WebSqlExecutor, type SqlWorkerPort } from './web-sql-executor';
import { webBillingPageOpener, type BillingBrowser } from './web-billing-page';

/** The part of the browser's StorageManager the web platform uses. */
export interface BrowserStorage {
  getDirectory(): Promise<OpfsDirectoryHandle>;
  persist(): Promise<boolean>;
}

/** The part of the browser's LockManager the web platform uses: one lock held across the origin's tabs. */
export interface BrowserLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

/** The lock every tab takes to renew the device session (UC-05), so two tabs never spend the same renewal token. */
export const SESSION_LOCK_NAME = 'mosaic.device-session';

export interface WebPlatformOptions {
  storage: BrowserStorage | undefined;
  indexedDB?: IDBFactory;
  subtle?: SubtleCrypto;
  /** Starts the SQLite worker. */
  startSqlWorker?: () => SqlWorkerPort;
  /** The page's origin, the tab's session storage and its navigation, for Google sign-in (UC-03). */
  google?: Omit<WebGoogleIdentityOptions, 'clientId'>;
  /** The page's origin, the tab's session storage and its navigation, for connecting Dropbox (UC-57). */
  dropbox?: {
    origin: string;
    storage: PreferenceStorage & { removeItem(key: string): void };
    assign: (url: string) => void;
  };
  /** The app's window, which opens the checkout and the customer area in a tab of their own (UC-72, UC-74). */
  billing?: BillingBrowser;
  /** The browser's locks, where it has them (a secure page); without them a tab serializes only its own renewals. */
  locks?: BrowserLocks;
  /** The browser's camera and the page's document, which read the pairing QR code (UC-11 step 3). */
  camera?: CameraEnvironment;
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
 * File System, the Trash area beside the vault there, secrets wrapped by a non-extractable key in IndexedDB, the
 * browser's notifications, Google sign-in through Google's page and a redirect back, with the web client, the device
 * session renewed under a lock the origin's tabs share, the vault's other files downloaded to be opened, as are the
 * images the app makes, and the pairing QR code read with the browser's camera.
 */
export function createWebPlatform(options: WebPlatformOptions): PlatformAdapters {
  const { storage, locks } = options;
  return {
    kind: 'web',
    ...(locks === undefined
      ? {}
      : { sessionLock: <T>(task: () => Promise<T>) => locks.request(SESSION_LOCK_NAME, () => task()) }),
    openSqlExecutor: () => Promise.resolve(new WebSqlExecutor((options.startSqlWorker ?? startSqliteWorker)())),
    async openVaultStore() {
      if (storage === undefined) {
        throw new BrowserStorageUnavailableError();
      }
      // Asks the browser not to evict the vault when space runs short; it may say no, and the vault still works. Not
      // awaited: Firefox asks the User first and answers only once they choose, which a dismissed prompt never does.
      void storage.persist().catch(() => false);
      const root = await storage.getDirectory();
      return new OpfsVaultStore(await root.getDirectoryHandle('vault', { create: true }));
    },
    // The Trash area (UC-50): trash/ beside vault/ in the origin's private files, never inside the vault.
    async openTrashStore() {
      if (storage === undefined) {
        throw new BrowserStorageUnavailableError();
      }
      const root = await storage.getDirectory();
      return new OpfsVaultStore(await root.getDirectoryHandle('trash', { create: true }));
    },
    openSecureStorage: () => WebSecureStorage.open({ indexedDB: options.indexedDB, subtle: options.subtle }),
    notifier: new WebNotifier(browserNotificationApi()),
    // A file that is not a note is downloaded (UC-23 AF-03): a page cannot hand it to another app.
    openVaultFile: downloadVaultFile,
    // An image the app made downloads (UC-27 step 2): a page cannot ask where to save it.
    saveFile: downloadFile,
    // The other device's QR code is read with the browser's camera, in the page (UC-11 step 3).
    ...(options.camera === undefined ? {} : { qrScanner: cameraQrScanner(options.camera) }),
    // The checkout opens in a tab of its own (UC-72 step 3), and so does the customer area (UC-74 step 1).
    ...(options.billing === undefined ? {} : { billingPage: webBillingPageOpener(options.billing) }),
    ...(options.dropbox === undefined
      ? {}
      : { dropboxAuthorization: { kind: 'redirect' as const, ...options.dropbox } }),
    googleIdentity: ({ webClientId }) =>
      webClientId === null || options.google === undefined
        ? null
        : createWebGoogleIdentity({ clientId: webClientId, ...options.google }),
  };
}
