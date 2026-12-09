import type { WorkItems } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/**
 * Where the task a link names was found (UC-37): looked for; open, on its project's board; in the Trash; gone, deleted
 * for good or not on this device yet; or not to be looked for here (no vault, or it cannot be read now).
 */
export type FoundTask =
  | { state: 'finding' }
  | { state: 'open'; taskId: string; projectKey: string }
  | { state: 'trashed' }
  | { state: 'gone' }
  | { state: 'unavailable' };

export interface TaskLinkState {
  /** Whether tasks can be looked for here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** Where the task last asked for is. */
  found: FoundTask;
  /** Looks for the task with the id `id`, which a link names. */
  find: (id: string) => Promise<void>;
}

export interface TaskLinkStoreOptions {
  workItems: (() => Pick<WorkItems, 'locateTask'>) | null;
  /** The sync, after which a task not found is looked for again: another device may have just made it. */
  sync: ProjectsSyncSource | null;
}

/**
 * Following a link to a task (UC-37: the link a checklist line became, in a note here or, through the installed apps'
 * scheme, in another app): the task is looked for by its id, and found open on its project's board, in the Trash, or
 * gone. Only the latest link followed shows; one gone is looked for again after each sync.
 */
export function createTaskLinkStore({ workItems, sync }: TaskLinkStoreOptions): StoreApi<TaskLinkState> {
  let asked: string | null = null;
  let lookups = 0;

  async function look(locate: () => Pick<WorkItems, 'locateTask'>, id: string): Promise<void> {
    const lookup = ++lookups;
    let found: FoundTask;
    try {
      const where = await locate().locateTask(id);
      found = where.state === 'open' ? { state: 'open', taskId: where.task.id, projectKey: where.project.key } : where;
    } catch {
      found = { state: 'unavailable' };
    }
    if (lookup === lookups) {
      store.setState({ found });
    }
  }

  const store = createStore<TaskLinkState>()((set) => ({
    available: workItems !== null,
    found: { state: 'finding' },

    async find(id) {
      asked = id;
      if (workItems === null) {
        set({ found: { state: 'unavailable' } });
        return;
      }
      set({ found: { state: 'finding' } });
      await look(workItems, id);
    },
  }));

  // A task not here may come with the next sync.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (asked !== null && workItems !== null && store.getState().found.state === 'gone') {
      void look(workItems, asked);
    }
  });
  return store;
}
