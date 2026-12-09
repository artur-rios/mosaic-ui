import { VaultLockedError, type Notes, type VaultDrawing } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** Why the drawings could not be read, in the terms the screen speaks. */
export type DrawingsProblem = { kind: 'locked' } | { kind: 'unavailable' };

export interface DrawingsState {
  /** Whether there are drawings here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The vault's drawings by path, once read; null before. */
  drawings: VaultDrawing[] | null;
  loadProblem: DrawingsProblem | null;
  load: () => Promise<void>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface DrawingsStoreOptions {
  notes: (() => Pick<Notes, 'drawings'>) | null;
  /** The sync, after which the list is read again: another device's drawings show. */
  sync: ProjectsSyncSource | null;
}

/**
 * The vault's drawings on screen (UC-38, FR-TD-08: the Today dashboard links to them), as `mosaic drawing list` lists
 * them: read when the list opens, and again after each sync that finished. Only the latest reading started shows.
 */
export function createDrawingsStore({ notes, sync }: DrawingsStoreOptions): StoreApi<DrawingsState> {
  let readings = 0;

  async function read(service: () => Pick<Notes, 'drawings'>): Promise<void> {
    const reading = ++readings;
    try {
      const drawings = await service().drawings();
      if (reading === readings) {
        store.setState({ drawings, loadProblem: null });
      }
    } catch (error) {
      if (reading === readings) {
        store.setState({
          drawings: null,
          loadProblem: error instanceof VaultLockedError ? { kind: 'locked' } : { kind: 'unavailable' },
        });
      }
    }
  }

  const store = createStore<DrawingsState>()((set) => ({
    available: notes !== null,
    drawings: null,
    loadProblem: null,

    async load() {
      if (notes !== null) {
        await read(notes);
      }
    },

    forget() {
      readings += 1;
      set({ drawings: null, loadProblem: null });
    },
  }));

  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (notes !== null && store.getState().drawings !== null) {
      void read(notes);
    }
  });
  return store;
}
