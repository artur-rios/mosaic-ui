import {
  AgentDeviceRefusedError,
  isMosaicError,
  ProjectKeyInvalidError,
  ProjectKeyRequiredError,
  ProjectKeyTakenError,
  ProjectKeyTooLongError,
  ProjectNameRequiredError,
  ProjectNameTakenError,
  VaultLockedError,
  type CreateProject,
  type Project,
  type Projects,
  type SyncState,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the projects could not be read, in the terms the screen speaks. */
export type ProjectsProblem = { kind: 'locked' } | { kind: 'unavailable' };

/** Why a project was not created (AF-01 to AF-04): what to say, by the field it is about, if any. */
export interface CreateProjectProblem {
  field: 'name' | 'key' | null;
  message: string;
}

export interface ProjectsState {
  /** Whether there are projects here: not without a vault to sync, until UC-54 lets a vault be kept on the device. */
  available: boolean;
  /** The projects, the Inbox first, then by name (FR-PJ-09), once read; null before. */
  projects: Project[] | null;
  loadProblem: ProjectsProblem | null;
  /** Whether a project is being created. */
  creating: boolean;
  /** Why the last project was not created. */
  createProblem: CreateProjectProblem | null;
  /** Reads the projects (step 1). */
  load: () => Promise<void>;
  /** The key suggested for `name` (step 2); empty when none can be made from it. */
  suggestKey: (name: string) => Promise<string>;
  /** Creates a project (step 3), then reads the list again; answers it, or null when refused, saying why. */
  create: (input: CreateProject) => Promise<Project | null>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

/** The part of sync the list follows: a finished sync may have brought other devices' projects. */
export interface ProjectsSyncSource {
  subscribe(listener: (state: SyncState) => void): () => void;
}

export interface ProjectsStoreOptions {
  /** The vault's projects; null when the app has no vault (no server, until UC-54). */
  projects: (() => Projects) | null;
  sync: ProjectsSyncSource | null;
}

const NAME_ERRORS = [ProjectNameRequiredError, ProjectNameTakenError];
const KEY_ERRORS = [ProjectKeyRequiredError, ProjectKeyTooLongError, ProjectKeyInvalidError, ProjectKeyTakenError];

const LOCKED = "The vault's keys are not on this device: unlock the vault to create a project.";
const UNAVAILABLE = 'The project cannot be created right now. Try again.';

function createProblemOf(error: unknown): CreateProjectProblem {
  if (NAME_ERRORS.some((type) => error instanceof type)) {
    return { field: 'name', message: (error as Error).message };
  }
  if (KEY_ERRORS.some((type) => error instanceof type)) {
    return { field: 'key', message: (error as Error).message };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { field: null, message: error.message };
  }
  if (error instanceof VaultLockedError) {
    return { field: null, message: LOCKED };
  }
  return { field: null, message: isMosaicError(error) ? error.message : UNAVAILABLE };
}

/**
 * The projects list and creating a project on screen (UC-28). Read again whenever a sync finished: what another device
 * created shows, and two projects two devices created offline with one name or key are settled, the younger numbered
 * (Projects.settle), so every device and the CLI address one project by each key.
 */
export function createProjectsStore({ projects, sync }: ProjectsStoreOptions): StoreApi<ProjectsState> {
  // Only the latest reading started may show; forgetting outdates every reading under way.
  let readings = 0;
  const store = createStore<ProjectsState>()((set, get) => ({
    available: projects !== null,
    projects: null,
    loadProblem: null,
    creating: false,
    createProblem: null,

    async load() {
      if (projects === null) {
        return;
      }
      const reading = ++readings;
      try {
        const listed = await projects().list();
        if (reading === readings) {
          set({ projects: listed, loadProblem: null });
        }
      } catch (error) {
        if (reading === readings) {
          set({ loadProblem: error instanceof VaultLockedError ? { kind: 'locked' } : { kind: 'unavailable' } });
        }
      }
    },

    async suggestKey(name) {
      if (projects === null) {
        return '';
      }
      return projects()
        .suggestKey(name)
        .catch(() => '');
    },

    async create(input) {
      if (projects === null || get().creating) {
        return null;
      }
      set({ creating: true, createProblem: null });
      try {
        return await projects().create(input);
      } catch (error) {
        set({ createProblem: createProblemOf(error) });
        return null;
      } finally {
        set({ creating: false });
        await get().load();
      }
    },

    forget() {
      readings += 1;
      set({ projects: null, loadProblem: null, creating: false, createProblem: null });
    },
  }));
  // A finished sync may have brought other devices' projects: those created with a name or key taken here are settled.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (projects === null || state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    void projects()
      .settle()
      // Locked meanwhile, or the records unreadable: the next sync settles them.
      .catch(() => 0)
      .then(() => store.getState().load());
  });
  return store;
}
