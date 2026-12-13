import type { Keeping } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { PlatformKind } from '../platform/detect';

/** Where the data is kept, as the settings show it (UC-54 AF-04): the answer, and the vault folder. */
export interface WhereKeptState {
  keeping: Keeping | null;
  platform: PlatformKind;
  /** The vault folder, as the User reads it; null until read, and on the web, whose vault is in the browser. */
  vaultFolder: string | null;
  /** Reads the vault folder again. */
  load: () => Promise<void>;
}

export interface WhereKeptStoreOptions {
  keeping: Keeping | null;
  platform: PlatformKind;
  vaultFolder: (() => Promise<string>) | null;
}

export function createWhereKeptStore({
  keeping,
  platform,
  vaultFolder,
}: WhereKeptStoreOptions): StoreApi<WhereKeptState> {
  return createStore<WhereKeptState>()((set) => ({
    keeping,
    platform,
    vaultFolder: null,
    async load() {
      if (vaultFolder === null) {
        return;
      }
      set({ vaultFolder: await vaultFolder().catch(() => null) });
    },
  }));
}
