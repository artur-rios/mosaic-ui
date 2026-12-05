import {
  EntryNameInvalidError,
  FolderNameInvalidError,
  isMosaicError,
  noteTitle,
  type CreateNoteInput,
  type EntryNameProblem,
  type Notes,
  type NoteTemplates,
  type SyncState,
  type VaultTreeFolder,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** Why a note was not created or the notes not read, in the terms the screen speaks. */
export type NotesProblem =
  /** UC-18 AF-01: the name cannot be used, and why. */
  | { kind: 'name'; problem: EntryNameProblem }
  /** A folder (the note's, or the templates folder) cannot be used, and why. */
  | { kind: 'folder'; problem: EntryNameProblem }
  /** UC-18 AF-02: a template was asked for, and no templates folder is set. */
  | { kind: 'templates-folder-not-set' }
  | { kind: 'template-not-found' }
  /** The vault's keys are not on this device: it was locked or signed out meanwhile. */
  | { kind: 'locked' }
  /** The vault folder or the database failed. */
  | { kind: 'unavailable' };

/** Where the open note's text stands: as in its file, typed and waiting, being saved, or not saved (UC-19 AF-02). */
export type SavingState = 'saved' | 'unsaved' | 'saving' | 'failed';

/** The note open for writing (UC-18 step 4). */
export interface OpenNote {
  path: string;
  name: string;
  text: string;
  saving: SavingState;
}

export interface NotesState {
  /** Whether notes can be made here: not without a vault to sync, until UC-54 lets a vault be kept on the device. */
  available: boolean;
  /** The vault folder's file tree, once loaded. */
  tree: VaultTreeFolder | null;
  /** Every folder of the tree, by path, for picking where a note goes. */
  folders: string[];
  templates: NoteTemplates;
  /** Why the tree or a note could not be read. */
  loadProblem: NotesProblem | null;
  /** The new-note form, open on the folder it was started from (step 1); null while closed. */
  creating: { folder: string } | null;
  /** Why the last creation or the templates folder's choice did nothing (AF-01, AF-02). */
  createProblem: NotesProblem | null;
  busy: boolean;
  open: OpenNote | null;
  /** Reads the tree and the templates. */
  load: () => Promise<void>;
  /** Opens the new-note form on `folder` (`''`: the vault's root). */
  startCreating: (folder: string) => void;
  cancelCreating: () => void;
  /** Creates the note and opens it (steps 2–4); answers whether it was created, else `createProblem` says why. */
  create: (input: CreateNoteInput) => Promise<boolean>;
  /** Sets the templates folder (AF-02) and reads its templates. */
  chooseTemplatesFolder: (folder: string) => Promise<void>;
  openNote: (path: string) => Promise<void>;
  /** The User typed: the text is saved after a pause. */
  edit: (text: string) => void;
  /** Saves typed text now. */
  flush: () => Promise<void>;
  /** Reads the tree again, and the open note's text unless typing waits to be saved: after a sync brought changes. */
  refresh: () => Promise<void>;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

/** The part of sync the notes follow: a finished sync may have brought other devices' changes. */
export interface NotesSyncSource {
  subscribe(listener: (state: SyncState) => void): () => void;
}

export interface NotesStoreOptions {
  /** The vault's notes; null when the app has no vault to keep them in (no server, until UC-54). */
  notes: (() => Notes) | null;
  sync: NotesSyncSource | null;
  /** How long after the last keystroke the text is saved. */
  saveDelayMs?: number;
}

const NO_TEMPLATES: NoteTemplates = { folder: null, templates: [] };

function problemOf(error: unknown): NotesProblem {
  if (error instanceof EntryNameInvalidError) {
    return { kind: 'name', problem: error.problem };
  }
  if (error instanceof FolderNameInvalidError) {
    return { kind: 'folder', problem: error.problem };
  }
  if (isMosaicError(error)) {
    switch (error.code) {
      case 'templates-folder-not-set':
        return { kind: 'templates-folder-not-set' };
      case 'template-not-found':
        return { kind: 'template-not-found' };
      case 'vault-locked':
      case 'content-key-unavailable':
        return { kind: 'locked' };
    }
  }
  return { kind: 'unavailable' };
}

function foldersOf(folder: VaultTreeFolder): string[] {
  return folder.folders.flatMap((child) => [child.path, ...foldersOf(child)]);
}

/**
 * The notes on screen (UC-18): the vault folder's file tree, the new-note form with its folder and template, creating the
 * note and opening it for writing in a plain editor until UC-19's, which saves the text after a pause. A finished sync
 * reads the tree again, and the open note too unless typing waits to be saved.
 */
export function createNotesStore({ notes, sync, saveDelayMs = 400 }: NotesStoreOptions): StoreApi<NotesState> {
  const store = createStore<NotesState>()((set, get) => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let saving: Promise<void> | null = null;

    const withTree = async (service: Notes) => {
      const tree = await service.tree();
      set({ tree, folders: foldersOf(tree), loadProblem: null });
    };

    const save = async (): Promise<void> => {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      const open = get().open;
      if (notes === null || open?.saving !== 'unsaved') {
        return;
      }
      set({ open: { ...open, saving: 'saving' } });
      try {
        await notes().write(open.path, open.text);
        const now = get().open;
        if (now?.path === open.path && now.saving === 'saving') {
          set({ open: { ...now, saving: now.text === open.text ? 'saved' : 'unsaved' } });
        }
      } catch {
        const now = get().open;
        if (now?.path === open.path) {
          set({ open: { ...now, saving: 'failed' } });
        }
      }
    };

    return {
      available: notes !== null,
      tree: null,
      folders: [],
      templates: NO_TEMPLATES,
      loadProblem: null,
      creating: null,
      createProblem: null,
      busy: false,
      open: null,

      async load() {
        if (notes === null) {
          return;
        }
        try {
          const service = notes();
          await withTree(service);
          set({ templates: await service.templates() });
        } catch (error) {
          set({ loadProblem: problemOf(error) });
        }
      },

      startCreating(folder) {
        set({ creating: { folder }, createProblem: null });
      },

      cancelCreating() {
        set({ creating: null, createProblem: null });
      },

      async create(input) {
        if (notes === null || get().busy) {
          return false;
        }
        set({ busy: true, createProblem: null });
        try {
          await get().flush();
          const service = notes();
          const created = await service.create(input);
          set({ creating: null });
          await withTree(service);
          set({
            open: {
              path: created.path,
              name: noteTitle(created.path),
              text: await service.read(created.path),
              saving: 'saved',
            },
          });
          return true;
        } catch (error) {
          set({ createProblem: problemOf(error) });
          return false;
        } finally {
          set({ busy: false });
        }
      },

      async chooseTemplatesFolder(folder) {
        if (notes === null) {
          return;
        }
        try {
          const service = notes();
          await service.setTemplatesFolder(folder);
          set({ templates: await service.templates(), createProblem: null });
        } catch (error) {
          set({ createProblem: problemOf(error) });
        }
      },

      async openNote(path) {
        if (notes === null) {
          return;
        }
        await get().flush();
        try {
          const text = await notes().read(path);
          set({ open: { path, name: noteTitle(path), text, saving: 'saved' }, loadProblem: null });
        } catch (error) {
          set({ open: null, loadProblem: problemOf(error) });
        }
      },

      edit(text) {
        const open = get().open;
        if (open === null) {
          return;
        }
        set({ open: { ...open, text, saving: 'unsaved' } });
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          saving = save();
        }, saveDelayMs);
      },

      async flush() {
        await saving;
        saving = save();
        await saving;
      },

      async refresh() {
        if (notes === null) {
          return;
        }
        try {
          const service = notes();
          await withTree(service);
          const open = get().open;
          if (open !== null && open.saving === 'saved') {
            const text = await service.read(open.path);
            const now = get().open;
            if (now?.path === open.path && now.saving === 'saved') {
              set({ open: { ...now, text } });
            }
          }
        } catch {
          // The next sync or opening tries again; what is on screen stays.
        }
      },

      forget() {
        clearTimeout(saveTimer);
        saveTimer = undefined;
        set({
          tree: null,
          folders: [],
          templates: NO_TEMPLATES,
          loadProblem: null,
          creating: null,
          createProblem: null,
          open: null,
        });
      },
    };
  });
  // A finished sync may have brought other devices' notes and changes.
  let lastSynced: number | null = null;
  sync?.subscribe((state) => {
    const at = state.lastSyncedAt?.getTime() ?? null;
    if (state.status === 'synced' && at !== lastSynced) {
      lastSynced = at;
      void store.getState().refresh();
    }
  });
  return store;
}
