import { isMosaicError, VaultLockedError, type Comment, type Comments } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** Why a change of the thread was not saved: of the new comment's box (`new`), of a comment by its id, or of the thread. */
export interface CommentProblem {
  of: 'new' | 'thread' | { comment: string };
  message: string;
}

export interface CommentsState {
  /** Whether issues have threads here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** The issue whose thread is open; null when none is. */
  issueId: string | null;
  /** Its comments in the order they were written (UC-64 step 1); null while unread. */
  comments: Comment[] | null;
  /** Whether a change is being saved. */
  saving: boolean;
  /** Why the last change was not saved (AF-01, AF-02), or the thread not read; null when nothing went wrong. */
  problem: CommentProblem | null;
  /** Opens the thread of the issue `issueId`. */
  open: (issueId: string) => Promise<void>;
  /** Writes `body` on the thread open (steps 2 and 3); answers whether it was saved, saying why not (AF-01). */
  add: (body: string) => Promise<boolean>;
  /** Gives the comment `id` the text `body` (step 4); answers whether it was saved. */
  edit: (id: string, body: string) => Promise<boolean>;
  /** Deletes the comment `id` (step 4): it leaves the thread at once; answers whether it was deleted. */
  remove: (id: string) => Promise<boolean>;
  /** The refusal was read, or the field it is about changed: it is no longer said. */
  clearProblem: () => void;
  /** The issue was closed: nothing of its thread stays. */
  close: () => void;
}

export interface CommentsStoreOptions {
  /** The issues' threads; null when the app has no vault (no server, until UC-54). */
  comments: (() => Comments) | null;
  /** The sync, after which the thread open is read again, so other devices' comments show (step 1). */
  sync: ProjectsSyncSource | null;
}

const THREAD = {
  locked: "The vault's keys are not on this device: unlock the vault to comment.",
  unavailable: 'The comments cannot be changed right now. Try again.',
  unread: 'The comments cannot be read right now. They show after the next sync.',
};

function messageOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return THREAD.locked;
  }
  if (isMosaicError(error)) {
    return error.message;
  }
  return THREAD.unavailable;
}

/**
 * An issue's thread (UC-64, FR-IS-12 to FR-IS-14): its comments in order, each with its device, an agent device's
 * marked, and its time; a comment written, edited and deleted, one change at a time, each refusal said where it was
 * made (AF-01); read again after every sync, so what another device wrote, changed or deleted shows.
 */
export function createCommentsStore({ comments, sync }: CommentsStoreOptions): StoreApi<CommentsState> {
  // Readings overlap a change being saved: only the latest one started may show, and closing outdates them all.
  let readings = 0;

  async function read(issueId: string): Promise<void> {
    if (comments === null) {
      return;
    }
    const reading = ++readings;
    try {
      const thread = await comments().of(issueId);
      if (reading === readings && store.getState().issueId === issueId) {
        store.setState({ comments: thread });
      }
    } catch {
      if (reading === readings && store.getState().issueId === issueId) {
        store.setState({ problem: { of: 'thread', message: THREAD.unread } });
      }
    }
  }

  const store = createStore<CommentsState>()((set, get) => {
    /** Makes the change `work` to the thread open, then reads it again; answers whether it was saved. */
    async function changing(of: CommentProblem['of'], work: (service: Comments) => Promise<unknown>): Promise<boolean> {
      const issueId = get().issueId;
      if (comments === null || issueId === null || get().saving) {
        return false;
      }
      set({ saving: true, problem: null });
      readings += 1;
      try {
        await work(comments());
      } catch (error) {
        set({ saving: false, problem: { of, message: messageOf(error) } });
        return false;
      }
      try {
        const thread = await comments().of(issueId);
        if (get().issueId === issueId) {
          set({ comments: thread });
        }
      } catch {
        // Saved: the thread shows it after the next sync.
      }
      set({ saving: false });
      return true;
    }

    return {
      available: comments !== null,
      issueId: null,
      comments: null,
      saving: false,
      problem: null,

      async open(issueId) {
        if (get().issueId === issueId) {
          return;
        }
        set({ issueId, comments: null, problem: null });
        await read(issueId);
      },

      add(body) {
        const issueId = get().issueId;
        return changing('new', (service) => (issueId === null ? Promise.resolve() : service.add(issueId, body)));
      },

      edit(id, body) {
        return changing({ comment: id }, (service) => service.edit(id, body));
      },

      remove(id) {
        return changing({ comment: id }, (service) => service.delete(id));
      },

      clearProblem() {
        set({ problem: null });
      },

      close() {
        readings += 1;
        set({ issueId: null, comments: null, saving: false, problem: null });
      },
    };
  });
  // A finished sync may have brought another device's comments, edits or deletions.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    const issueId = store.getState().issueId;
    if (issueId !== null && !store.getState().saving) {
      void read(issueId);
    }
  });
  return store;
}
