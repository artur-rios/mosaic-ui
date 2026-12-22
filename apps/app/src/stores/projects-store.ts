import {
  AgentDeviceRefusedError,
  isMosaicError,
  ProjectKeyInvalidError,
  ProjectKeyRequiredError,
  ProjectKeyReservedError,
  ProjectKeyTakenError,
  ProjectKeyTooLongError,
  ProjectNameRequiredError,
  ProjectNameReservedError,
  ProjectNameTakenError,
  PROJECT_RECORD_KINDS,
  VaultLockedError,
  type CreateProject,
  type Project,
  type Projects,
  type RemoteChange,
  type SyncState,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why the projects could not be read, in the terms the screen speaks. */
export type ProjectsProblem = { kind: 'locked' } | { kind: 'unavailable' };

/**
 * Why a project was not created (UC-28 AF-01 to AF-04) or renamed (UC-29 AF-01, AF-02): what to say, by the field it is
 * about, if any.
 */
export interface ProjectFormProblem {
  field: 'name' | 'key' | null;
  message: string;
}

/** Why a project was not created (AF-01 to AF-04). */
export type CreateProjectProblem = ProjectFormProblem;

/**
 * A project deleted here that came back whole because another device changed it, or one of its records, before the
 * deletion reached it (UC-31, FR-SY-27): its name now, and the device that changed it.
 */
export interface ProjectCameBack {
  name: string;
  by: string;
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
  /** The projects that came back since the notice was last dismissed, each once. */
  cameBack: ProjectCameBack[];
  /** The notice of the projects that came back was dismissed. */
  clearCameBack: () => void;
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
  /** Told of every change of another device applied here: a project's records may have come back (UC-31). */
  onRemoteChange?(listener: (change: RemoteChange) => void): () => void;
}

export interface ProjectsStoreOptions {
  /** The vault's projects; null when the app has no vault (no server, until UC-54). */
  projects: (() => Projects) | null;
  sync: ProjectsSyncSource | null;
}

const NAME_ERRORS = [ProjectNameRequiredError, ProjectNameTakenError, ProjectNameReservedError];
const KEY_ERRORS = [
  ProjectKeyRequiredError,
  ProjectKeyTooLongError,
  ProjectKeyInvalidError,
  ProjectKeyTakenError,
  ProjectKeyReservedError,
];

/** What a form of projects says when the vault is locked, and when anything else unexpected went wrong. */
export interface ProjectFormWords {
  locked: string;
  unavailable: string;
}

const CREATING: ProjectFormWords = {
  locked: "The vault's keys are not on this device: unlock the vault to create a project.",
  unavailable: 'The project cannot be created right now. Try again.',
};

/** What to say of `error`, a refusal of a project's name or key by its field, or of the device. */
export function projectProblemOf(error: unknown, words: ProjectFormWords): ProjectFormProblem {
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
    return { field: null, message: words.locked };
  }
  return { field: null, message: isMosaicError(error) ? error.message : words.unavailable };
}

/**
 * The projects list and creating a project on screen (UC-28). Read again whenever a sync finished: what another device
 * created shows, and two projects two devices created offline with one name or key are settled, the younger numbered
 * (Projects.settle), so every device and the CLI address one project by each key. A project deleted here that another
 * device changed meanwhile comes back whole once settled, and the list says so, naming that device (UC-31, FR-SY-27).
 */
export function createProjectsStore({ projects, sync }: ProjectsStoreOptions): StoreApi<ProjectsState> {
  // Only the latest reading started may show; forgetting outdates every reading under way.
  let readings = 0;
  // The records heard coming back, by the device that changed them, until the sync that brought them settled.
  const heard = new Map<string, string>();

  /** Says which projects the records heard brought back: those out of the Trash now, each once. */
  async function sayCameBack(service: Projects): Promise<void> {
    const records = [...heard];
    heard.clear();
    const came: ProjectCameBack[] = [];
    const seen = new Set<string>();
    for (const [itemId, by] of records) {
      const project = await service.projectOf(itemId).catch(() => null);
      if (project !== null && !seen.has(project.id)) {
        seen.add(project.id);
        came.push({ name: project.name, by });
      }
    }
    if (came.length > 0) {
      store.setState((state) => ({
        cameBack: [...state.cameBack.filter((each) => !came.some((one) => one.name === each.name)), ...came],
      }));
    }
  }

  const store = createStore<ProjectsState>()((set, get) => ({
    available: projects !== null,
    projects: null,
    loadProblem: null,
    creating: false,
    createProblem: null,
    cameBack: [],

    clearCameBack() {
      set({ cameBack: [] });
    },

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
        set({ createProblem: projectProblemOf(error, CREATING) });
        return null;
      } finally {
        set({ creating: false });
        await get().load();
      }
    },

    forget() {
      readings += 1;
      heard.clear();
      set({ projects: null, loadProblem: null, creating: false, createProblem: null, cameBack: [] });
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
    const service = projects();
    void service
      .settle()
      // Locked meanwhile, or the records unreadable: the next sync settles them.
      .catch(() => 0)
      .then(() => sayCameBack(service))
      .then(() => store.getState().load());
  });
  sync?.onRemoteChange?.((change) => {
    if (change.cameBack && change.withProject !== false && PROJECT_RECORD_KINDS.has(change.kind)) {
      heard.set(change.itemId, change.by);
    }
  });
  return store;
}
