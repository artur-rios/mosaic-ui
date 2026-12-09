import {
  EVENT_KIND,
  PROJECT_KIND,
  TRASH_LISTED_KINDS,
  TrashEntryNotFoundError,
  VaultLockedError,
  VaultTrash,
  WORK_ITEM_KIND,
  type DeletionRefusal,
  type Events,
  type Notes,
  type ProjectKind,
  type Projects,
  type SyncState,
  type TrashedEvent,
  type TrashEntry,
  type WorkItems,
} from '@mosaic/core';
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
  /**
   * Set for a project (UC-31): its kind, its key now and when deleted; `from` and `path` are its names, numbered when
   * another project took them since.
   */
  project?: { kind: ProjectKind; key: string; fromKey: string };
  /**
   * Set for a task (UC-33): the project and column it is in now, and whether that is the Inbox because its own project
   * is gone (UC-51 AF-02); `from` and `path` are its title.
   */
  task?: { project: { id: string; key: string; name: string }; column: string; inbox: boolean };
  /** Set for an event (UC-41): its first day and time, and whether it repeats; `from` and `path` are its title. */
  event?: TrashedEvent;
}

/** What the last permanent deletion of an entry took (UC-52 step 2): the entry, and how many files and folders. */
export interface TrashDeleted {
  kind: string;
  path: string;
  files: number;
  folders: number;
}

