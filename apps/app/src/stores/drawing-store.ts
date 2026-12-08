import {
  ANOTHER_DEVICE,
  DRAWING_EXTENSION,
  DRAWING_KIND,
  DrawingInvalidError,
  DrawingWriteFailedError,
  isMosaicError,
  parseDrawing,
  VaultFileNotFoundError,
  type ConflictCopy,
  type DrawingSaveResult,
  type DrawingScene,
  type Notes,
  type NoteWriteProblem,
  type RemoteChange,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { SavingState } from './notes-store';

/**
 * Where the drawing stands: nothing open (`idle`), being read, open in the canvas (`ready`), not a valid drawing
 * (`invalid`, AF-02), not in the vault (`missing`), not readable (`failed`), or put in the Trash, here or on another
 * device, which closed it (`trashed`, UC-50).
 */
export type DrawingStatus = 'idle' | 'loading' | 'ready' | 'invalid' | 'missing' | 'failed' | 'trashed';

/** Why the drawing was not saved: the vault folder's problem, a locked vault, or something else. */
export type DrawingSaveFailure = NoteWriteProblem | 'locked';

/**
 * What happened to a change another device made to the open drawing: it shows in the canvas (nothing was drawn here
 * meanwhile), this drawing was kept and theirs saved beside it as a conflict copy, or it put the drawing in the Trash
 * while something drawn here waited to be saved, which brought it back (`came-back`, UC-50: a change wins over a
 * deletion), or deleted it permanently while something drawn here was not synced yet, which was kept as a new drawing
 * (`kept`, UC-52, FR-SY-27), with the name of the device that deleted it when it is known, null otherwise.
 */
export type DrawingNotice =
  | { kind: 'updated'; by: string }
  | { kind: 'conflict-copy'; by: string; copy: string }
  | { kind: 'came-back'; by: string }
  | { kind: 'kept'; by: string | null };

/** The device a permanent deletion is said to come from: null when none can be named (UC-52). */
function deletedBy(by: string | undefined): string | null {
  return by === undefined || by === ANOTHER_DEVICE ? null : by;
}

export interface DrawingState {
  /** The open drawing's vault path; null when none is open. */
  path: string | null;
  /** Its name, without `.excalidraw`. */
  name: string;
  status: DrawingStatus;
  /** The scene the canvas shows, as the file holds it; given anew (with `sceneSeq`) when another device changed it. */
  scene: DrawingScene | null;
  /** Counts the scenes given to the canvas: the canvas starts over from `scene` when it changes. */
  sceneSeq: number;
  saving: SavingState;
  failure: DrawingSaveFailure | null;
  notice: DrawingNotice | null;
  /** The device that put the drawing in the Trash (UC-50); null when it was this one, or it is not in the Trash. */
  trashedBy: string | null;
  /** Why putting the drawing in the Trash failed; null when it did not. */
  trashProblem: DrawingSaveFailure | null;
  /** The drawing's conflict copies beside it (UC-16 AF-01), the earliest first. */
  copies: ConflictCopy[];
  /**
   * Deletes the conflict copy at `path` to the Trash (UC-16 step 4, UC-50); the drawing's mark goes with its last copy.
   * Answers whether it went.
   */
  deleteCopy: (path: string) => Promise<boolean>;
  /** Opens the drawing at `path`, the one open before saved first. */
  open: (path: string) => Promise<void>;
  /**
   * The canvas changed the drawing: `serialize` answers its file as Excalidraw writes it, asked for only when it is
   * saved, a pause after the last change.
   */
  change: (serialize: () => string) => void;
  /** Saves what waits now, and settles once nothing is being saved. */
  flush: () => Promise<void>;
  /** Saves what waits, then closes the drawing; answers false, the drawing still open, when it could not be saved. */
  close: () => Promise<boolean>;
  /** Closes the drawing without saving what waits: after a save failed, the User's choice. */
  discard: () => void;
  /**
   * Puts the open drawing in the Trash (UC-50), what was drawn saved first, and closes it; answers false, the drawing
   * still open, when it could not. No confirmation: the Trash is the undo.
   */
  trash: () => Promise<boolean>;
  /** A change of another device to the open drawing: shown, or kept beside this one. */
  receive: (change: RemoteChange) => void;
  /**
   * The open drawing's scene as drawn now, saved or not yet, which an export draws (UC-27); null when none is open. It
   * saves nothing.
   */
  current: () => DrawingScene | null;
  /** Reads the open drawing's conflict copies again: another device's change may have made or deleted one. */
  refreshCopies: () => Promise<void>;
  forget: () => void;
}

/** The part of sync the open drawing follows: each change of another device applied to the vault. */
export interface DrawingSyncSource {
  onRemoteChange(listener: (change: RemoteChange) => void): () => void;
}

export interface DrawingStoreOptions {
  /** The vault's notes and drawings; null when the app has no vault. */
  notes: (() => Notes) | null;
  sync: DrawingSyncSource | null;
  /** How long after the last change in the canvas the drawing is saved. */
  saveDelayMs?: number;
}

const encoder = new TextEncoder();

function nameOf(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name.toLowerCase().endsWith(DRAWING_EXTENSION) ? name.slice(0, -DRAWING_EXTENSION.length) : name;
}

function failureOf(error: unknown): DrawingSaveFailure {
  if (error instanceof DrawingWriteFailedError) {
    return error.problem;
  }
  return isMosaicError(error) && (error.code === 'vault-locked' || error.code === 'content-key-unavailable')
    ? 'locked'
    : 'unknown';
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

const CLOSED = {
  path: null,
  name: '',
  status: 'idle',
  scene: null,
  saving: 'saved',
  failure: null,
  notice: null,
  trashedBy: null,
  trashProblem: null,
  copies: [],
} as const satisfies Partial<DrawingState>;

/**
 * The drawing open in the canvas (UC-26 step 2, FR-DG-05). It opens only when its file is a valid drawing, so a file
 * that is not is never written (AF-02). What is drawn is saved a pause after drawing stops, and whenever the canvas
 * closes or the page is left; the core writes it, and sync uploads it. A change another device made while it is open
 * shows in the canvas when nothing was drawn here meanwhile; otherwise what was drawn here is kept and theirs saved as
 * a conflict copy beside it (FR-SY-07), as a note's change is.
 */
export function createDrawingStore({ notes, sync, saveDelayMs = 1000 }: DrawingStoreOptions): StoreApi<DrawingState> {
  const store = createStore<DrawingState>()((set, get) => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    /** The file as last read or written: what a change is saved against. */
    let base: Uint8Array | null = null;
    let itemId: string | null = null;
    /** What the canvas drew since the last save. */
    let pending: (() => string) | null = null;
    /** What a save under way writes: the drawing as drawn, until that save ends (UC-27 step 1). */
    let writing: Uint8Array | null = null;
    /** Saves run one at a time, in order. */
    let chain: Promise<void> = Promise.resolve();
    /** Counts the drawings opened: a save or a reading of one closed since is let go. */
    let opening = 0;

    const serial = (work: () => Promise<void>): Promise<void> => {
      chain = chain.then(work, work);
      return chain;
    };

    /** Reads the open drawing's conflict copies again (UC-16 step 2): none shown when they cannot be read. */
    const readCopies = async () => {
      const { path } = get();
      const turn = opening;
      if (notes === null || path === null) {
        return;
      }
      const copies = await notes()
        .conflictCopies(path)
        .catch(() => []);
      if (turn === opening && get().path === path) {
        set({ copies });
      }
    };

    const settle = (result: DrawingSaveResult, by: string | undefined) => {
      base = result.bytes;
      const waiting = pending !== null;
      if (result.kept !== undefined) {
        // Deleted permanently on another device while what was drawn waited (UC-52, FR-SY-27): kept as a new drawing,
        // which the canvas follows.
        itemId = result.kept.itemId;
        set({ path: result.kept.path, name: nameOf(result.kept.path), notice: { kind: 'kept', by: deletedBy(by) } });
        void readCopies();
      }
      switch (result.outcome) {
        case 'reloaded':
          // Another device's change, nothing drawn here: the canvas shows it.
          set((state) => ({
            scene: parseDrawing(result.bytes),
            sceneSeq: state.sceneSeq + 1,
            notice: { kind: 'updated', by: by ?? 'another app' },
          }));
          break;
        case 'conflict-copy':
          set({ notice: { kind: 'conflict-copy', by: by ?? 'another app', copy: result.conflictCopy ?? '' } });
          void readCopies();
          break;
        default:
          break;
      }
      set({ saving: waiting ? 'unsaved' : 'saved', failure: null });
    };

    /** Saves what was drawn, or, with `force`, takes in a change found on disk even when nothing was drawn. */
    const save = (options: { force?: boolean; by?: string } = {}): Promise<void> =>
      serial(async () => {
        clearTimeout(saveTimer);
        saveTimer = undefined;
        const path = get().path;
        const turn = opening;
        if (notes === null || path === null || base === null || get().status !== 'ready') {
          return;
        }
        if (pending === null && options.force !== true) {
          return;
        }
        const next = pending === null ? base : encoder.encode(pending());
        pending = null;
        if (options.force !== true && sameBytes(next, base)) {
          set({ saving: 'saved', failure: null });
          return;
        }
        set({ saving: 'saving' });
        writing = next;
        try {
          const result = await notes().saveDrawing({
            path,
            base,
            next,
            itemId,
            ...(options.by === undefined ? {} : { by: options.by }),
          });
          if (turn === opening) {
            settle(result, options.by);
          }
        } catch (error) {
          if (turn === opening) {
            // What was drawn waits for the next change, or for the close, to be tried again.
            pending ??= () => new TextDecoder().decode(next);
            set({ saving: 'failed', failure: failureOf(error) });
          }
        } finally {
          if (turn === opening) {
            writing = null;
          }
        }
      });

    const reset = () => {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      base = null;
      itemId = null;
      pending = null;
      writing = null;
      opening++;
      set({ ...CLOSED });
    };

    return {
      ...CLOSED,
      sceneSeq: 0,

      async open(path) {
        await get().flush();
        reset();
        const turn = opening;
        set({ path, name: nameOf(path), status: 'loading' });
        if (notes === null) {
          set({ status: 'failed' });
          return;
        }
        try {
          const opened = await notes().openDrawing(path);
          if (turn !== opening) {
            return;
          }
          base = opened.bytes;
          itemId = opened.itemId;
          set((state) => ({ status: 'ready', scene: opened.scene, sceneSeq: state.sceneSeq + 1 }));
          await readCopies();
        } catch (error) {
          if (turn !== opening) {
            return;
          }
          set({
            status:
              error instanceof DrawingInvalidError
                ? 'invalid'
                : error instanceof VaultFileNotFoundError
                  ? 'missing'
                  : 'failed',
          });
        }
      },

      change(serialize) {
        if (get().status !== 'ready') {
          return;
        }
        pending = serialize;
        set({ saving: 'unsaved' });
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          void save();
        }, saveDelayMs);
      },

      async flush() {
        if (pending !== null) {
          await save();
        }
        await chain;
      },

      async close() {
        await get().flush();
        if (get().saving === 'failed') {
          return false;
        }
        reset();
        return true;
      },

      discard() {
        reset();
      },

      async trash() {
        const { path, name } = get();
        if (notes === null || path === null) {
          return false;
        }
        set({ trashProblem: null });
        try {
          await get().flush();
          await notes().trash(path);
        } catch (error) {
          set({ trashProblem: failureOf(error) });
          return false;
        }
        reset();
        set({ name, status: 'trashed' });
        return true;
      },

      async deleteCopy(copy) {
        if (notes === null) {
          return false;
        }
        set({ trashProblem: null });
        try {
          await notes().trash(copy);
        } catch (error) {
          set({ trashProblem: failureOf(error) });
          return false;
        }
        await readCopies();
        return true;
      },

      receive(change) {
        const { path } = get();
        const kept = change.keptFrom !== undefined && change.keptFrom === itemId;
        if (path === null || get().status !== 'ready' || (!kept && change.itemId !== itemId && change.name !== path)) {
          return;
        }
        if (kept) {
          // Deleted permanently on another device while what was drawn here was not synced: kept as a new drawing (UC-52,
          // FR-SY-27), which the canvas follows, saving into it what is drawn still.
          itemId = change.itemId;
          set({ path: change.name, name: nameOf(change.name), notice: { kind: 'kept', by: deletedBy(change.by) } });
          void save({ by: change.by });
          return;
        }
        if (change.trashed && pending !== null) {
          // Put in the Trash on another device while something drawn here waits: saved, it brings the same drawing back
          // out of the Trash, and the canvas stays (UC-50: a change wins over a deletion).
          const turn = opening;
          void save({ force: true, by: change.by }).then(() => {
            if (turn === opening && get().saving === 'saved' && change.deleted !== true) {
              set({ notice: { kind: 'came-back', by: change.by } });
            }
          });
          return;
        }
        if (change.trashed) {
          // Put in the Trash on another device, nothing drawn waiting: the drawing closes, nothing saved back, which
          // would make it again.
          const { name } = get();
          reset();
          set({ name, status: 'trashed', trashedBy: change.by });
          return;
        }
        if (change.name !== path) {
          // Renamed or moved on another device: the same drawing, at its new path.
          set({ path: change.name, name: nameOf(change.name) });
        }
        void save({ force: true, by: change.by });
      },

      current() {
        if (get().status !== 'ready' || base === null) {
          return null;
        }
        try {
          return parseDrawing(pending === null ? (writing ?? base) : encoder.encode(pending()));
        } catch {
          return get().scene;
        }
      },

      refreshCopies: readCopies,

      forget() {
        reset();
      },
    };
  });
  sync?.onRemoteChange((change) => {
    if (change.kind === DRAWING_KIND) {
      store.getState().receive(change);
      // Another device's copy of it may have come, or gone (UC-16).
      void store.getState().refreshCopies();
    }
  });
  return store;
}
