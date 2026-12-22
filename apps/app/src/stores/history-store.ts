import {
  HISTORY_PAGE,
  HistoryChangedSinceError,
  IssueProjectNeededError,
  isMosaicError,
  VaultLockedError,
  type ChangedField,
  type DeleteProject,
  type HistoryLine,
  type HistoryReview,
  type ProjectDeletion,
  type Projects,
  type UndoOptions,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { ProjectsSyncSource } from './projects-store';

/** What the history panel lists: an item's history (FR-HI-02), or a device's changes (FR-HI-03). */
export type HistorySubject = { kind: 'item'; id: string; title: string } | { kind: 'device'; id: string; name: string };

/** An issue project an issue or a milestone whose own is gone for good can be restored into (UC-51 AF-05). */
export interface HistoryProjectChoice {
  id: string;
  key: string;
  name: string;
}

/** What the panel asks before an undo is made. */
export type HistoryQuestion =
  /** AF-01: fields changed since the entry, each with its value now and the one the undo restores. */
  | { kind: 'changed-since'; entry: HistoryLine; fields: readonly ChangedField[] }
  /** The undo deletes the item, confirmed as its own deletion is; a project's with where its work items go. */
  | { kind: 'delete'; entry: HistoryLine; deletion: ProjectDeletion | null }
  /** The undo restores an issue or a milestone whose issue project is gone for good: into which one (UC-51 AF-05). */
  | { kind: 'pick-project'; entry: HistoryLine; choices: HistoryProjectChoice[] };

/** What the panel says of the last undo, announced: done, or refused and why. */
export interface HistoryNotice {
  kind: 'done' | 'problem';
  message: string;
}

export interface HistoryState {
  /** Whether the history can be read here: not without a vault to sync, until UC-54. */
  available: boolean;
  /** What the panel lists; null while it is closed. */
  subject: HistorySubject | null;
  /** Its entries, newest first; null while unread. */
  entries: HistoryLine[] | null;
  /** Whether older entries are kept beyond them (*Show more*). */
  more: boolean;
  /** The entry being undone; null when none is. */
  undoing: string | null;
  question: HistoryQuestion | null;
  notice: HistoryNotice | null;
  /** Opens the panel on `subject`, its first 50 entries. */
  open: (subject: HistorySubject) => Promise<void>;
  /** Shows 50 more entries. */
  showMore: () => Promise<void>;
  /** Undoes the entry `id` (UC-69 steps 2 and 3), asking first when the undo deletes the item. */
  undo: (id: string) => Promise<boolean>;
  /** AF-01's answer: restores every field, those changed since too. */
  restoreAnyway: () => Promise<boolean>;
  /** Confirms the undo's deletion, with where a project's work items go. */
  confirmDelete: (choice?: DeleteProject) => Promise<boolean>;
  /** Restores into the issue project `key` (UC-51 AF-05). */
  pickProject: (key: string) => Promise<boolean>;
  /** The question is answered *Cancel*: nothing changes. */
  cancel: () => void;
  close: () => void;
}

export interface HistoryStoreOptions {
  /** The vault's history; null when the app has no vault (no server, until UC-54). */
  history: (() => HistoryReview) | null;
  /** The projects: a project's deletion's choices, and the issue projects to restore into (AF-05). */
  projects: (() => Projects) | null;
  /** The sync, after which the panel is read again, so other devices' changes show. */
  sync: ProjectsSyncSource | null;
  /** An undo was made: the boards, the lists and the detail open show it. */
  onChanged?: () => void;
}

const PROBLEM = {
  locked: "The vault's keys are not on this device: unlock the vault to undo a change.",
  unavailable: 'The change cannot be undone right now. Try again.',
  unread: 'The history cannot be read right now. It shows after the next sync.',
};

function messageOf(error: unknown): string {
  if (error instanceof VaultLockedError) {
    return PROBLEM.locked;
  }
  if (isMosaicError(error)) {
    return error.message;
  }
  return PROBLEM.unavailable;
}

const ACTIONS: Readonly<Record<HistoryLine['action'], string>> = {
  created: 'Created',
  changed: 'Changed',
  deleted: 'Deleted',
  restored: 'Restored',
};

/** An entry's time as the panel shows it, on this device's calendar and clock. */
export function timeOf(at: Date): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
}

/** An entry in a few words, what its undo button is named for: what it did, by which device, when. */
export function summaryOf(entry: HistoryLine): string {
  const fields =
    entry.action === 'changed' ? ` ${[...new Set(entry.changes.map((change) => change.label))].join(', ')}` : '';
  const comment = entry.comment === null ? '' : ` comment “${entry.comment.excerpt}”`;
  return `${ACTIONS[entry.action]}${comment}${fields} by ${entry.device.name} at ${timeOf(entry.at)}`;
}

