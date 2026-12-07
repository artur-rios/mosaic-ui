import { TrashEntryNotFoundError, VaultLockedError, type Notes, type SyncState, type TrashEntry } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the Trash could not be read, or an entry not restored, in the terms the screen speaks. */
export type TrashProblem =
  /** The entry is no longer in the Trash: restored or purged meanwhile, here or on another device. */
  | { kind: 'not-found' }
  /** The vault's keys are not on this device: it was locked or signed out meanwhile. */
  | { kind: 'locked' }
  /** The vault folder or the database failed. */
  | { kind: 'unavailable' };

/**
 * What the last restoring brought back (UC-51 step 3): the entry, where it was and where it is now, how many files and
 * folders came with it, and the files numbered because their names were taken since (AF-01).
 */
export interface TrashRestored {
  kind: string;
  from: string;
  path: string;
  files: number;
  folders: number;
  renamed: { from: string; to: string }[];
}

export interface TrashState {
  /** Whether there is a Trash here: not without a vault to sync, until UC-54 lets a vault be kept on the device. */
  available: boolean;
  /** The Trash's entries, the latest deleted first, once read; null before. */
  entries: TrashEntry[] | null;
  /** Why the Trash could not be read. */
  loadProblem: TrashProblem | null;
  /** The entry being restored, by its identifier; null when none is. */
  restoring: string | null;
  /** What the last restoring brought back. */
  restored: TrashRestored | null;
  /** Why the last restoring did nothing. */
  restoreProblem: TrashProblem | null;
  /** Reads the Trash (step 1). */
  load: () => Promise<void>;
  /** Restores the entry `id` (steps 2 and 3), then reads the Trash again; answers whether it did. */
  restore: (id: string) => Promise<boolean>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

/** The part of sync the Trash follows: a finished sync may have brought other devices' deletions and restorings. */
export interface TrashSyncSource {
  subscribe(listener: (state: SyncState) => void): () => void;
}

export interface TrashStoreOptions {
  /** The vault's notes, which hold its Trash; null when the app has no vault (no server, until UC-54). */
  notes: (() => Notes) | null;
  sync: TrashSyncSource | null;
  /** Something came back: the notes read their tree again. */
  onRestored?: () => void;
}

function problemOf(error: unknown): TrashProblem {
  if (error instanceof TrashEntryNotFoundError) {
    return { kind: 'not-found' };
  }
  if (error instanceof VaultLockedError) {
    return { kind: 'locked' };
  }
  return { kind: 'unavailable' };
}

/**
 * The Trash on screen (UC-51, FR-TR-02, FR-TR-03): its entries, restoring one, what came back and why nothing did; read
 * again whenever a sync finished, so what another device deleted or restored shows.
 */
export function createTrashStore({ notes, sync, onRestored }: TrashStoreOptions): StoreApi<TrashState> {
  const store = createStore<TrashState>()((set, get) => ({
    available: notes !== null,
    entries: null,
    loadProblem: null,
    restoring: null,
    restored: null,
    restoreProblem: null,

    async load() {
      if (notes === null) {
        return;
      }
      try {
        set({ entries: await notes().trashEntries(), loadProblem: null });
      } catch (error) {
        set({ loadProblem: problemOf(error) });
      }
    },

    async restore(id) {
      if (notes === null || get().restoring !== null) {
        return false;
      }
      set({ restoring: id, restored: null, restoreProblem: null });
      try {
        const result = await notes().restore(id);
        set({
          restored: {
            kind: result.kind,
            from: result.from,
            path: result.path,
            files: result.files.length,
            folders: result.folders.length,
            renamed: result.renamed,
          },
        });
        onRestored?.();
        return true;
      } catch (error) {
        set({ restoreProblem: problemOf(error) });
        return false;
      } finally {
        set({ restoring: null });
        await get().load();
      }
    },

    forget() {
      set({ entries: null, loadProblem: null, restoring: null, restored: null, restoreProblem: null });
    },
  }));
  // A finished sync may have brought other devices' deletions and restorings.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status === 'synced' && at !== lastSynced) {
      lastSynced = at;
      void store.getState().load();
    }
  });
  return store;
}
