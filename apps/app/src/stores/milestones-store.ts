import {
  AgentDeviceRefusedError,
  isMosaicError,
  MilestoneFieldError,
  MilestoneProjectNotIssueError,
  ProjectNotFoundError,
  VaultLockedError,
  type CreateMilestone,
  type EditMilestone,
  type Milestone,
  type Milestones,
  type Project,
  type Projects,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/**
 * Why a change of the milestones was not saved: under the form's field it is about (`title`, `description`, `dueDate`)
 * or of the form (`form`), or of a milestone of the list, by its id (AF-01).
 */
export interface MilestoneProblem {
  of: 'title' | 'description' | 'dueDate' | 'form' | { milestone: string };
  message: string;
}

/** Why an issue project's milestones could not be read. */
export type MilestonesLoadProblem =
  /** No project has that key now: it was renamed or deleted, here or on another device. */
  | 'not-found'
  /** The project is a normal one: milestones belong to issue projects (FR-IS-07). */
  | 'not-issue'
  /** The vault's keys are not on this device. */
  | 'locked'
  | 'unavailable';

export interface MilestonesState {
  /** Whether there are milestones here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The key of the issue project whose milestones are open; null when none is. */
  projectKey: string | null;
  /** That project, once read. */
  project: Project | null;
  /**
   * Its milestones (UC-65 step 1): the open first, by due date, those without one last, then by title; then the closed;
   * each with its progress (FR-IS-10). Null while unread.
   */
  milestones: Milestone[] | null;
  /** Why they could not be read. */
  loadProblem: MilestonesLoadProblem | null;
  /** Whether a change is being saved. */
  saving: boolean;
  /** Why the last change was not saved. */
  problem: MilestoneProblem | null;
  /** The milestone deleted here last, to the Trash: its title and how many issues it was cleared from (AF-02). */
  deleted: { title: string; issues: number } | null;
  /** Opens the milestones of the issue project `projectKey`. */
  open: (projectKey: string) => Promise<void>;
  /** Reads them again. */
  refresh: () => Promise<void>;
  /** Creates a milestone in the project open (step 2); answers whether it was, saying why not under its field (AF-01). */
  create: (input: CreateMilestone) => Promise<boolean>;
  /** Changes the milestone `id` (step 2): only the fields given. */
  edit: (id: string, changes: EditMilestone) => Promise<boolean>;
  /** Closes the milestone `id`, whether or not it has open issues, or reopens it (step 3, FR-IS-09). */
  setClosed: (id: string, closed: boolean) => Promise<boolean>;
  /** Deletes the milestone `id` to the Trash, clearing it from its issues, once the User confirmed it (AF-02). */
  remove: (id: string) => Promise<boolean>;
  /** The refusal was read, or the field it is about changed: it is no longer said. */
  clearProblem: () => void;
  /** The view was left, or the device signed out: nothing of the milestones stays. */
  forget: () => void;
}

export interface MilestonesStoreOptions {
  /** The issue projects' milestones; null when the app has no vault (no server, until UC-54). */
  milestones: (() => Milestones) | null;
  /** The projects, to name the one open. */
  projects: (() => Projects) | null;
  /** The sync, after which the milestones are read again, so other devices' changes and their issues' show. */
  sync: ProjectsSyncSource | null;
  /** A milestone changed or was deleted: the board open and the issues' details show it, the Trash lists a deleted one. */
  onChanged?: () => void;
}

const MILESTONES = {
  locked: "The vault's keys are not on this device: unlock the vault to change milestones.",
  unavailable: 'The milestones cannot be changed right now. Try again.',
};

function problemOf(error: unknown, of: MilestoneProblem['of']): MilestoneProblem {
  if (error instanceof MilestoneFieldError && error.field !== 'project') {
    return { of: error.field, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return { of, message: MILESTONES.locked };
  }
  if (error instanceof AgentDeviceRefusedError || isMosaicError(error)) {
    return { of, message: error.message };
  }
  return { of, message: MILESTONES.unavailable };
}

/** What a refusal of a milestone's change says, of the milestone as a whole: a roadmap's marker says it (UC-68). */
export function milestoneProblemOf(error: unknown): string {
  return problemOf(error, 'form').message;
}

function loadProblemOf(error: unknown): MilestonesLoadProblem {
  if (error instanceof ProjectNotFoundError) {
    return 'not-found';
  }
  if (error instanceof MilestoneProjectNotIssueError) {
    return 'not-issue';
  }
  if (error instanceof VaultLockedError) {
    return 'locked';
  }
  return 'unavailable';
}

/**
 * An issue project's milestones (UC-65, FR-IS-07 to FR-IS-11): listed with their state, due date and progress; created,
 * edited, closed, reopened and deleted to the Trash, one change at a time, each refusal said where it was made (AF-01);
 * read again after every sync, so what another device changed, and its issues' closing, shows (UC-63 AF-03).
 */
export function createMilestonesStore({
  milestones,
  projects,
  sync,
  onChanged,
}: MilestonesStoreOptions): StoreApi<MilestonesState> {
  // Readings overlap a change being saved: only the latest one started may show, and forgetting outdates them all.
  let readings = 0;

  async function read(): Promise<void> {
    const key = store.getState().projectKey;
    if (milestones === null || key === null) {
      return;
    }
    const reading = ++readings;
    try {
      const listed = await milestones().list(key);
      const project = (await projects?.().get(key)) ?? null;
      if (reading === readings && store.getState().projectKey === key) {
        store.setState({ milestones: listed, project, loadProblem: null });
      }
    } catch (error) {
      if (reading === readings && store.getState().projectKey === key) {
        store.setState({ loadProblem: loadProblemOf(error) });
      }
    }
  }

  const store = createStore<MilestonesState>()((set, get) => {
    /** Makes the change `work`, one at a time, then reads the list again; answers whether it was saved. */
    async function changing(of: MilestoneProblem['of'], work: (service: Milestones) => Promise<unknown>) {
      if (milestones === null || get().projectKey === null || get().saving) {
        return false;
      }
      set({ saving: true, problem: null, deleted: null });
      try {
        await work(milestones());
        onChanged?.();
        return true;
      } catch (error) {
        set({ problem: problemOf(error, of) });
        return false;
      } finally {
        set({ saving: false });
        await read();
      }
    }

    return {
      available: milestones !== null,
      projectKey: null,
      project: null,
      milestones: null,
      loadProblem: null,
      saving: false,
      problem: null,
      deleted: null,

      async open(projectKey) {
        if (get().projectKey !== projectKey) {
          readings += 1;
          set({ projectKey, project: null, milestones: null, loadProblem: null, problem: null, deleted: null });
        }
        await read();
      },

      refresh: read,

      create(input) {
        const key = get().projectKey;
        return changing('form', (service) => service.create(key ?? '', input));
      },

      edit(id, changes) {
        return changing('form', (service) => service.edit(id, changes));
      },

      setClosed(id, closed) {
        return changing({ milestone: id }, (service) => (closed ? service.close(id) : service.reopen(id)));
      },

      remove(id) {
        return changing({ milestone: id }, async (service) => {
          const { milestone, issues } = await service.delete(id);
          set({ deleted: { title: milestone.title, issues } });
        });
      },

      clearProblem() {
        set({ problem: null });
      },

      forget() {
        readings += 1;
        set({
          projectKey: null,
          project: null,
          milestones: null,
          loadProblem: null,
          saving: false,
          problem: null,
          deleted: null,
        });
      },
    };
  });
  // A finished sync may have brought another device's change to the milestones, or to their issues.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (store.getState().projectKey !== null && !store.getState().saving) {
      void read();
    }
  });
  return store;
}
