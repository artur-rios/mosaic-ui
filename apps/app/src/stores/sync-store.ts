import type { SyncReport, SyncState } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** The part of the sync engine the app's state follows. */
export interface SyncSource {
  readonly state: SyncState;
  subscribe(listener: (state: SyncState) => void): () => void;
  sync(): Promise<SyncReport>;
}

export interface SyncStoreState {
  /** Whether the vault syncs at all: not without a server, until a folder or a drive can be the remote (UC-56). */
  available: boolean;
  /** The sync state the header shows (UC-15 step 5): synced, offline with changes waiting, failing and why. */
  state: SyncState;
  /** Syncs now, rather than at the next change or retry; how it went shows in `state`. */
  syncNow: () => Promise<void>;
}

const IDLE: SyncState = { status: 'idle', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };

/** The sync state as the app shows it (UC-15), following the engine's. */
export function createSyncStore(sync: SyncSource | null): StoreApi<SyncStoreState> {
  const store = createStore<SyncStoreState>()(() => ({
    available: sync !== null,
    state: sync?.state ?? IDLE,
    syncNow: async () => {
      // A failure shows in the state the engine publishes.
      await sync?.sync().catch(() => undefined);
    },
  }));
  sync?.subscribe((state) => {
    store.setState({ state });
  });
  return store;
}
