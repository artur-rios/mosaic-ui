import { MosaicError, type Keeping } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { PlatformKind } from '../platform/detect';

/** Dropbox as the settings manage it (UC-57 AF-03, AF-04): connected on this device or not, and changing that. */
export interface WhereKeptDropbox {
  /** Whether this device holds Dropbox's tokens. */
  connected: () => Promise<boolean>;
  /** Revokes the tokens when Dropbox answers, and removes them from this device in any case: answers whether revoked. */
  disconnect: () => Promise<boolean>;
  /** Connects Dropbox again; null in a build without the app key. The web version leaves for Dropbox's page. */
  connect: (() => Promise<void>) | null;
}

/** Where the data is kept, as the settings show it (UC-54 AF-04): the answer, and the vault folder. */
export interface WhereKeptState {
  keeping: Keeping | null;
  platform: PlatformKind;
  /** The vault folder, as the User reads it; null until read, and on the web, whose vault is in the browser. */
  vaultFolder: string | null;
  /** Through Dropbox: whether this device is connected to it; null until read, or when the vault is kept otherwise. */
  dropboxConnected: boolean | null;
  /** Whether Dropbox is being connected or disconnected. */
  dropboxBusy: boolean;
  /** What the last connection or disconnection said; null when there is nothing to say. */
  dropboxMessage: string | null;
  /** Reads the vault folder again, and whether Dropbox is connected. */
  load: () => Promise<void>;
  /** Disconnects Dropbox on this device (AF-04): the vault stays here, unsynced. */
  disconnectDropbox: () => Promise<void>;
  /** Connects Dropbox again (AF-03, AF-04): the changes waiting go at the next sync. */
  connectDropbox: () => Promise<void>;
}

export interface WhereKeptStoreOptions {
  keeping: Keeping | null;
  platform: PlatformKind;
  vaultFolder: (() => Promise<string>) | null;
  /** Dropbox, when the vault is kept through it. */
  dropbox?: WhereKeptDropbox | null;
  /** Dropbox was connected or disconnected: sync goes, or says it cannot. */
  onDropboxChanged?: () => void;
}

export function createWhereKeptStore({
  keeping,
  platform,
  vaultFolder,
  dropbox = null,
  onDropboxChanged,
}: WhereKeptStoreOptions): StoreApi<WhereKeptState> {
  return createStore<WhereKeptState>()((set, get) => ({
    keeping,
    platform,
    vaultFolder: null,
    dropboxConnected: null,
    dropboxBusy: false,
    dropboxMessage: null,
    async load() {
      if (dropbox !== null) {
        set({ dropboxConnected: await dropbox.connected().catch(() => false) });
      }
      if (vaultFolder === null) {
        return;
      }
      set({ vaultFolder: await vaultFolder().catch(() => null) });
    },
    async disconnectDropbox() {
      if (dropbox === null || get().dropboxBusy) {
        return;
      }
      set({ dropboxBusy: true, dropboxMessage: null });
      const revoked = await dropbox.disconnect().catch(() => false);
      set({
        dropboxBusy: false,
        dropboxConnected: false,
        dropboxMessage: revoked
          ? 'Dropbox is disconnected: this device no longer reaches it. The vault stays here, unsynced, until you connect Dropbox again.'
          : 'Dropbox could not be reached to revoke the access, but this device forgot it: the vault stays here, unsynced, until you connect Dropbox again. You can remove Mosaic from the apps connected in your Dropbox account.',
      });
      onDropboxChanged?.();
    },
    async connectDropbox() {
      if (dropbox?.connect === null || dropbox === null || get().dropboxBusy) {
        return;
      }
      set({ dropboxBusy: true, dropboxMessage: null });
      try {
        await dropbox.connect();
        set({ dropboxBusy: false, dropboxConnected: true, dropboxMessage: 'Dropbox is connected: syncing goes on.' });
        onDropboxChanged?.();
      } catch (error) {
        set({
          dropboxBusy: false,
          dropboxMessage: error instanceof MosaicError ? error.message : 'Dropbox could not be connected: try again.',
        });
      }
    },
  }));
}
