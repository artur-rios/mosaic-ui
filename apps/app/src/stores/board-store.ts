import { VaultLockedError, type Project, type ProjectBoard, type Projects, type RenameProject } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { projectProblemOf, type ProjectFormProblem, type ProjectsSyncSource } from './projects-store';

/** Why a board is not shown, in the terms the screen speaks. */
export type BoardProblem = { kind: 'not-found' } | { kind: 'locked' } | { kind: 'unavailable' };

export interface BoardState {
  /** Whether there are projects here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The key the board was last opened by; null before. */
  opened: string | null;
  /** The board open, once read; null before, or when it is not shown. */
  board: ProjectBoard | null;
  problem: BoardProblem | null;
  /** Whether the open project is being renamed. */
  renaming: boolean;
  /** Why the open project was not renamed (UC-29 AF-01, AF-02), by its field, or of the device. */
  renameProblem: ProjectFormProblem | null;
  /**
   * Opens the board of the project with the key `key` (UC-28 step 4). The board open stays on screen while it is read
   * again when its project has that key now, as once it was given it.
   */
  open: (key: string) => Promise<void>;
  /**
   * Renames the open project, gives it another key, or both (UC-29), then reads its board again; answers the project, or
   * null when refused, saying why.
   */
  rename: (changes: RenameProject) => Promise<Project | null>;
  /** The rename was given up: its refusal is no longer said. */
  clearRenameProblem: () => void;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

export interface BoardStoreOptions {
  projects: (() => Projects) | null;
  sync: ProjectsSyncSource | null;
}

const RENAMING = {
  locked: "The vault's keys are not on this device: unlock the vault to rename a project.",
  unavailable: 'The project cannot be renamed right now. Try again.',
};

/**
 * A project's board on screen (UC-28 step 4): its columns, first to last, through its Board view, and renaming its
 * project (UC-29). The cards come with the work items (UC-32 to UC-34). Read again whenever a sync finished, by the
 * project's identifier, so a board stays open when its project is given another key on another device or settled under
 * a numbered one.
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

  const store = createStore<BoardState>()((set, get) => ({
    available: projects !== null,
    opened: null,
    board: null,
    problem: null,
    renaming: false,
    renameProblem: null,

    async open(key) {
      const shown = get().board;
      if (shown?.project.key === key) {
        set({ opened: key });
        await read(shown.project.id);
        return;
      }
      projectId = null;
      set({ opened: key, board: null, problem: null, renameProblem: null });
      await read(key);
    },

    async rename(changes) {
      const id = projectId;
      if (projects === null || id === null || get().renaming) {
        return null;
      }
      set({ renaming: true, renameProblem: null });
      try {
        return await projects().rename(id, changes);
      } catch (error) {
        set({ renameProblem: projectProblemOf(error, RENAMING) });
        return null;
      } finally {
        set({ renaming: false });
        await read(id);
      }
    },

    clearRenameProblem() {
      set({ renameProblem: null });
    },

    forget() {
      readings += 1;
      projectId = null;
      set({ opened: null, board: null, problem: null, renaming: false, renameProblem: null });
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
