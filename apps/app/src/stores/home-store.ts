import { isMosaicError, type ServerAbout } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** What the home screen says about the configured server. */
export type ServerStatus =
  | { state: 'not-configured' }
  | { state: 'checking'; url: string }
  | { state: 'reachable'; url: string; version: string }
  /** `code` is the MosaicError's code, or `unexpected`. */
  | { state: 'unreachable'; url: string; code: string };

export interface HomeState {
  server: ServerStatus;
  /** Asks the server for `/api/about`; settles once the status says how that went. */
  checkServer: () => Promise<void>;
}

export interface HomeStoreOptions {
  serverUrl: string | null;
  /** The server remote's `about`, or null when no server is configured. */
  aboutServer: (() => Promise<ServerAbout>) | null;
}

/** The home screen's store: the placeholder of the foundation, until the Today dashboard replaces it. */
export function createHomeStore({ serverUrl, aboutServer }: HomeStoreOptions): StoreApi<HomeState> {
  return createStore<HomeState>()((set) => ({
    server:
      serverUrl === null || aboutServer === null ? { state: 'not-configured' } : { state: 'checking', url: serverUrl },
    async checkServer() {
      if (serverUrl === null || aboutServer === null) {
        return;
      }
      set({ server: { state: 'checking', url: serverUrl } });
      try {
        const about = await aboutServer();
        set({ server: { state: 'reachable', url: serverUrl, version: about.version } });
      } catch (error) {
        set({
          server: { state: 'unreachable', url: serverUrl, code: isMosaicError(error) ? error.code : 'unexpected' },
        });
      }
    },
  }));
}
