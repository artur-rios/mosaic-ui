import { createStore, type StoreApi } from 'zustand/vanilla';

/** A newer release the updater found, its signature checked against the build's public key (IR-17). */
export interface AvailableUpdate {
  version: string;
  downloadAndInstall: () => Promise<void>;
}

/** The updater plugin's check (@tauri-apps/plugin-updater): the newer release, or null when this is the latest. */
export interface Updater {
  check: () => Promise<AvailableUpdate | null>;
}

export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'available'; version: string }
  | { state: 'installing'; version: string }
  | { state: 'installed'; version: string }
  | { state: 'failed'; version: string };

export interface UpdateState {
  status: UpdateStatus;
  /** Looks for a newer release; a manifest that cannot be fetched or verified offers nothing. */
  check: () => Promise<void>;
  /** Installs the release offered; the new version runs once Mosaic restarts. */
  install: () => Promise<void>;
}

/**
 * The updates of the Windows and Linux apps. `updater` is null where there is none: the web version and Android,
 * whose updates come from elsewhere, and builds without the updater's public key.
 */
export function createUpdateStore(updater: Updater | null): StoreApi<UpdateState> {
  let offered: AvailableUpdate | null = null;
  return createStore<UpdateState>()((set) => ({
    status: { state: 'idle' },
    check: async () => {
      if (updater === null) {
        return;
      }
      try {
        offered = await updater.check();
      } catch {
        offered = null;
      }
      set({ status: offered === null ? { state: 'idle' } : { state: 'available', version: offered.version } });
    },
    install: async () => {
      if (offered === null) {
        return;
      }
      const { version } = offered;
      set({ status: { state: 'installing', version } });
      try {
        await offered.downloadAndInstall();
        set({ status: { state: 'installed', version } });
      } catch {
        set({ status: { state: 'failed', version } });
      }
    },
  }));
}
