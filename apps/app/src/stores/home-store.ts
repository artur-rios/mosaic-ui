import { isMosaicError, type RecordStore, type ServerAbout } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** What the home screen says about the configured server. */
export type ServerStatus =
  | { state: 'not-configured' }
  /** The vault is kept on this device only (UC-54): there is no server to check. */
  | { state: 'kept-on-device' }
  | { state: 'checking'; url: string }
  | { state: 'reachable'; url: string; version: string }
  /** `code` is the MosaicError's code, or `unexpected`. */
  | { state: 'unreachable'; url: string; code: string };

/** What the home screen says about the device's database. */
export type LocalDataStatus =
  { state: 'opening' } | { state: 'ready'; schemaVersion: number } | { state: 'failed'; code: string };

export interface HomeState {
  server: ServerStatus;
  localData: LocalDataStatus;
  /** Asks the server for `/api/about`; settles once the status says how that went. */
  checkServer: () => Promise<void>;
  /** Opens the device's database (migrating it); settles once the status says how that went. */
  openLocalData: () => Promise<void>;
}

export interface HomeStoreOptions {
  serverUrl: string | null;
  /** Whether the vault is kept on this device only (UC-54). */
  keptOnDevice?: boolean;
  /** The server remote's `about`, or null when no server is configured. */
  aboutServer: (() => Promise<ServerAbout>) | null;
  openRecordStore: () => Promise<Pick<RecordStore, 'schemaVersion'>>;
}

function failureCode(error: unknown): string {
  return isMosaicError(error) ? error.code : 'unexpected';
}

/** The home screen's store: the placeholder of the foundation, until the Today dashboard replaces it. */
export function createHomeStore({
  serverUrl,
  keptOnDevice = false,
  aboutServer,
  openRecordStore,
}: HomeStoreOptions): StoreApi<HomeState> {
  return createStore<HomeState>()((set) => ({
    server: keptOnDevice
      ? { state: 'kept-on-device' }
      : serverUrl === null || aboutServer === null
        ? { state: 'not-configured' }
        : { state: 'checking', url: serverUrl },
    localData: { state: 'opening' },
    async checkServer() {
      if (serverUrl === null || aboutServer === null) {
        return;
      }
      set({ server: { state: 'checking', url: serverUrl } });
      try {
        const about = await aboutServer();
        set({ server: { state: 'reachable', url: serverUrl, version: about.version } });
      } catch (error) {
        set({ server: { state: 'unreachable', url: serverUrl, code: failureCode(error) } });
      }
    },
    async openLocalData() {
      set({ localData: { state: 'opening' } });
      try {
        const store = await openRecordStore();
        set({ localData: { state: 'ready', schemaVersion: await store.schemaVersion() } });
      } catch (error) {
        set({ localData: { state: 'failed', code: failureCode(error) } });
      }
    },
  }));
}
