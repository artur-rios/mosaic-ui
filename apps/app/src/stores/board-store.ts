import { VaultLockedError, type ProjectBoard, type Projects } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** Why a board is not shown, in the terms the screen speaks. */
export type BoardProblem = { kind: 'not-found' } | { kind: 'locked' } | { kind: 'unavailable' };

export interface BoardState {
  /** Whether there are projects here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The board open, once read; null before, or when it is not shown. */
  board: ProjectBoard | null;
  problem: BoardProblem | null;
  /** Opens the board of the project with the key `key` (UC-28 step 4). */
  open: (key: string) => Promise<void>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface BoardStoreOptions {
  projects: (() => Projects) | null;
  sync: ProjectsSyncSource | null;
}

/**
 * A project's board on screen (UC-28 step 4): its columns, first to last, through its Board view. The cards come with
 * the work items (UC-32 to UC-34). Read again whenever a sync finished, by the project's identifier, so a board stays
 * open when its project is given another key on another device or settled under a numbered one.
 */
export function createBoardStore({ projects, sync }: BoardStoreOptions): StoreApi<BoardState> {
  let readings = 0;
  let projectId: string | null = null;

  async function read(keyOrId: string): Promise<void> {
    if (projects === null) {
      return;
    }
    const reading = ++readings;
    try {
      const board = await projects().board(keyOrId);
      if (reading !== readings) {
        return;
      }
      projectId = board?.project.id ?? null;
      store.setState(board === null ? { board: null, problem: { kind: 'not-found' } } : { board, problem: null });
    } catch (error) {
      if (reading === readings) {
        store.setState({
          board: null,
          problem: error instanceof VaultLockedError ? { kind: 'locked' } : { kind: 'unavailable' },
        });
      }
    }
  }

  const store = createStore<BoardState>()((set) => ({
    available: projects !== null,
    board: null,
    problem: null,

    async open(key) {
      projectId = null;
      set({ board: null, problem: null });
      await read(key);
    },

    forget() {
      readings += 1;
      projectId = null;
      set({ board: null, problem: null });
    },
  }));
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (projectId !== null) {
      void read(projectId);
    }
  });
  return store;
}