/**
 * The history panel (UC-69, FR-HI-02 to FR-HI-04): an item's history or a device's changes, newest first, 50 at a time;
 * undoing an entry, AF-01's question asked when a field changed since, a deletion confirmed, and an issue project picked
 * when its own is gone for good; each undo, and each refusal with the item's own reason, announced. Read again after
 * every sync, so what other devices changed shows.
 */
export function createHistoryStore({
  history,
  projects,
  sync,
  onChanged,
}: HistoryStoreOptions): StoreApi<HistoryState> {
  let limit = HISTORY_PAGE;
  // Readings overlap an undo: only the latest one started may show, and closing outdates them all.
  let readings = 0;

  async function read(): Promise<void> {
    const subject = store.getState().subject;
    if (history === null || subject === null) {
      return;
    }
    const reading = ++readings;
    try {
      const page =
        subject.kind === 'item'
          ? await history().itemHistory(subject.id, { limit })
          : await history().deviceChanges(subject.id, { limit });
      if (reading === readings && store.getState().subject === subject) {
        store.setState({ entries: page.entries, more: page.more });
      }
    } catch {
      if (reading === readings && store.getState().subject === subject) {
        store.setState({ notice: { kind: 'problem', message: PROBLEM.unread } });
      }
    }
  }

  const store = createStore<HistoryState>()((set, get) => {
    /** Undoes `entry` as `options` say, or asks what the undo needs; answers whether it was undone. */
    async function run(entry: HistoryLine, options: UndoOptions): Promise<boolean> {
      if (history === null || get().undoing !== null) {
        return false;
      }
      set({ undoing: entry.id, question: null, notice: null });
      try {
        await history().undo(entry.id, options);
      } catch (error) {
        if (error instanceof HistoryChangedSinceError) {
          set({ undoing: null, question: { kind: 'changed-since', entry, fields: error.fields } });
          return false;
        }
        if (error instanceof IssueProjectNeededError) {
          const choices = (
            (await projects?.()
              .list()
              .catch(() => [])) ?? []
          )
            .filter((each) => each.kind === 'Issue')
            .map((each) => ({ id: each.id, key: each.key, name: each.name }));
          if (choices.length > 0) {
            set({ undoing: null, question: { kind: 'pick-project', entry, choices } });
            return false;
          }
        }
        set({ undoing: null, notice: { kind: 'problem', message: `Not undone: ${messageOf(error)}` } });
        return false;
      }
      set({ undoing: null, notice: { kind: 'done', message: `Undid “${summaryOf(entry)}”.` } });
      onChanged?.();
      await read();
      return true;
    }

    const asked = () => get().question?.entry ?? null;

    return {
      available: history !== null,
      subject: null,
      entries: null,
      more: false,
      undoing: null,
      question: null,
      notice: null,

      async open(subject) {
        limit = HISTORY_PAGE;
        readings += 1;
        set({ subject, entries: null, more: false, undoing: null, question: null, notice: null });
        await read();
      },

      async showMore() {
        if (get().subject === null) {
          return;
        }
        limit += HISTORY_PAGE;
        await read();
      },

      async undo(id) {
        const entry = get().entries?.find((each) => each.id === id);
        if (entry === undefined) {
          return false;
        }
        if (entry.undoing === 'deletes') {
          let deletion: ProjectDeletion | null = null;
          if (entry.item.kind === 'project' && projects !== null && entry.item.exists && !entry.item.inTrash) {
            try {
              deletion = await projects().deletion(entry.item.id);
            } catch (error) {
              set({ notice: { kind: 'problem', message: `Not undone: ${messageOf(error)}` } });
              return false;
            }
          }
          set({ question: { kind: 'delete', entry, deletion }, notice: null });
          return false;
        }
        return run(entry, {});
      },

      restoreAnyway() {
        const entry = asked();
        return entry === null ? Promise.resolve(false) : run(entry, { anyway: true });
      },

      confirmDelete(choice = {}) {
        const entry = asked();
        return entry === null
          ? Promise.resolve(false)
          : run(entry, {
              ...(choice.workItems === undefined ? {} : { workItems: choice.workItems }),
              ...(choice.moveTo === undefined ? {} : { moveTo: choice.moveTo }),
            });
      },

      pickProject(key) {
        const entry = asked();
        return entry === null ? Promise.resolve(false) : run(entry, { project: key });
      },

      cancel() {
        set({ question: null });
      },

      close() {
        readings += 1;
        set({ subject: null, entries: null, more: false, undoing: null, question: null, notice: null });
      },
    };
  });
  // A finished sync may have brought another device's changes, or its undos.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status !== 'synced' || at === lastSynced) {
      return;
    }
    lastSynced = at;
    if (store.getState().subject !== null && store.getState().undoing === null) {
      void read();
    }
  });
  return store;
}