/** What the last emptying of the Trash took (UC-52): how many entries. */
export interface TrashEmptied {
  entries: number;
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
  /** The entry being deleted permanently, by its identifier, or `all` while the Trash is emptied; null when none is. */
  deleting: string | null;
  /** What the last permanent deletion took. */
  deleted: TrashDeleted | null;
  /** What the last emptying took. */
  emptied: TrashEmptied | null;
  /** Why the last permanent deletion or emptying did nothing. */
  deleteProblem: TrashProblem | null;
  /**
   * The names of the items whose permanent deletion was refused because another device restored them first (UC-52):
   * they are back, and the Trash says so.
   */
  restoredElsewhere: string[];
  /** Reads the Trash (step 1). */
  load: () => Promise<void>;
  /** Restores the entry `id` (steps 2 and 3), then reads the Trash again; answers whether it did. */
  restore: (id: string) => Promise<boolean>;
  /**
   * Deletes the entry `id` permanently, once the User confirmed (UC-52 step 2), then reads the Trash again; answers
   * whether it did. Offline, the deletion waits for the connection, the entry gone from the list meanwhile (AF-01).
   */
  deletePermanently: (id: string) => Promise<boolean>;
  /** Deletes every entry permanently, once the User confirmed (UC-52), then reads the Trash again. */
  emptyTrash: () => Promise<boolean>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

/** The part of sync the Trash follows: a finished sync may have brought other devices' deletions and restorings. */
export interface TrashSyncSource {
  subscribe(listener: (state: SyncState) => void): () => void;
  /** Told of every permanent deletion another device's restoring won over (UC-52). */
  onDeletionRefused?(listener: (refusal: DeletionRefusal) => void): () => void;
}

export interface TrashStoreOptions {
  /** The vault's notes, which hold its Trash; null when the app has no vault (no server, until UC-54). */
  notes: (() => Notes) | null;
  /** The vault's projects, whose deleted ones the Trash holds too (UC-31); absent or null without them. */
  projects?: (() => Projects) | null;
  /** The vault's tasks, each deleted on its own an entry of the Trash (UC-33); absent or null without them. */
  workItems?: (() => WorkItems) | null;
  /** The calendar's events, each deleted an entry of the Trash (UC-41); absent or null without them. */
  events?: (() => Events) | null;
  sync: TrashSyncSource | null;
  /** Something came back: the notes read their tree again. */
  onRestored?: () => void;
  /** A project came back: the projects are read again. */
  onProjectsChanged?: () => void;
  /** A task came back: the board open and the projects' counts are read again. */
  onTasksChanged?: () => void;
  /** An event came back: the calendar is read again, and its reminders decided again (UC-41). */
  onEventsChanged?: () => void;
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
 * The Trash on screen (UC-51, FR-TR-02, FR-TR-03): its entries, the notes', the projects' (UC-31), the tasks' (UC-33) and the events' (UC-41),
 * restoring one, what came back and why nothing did; read again whenever a sync finished, so what another device deleted
 * or restored shows.
 */
export function createTrashStore({
  notes,
  projects,
  workItems,
  events,
  sync,
  onRestored,
  onProjectsChanged,
  onTasksChanged,
  onEventsChanged,
}: TrashStoreOptions): StoreApi<TrashState> {
  const vaultTrash = (open: () => Notes) =>
    new VaultTrash({
      notes: open(),
      projects: projects?.() ?? null,
      workItems: workItems?.() ?? null,
      events: events?.() ?? null,
    });
  // The names of the projects, tasks and events whose permanent deletion was asked for here: a refusal names their
  // record only.
  const projectNames = new Map<string, string>();
  const taskNames = new Map<string, string>();
  const eventNames = new Map<string, string>();
  function remember(entries: readonly TrashEntry[]) {
    for (const entry of entries) {
      if (entry.project !== undefined) {
        projectNames.set(entry.id, entry.path);
      } else if (entry.task !== undefined) {
        taskNames.set(entry.id, entry.path);
      } else if (entry.event !== undefined) {
        eventNames.set(entry.id, entry.path);
      }
    }
  }
  // Readings overlap (a sync finishing while an entry is deleted): only the latest one started may show, so an older
  // one finishing last cannot bring back what was deleted since. Forgetting outdates every reading under way.
  let readings = 0;
  const store = createStore<TrashState>()((set, get) => ({
    available: notes !== null,
    entries: null,
    loadProblem: null,
    restoring: null,
    restored: null,
    restoreProblem: null,
    deleting: null,
    deleted: null,
    emptied: null,
    deleteProblem: null,
    restoredElsewhere: [],

    async load() {
      if (notes === null) {
        return;
      }
      const reading = ++readings;
      try {
        const entries = await vaultTrash(notes).trashEntries();
        if (reading === readings) {
          set({ entries, loadProblem: null });
        }
      } catch (error) {
        if (reading === readings) {
          set({ loadProblem: problemOf(error) });
        }
      }
    },

    async restore(id) {
      if (notes === null || get().restoring !== null) {
        return false;
      }
      set({ restoring: id, restored: null, restoreProblem: null });
      try {
        const result = await vaultTrash(notes).restore(id);
        set({
          restored: {
            kind: result.kind,
            from: result.from,
            path: result.path,
            files: result.files.length,
            folders: result.folders.length,
            renamed: result.renamed,
            ...(result.project === undefined ? {} : { project: result.project }),
            ...(result.task === undefined ? {} : { task: result.task }),
            ...(result.event === undefined ? {} : { event: result.event }),
          },
        });
        if (result.project !== undefined) {
          onProjectsChanged?.();
        } else if (result.task !== undefined) {
          onTasksChanged?.();
        } else if (result.event !== undefined) {
          onEventsChanged?.();
        } else {
          onRestored?.();
        }
        return true;
      } catch (error) {
        set({ restoreProblem: problemOf(error) });
        return false;
      } finally {
        set({ restoring: null });
        await get().load();
      }
    },

    async deletePermanently(id) {
      if (notes === null || get().deleting !== null) {
        return false;
      }
      set({ deleting: id, deleted: null, emptied: null, deleteProblem: null, restored: null, restoreProblem: null });
      try {
        const { entry } = await vaultTrash(notes).deletePermanently(id);
        remember([entry]);
        set({
          deleted: { kind: entry.kind, path: entry.path, files: entry.files.length, folders: entry.folders.length },
        });
        return true;
      } catch (error) {
        set({ deleteProblem: problemOf(error) });
        return false;
      } finally {
        set({ deleting: null });
        await get().load();
      }
    },

    async emptyTrash() {
      if (notes === null || get().deleting !== null) {
        return false;
      }
      set({ deleting: 'all', deleted: null, emptied: null, deleteProblem: null, restored: null, restoreProblem: null });
      try {
        const emptied = await vaultTrash(notes).emptyTrash();
        remember(emptied.map(({ entry }) => entry));
        set({ emptied: { entries: emptied.length } });
        return true;
      } catch (error) {
        set({ deleteProblem: problemOf(error) });
        return false;
      } finally {
        set({ deleting: null });
        await get().load();
      }
    },

    forget() {
      readings += 1;
      projectNames.clear();
      taskNames.clear();
      eventNames.clear();
      set({
        entries: null,
        loadProblem: null,
        restoring: null,
        restored: null,
        restoreProblem: null,
        deleting: null,
        deleted: null,
        emptied: null,
        deleteProblem: null,
        restoredElsewhere: [],
      });
    },
  }));
  // A deletion asked for here lost to another device's restoring (UC-52): the item is back, which the Trash says. A pin
  // released with its note is not shown: its note says it.
  // A project is said by its name, once for its whole entry; its other records are not. A task is said by its title.
  sync?.onDeletionRefused?.((refusal) => {
    const project = refusal.kind === PROJECT_KIND;
    const task = refusal.kind === WORK_ITEM_KIND;
    const event = refusal.kind === EVENT_KIND;
    const name = project
      ? projectNames.get(refusal.itemId)
      : task
        ? taskNames.get(refusal.itemId)
        : event
          ? eventNames.get(refusal.itemId)
          : TRASH_LISTED_KINDS.has(refusal.kind)
            ? refusal.name
            : undefined;
    if (name === undefined) {
      return;
    }
    store.setState((state) => ({
      restoredElsewhere: state.restoredElsewhere.includes(name)
        ? state.restoredElsewhere
        : [...state.restoredElsewhere, name],
    }));
    if (project) {
      onProjectsChanged?.();
    } else if (task) {
      onTasksChanged?.();
    } else if (event) {
      onEventsChanged?.();
    } else {
      onRestored?.();
    }
  });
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
