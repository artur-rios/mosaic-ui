import {
  DEFAULT_WRITING_SETTINGS,
  EntryNameInvalidError,
  EntryNotFoundError,
  FolderIntoItselfError,
  FolderNameInvalidError,
  isMosaicError,
  rebaseText,
  NoteWriteFailedError,
  noteTitle,
  type CreateNoteInput,
  type EntryKind,
  type EntryNameProblem,
  type NoteDocument,
  type Notes,
  type NoteSaveResult,
  type NoteTemplates,
  type NoteWriteProblem,
  type OrganizeResult,
  type RemoteChange,
  type SyncState,
  type VaultTreeFolder,
  type WritingSettings,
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
  /** UC-20 AF-02: a folder cannot go into itself or a folder inside it. */
  | { kind: 'into-itself' }
  /** What was to be renamed or moved is no longer there (another device or app moved it). */
  | { kind: 'not-found' }
  /** The vault's keys are not on this device: it was locked or signed out meanwhile. */
  | { kind: 'locked' }
  /** The vault folder or the database failed. */
  | { kind: 'unavailable' };

/** Where the open note's text stands: as in its file, typed and waiting, being saved, or not saved (UC-19 AF-02). */
export type SavingState = 'saved' | 'unsaved' | 'saving' | 'failed';

/** Why the open note was not saved (UC-19 AF-02): its file could not be written, or the vault's keys are gone. */
export type SaveFailure = NoteWriteProblem | 'locked';

/**
 * What a change from elsewhere did to the open note (AF-01): it was taken into the editor, merged with the typing when
 * there was some, or, where both changed the same lines, kept as a conflict copy beside the note.
 */
export type NoteNotice = { kind: 'updated'; by: string } | { kind: 'conflict-copy'; by: string; copy: string };

/** The organizing form open in the notes pane (UC-20): a new folder in `parent`, or renaming or moving `path`. */
export type OrganizeForm =
  { action: 'new-folder'; parent: string } | { action: 'rename' | 'move'; path: string; kind: EntryKind; name: string };

/** What the last organizing did, said beside the tree: a folder made, or a file or folder renamed or moved. */
export type Organized =
  | { action: 'created'; path: string }
  | { action: 'renamed' | 'moved'; from: string; to: string; links: number; notes: number };

/** The note open for writing (UC-18 step 4, UC-19). */
export interface OpenNote {
  path: string;
  name: string;
  /** Its item; null for a file another app wrote, until it is saved. */
  itemId: string | null;
  /** The editor's text, its line breaks LF (the file keeps its own, FR-NO-08). */
  text: string;
  saving: SavingState;
  failure: SaveFailure | null;
  notice: NoteNotice | null;
  /** Counts the times the text changed from elsewhere (AF-01), so the editor takes it in without losing its cursor. */
  external: number;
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
  /** The organizing form open (UC-20); null while closed. */
  organizing: OrganizeForm | null;
  /** Why the last organizing did nothing (AF-01, AF-02). */
  organizeProblem: NotesProblem | null;
  /** What the last organizing did. */
  organized: Organized | null;
  /** Whether the open note shows in read mode, rendered (FR-NO-05). */
  reading: boolean;
  /** This device's writing mode and toolbar (FR-NO-07). */
  writing: WritingSettings;
  /** Reads the tree, the templates and the writing settings. */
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
  /** Saves typed text now: when the editor loses focus or closes, and before another note opens. */
  flush: () => Promise<void>;
  /** Opens the new-folder form on `parent` (`''`: the vault's top). */
  startNewFolder: (parent: string) => void;
  /** Opens the rename form on the file or folder at `path`. */
  startRename: (path: string) => void;
  /** Opens the move form on the file or folder at `path`. */
  startMove: (path: string) => void;
  cancelOrganizing: () => void;
  /** Makes an empty folder `name` in `parent`; answers whether it did, else `organizeProblem` says why (AF-01). */
  createFolder: (parent: string, name: string) => Promise<boolean>;
  /** Renames the file or folder at `path`, its links following; the open note follows it (UC-20). */
  rename: (path: string, name: string) => Promise<boolean>;
  /** Moves the file or folder at `path` into `folder`, its links following; the open note follows it (UC-20). */
  move: (path: string, folder: string) => Promise<boolean>;
  /** Reads the tree again, and takes in a change of the open note's file (AF-01): after a sync brought changes. */
  refresh: () => Promise<void>;
  /** Switches the open note between read mode and writing, in one action (FR-NO-05). */
  toggleReading: () => void;
  /** Reads this device's writing settings. */
  loadWriting: () => Promise<void>;
  /** Changes this device's writing settings (UC-19 step 4). */
  setWriting: (settings: Partial<WritingSettings>) => Promise<void>;
  /** Takes in another device's change when it is the open note's (AF-01), following it when it was renamed. */
  receive: (change: RemoteChange) => void;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
}

/**
 * The part of sync the notes follow: a finished sync may have brought other devices' changes, and each change applied
 * to a note says which, so the open note takes it in (UC-19 AF-01).
 */
export interface NotesSyncSource {
  subscribe(listener: (state: SyncState) => void): () => void;
  onRemoteChange(listener: (change: RemoteChange) => void): () => void;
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
  if (error instanceof FolderIntoItselfError) {
    return { kind: 'into-itself' };
  }
  if (error instanceof EntryNotFoundError) {
    return { kind: 'not-found' };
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

function failureOf(error: unknown): SaveFailure {
  if (error instanceof NoteWriteFailedError) {
    return error.problem;
  }
  return problemOf(error).kind === 'locked' ? 'locked' : 'unknown';
}

function counts(result: OrganizeResult) {
  return { from: result.from, to: result.to, links: result.links, notes: result.updated.length };
}

/** Who changed a note when no sync said so: another app, through the vault folder (UC-17). */
const ANOTHER_APP = 'another app';

function foldersOf(folder: VaultTreeFolder): string[] {
  return folder.folders.flatMap((child) => [child.path, ...foldersOf(child)]);
}

/** The file or folder of the tree at `path`: its kind and its name as the tree shows it; null when it is not there. */
function entryAt(folder: VaultTreeFolder, path: string): { kind: EntryKind; name: string } | null {
  const file = folder.files.find((each) => each.path === path);
  if (file !== undefined) {
    return { kind: file.note ? 'note' : 'file', name: file.name };
  }
  for (const child of folder.folders) {
    if (child.path === path) {
      return { kind: 'folder', name: child.name };
    }
    const inner = entryAt(child, path);
    if (inner !== null) {
      return inner;
    }
  }
  return null;
}

/**
 * The notes on screen (UC-18, UC-19): the vault folder's file tree, the new-note form with its folder and template,
 * creating a note and opening it for writing. The text is saved a pause after typing and whenever the editor asks,
 * changing only what was typed in the file (FR-NO-08). A change from another device or app that lands in the open note
 * is taken into the editor, merged with the typing, or kept as a conflict copy (AF-01); a save that fails keeps the text
 * and says why, and the next change tries again (AF-02).
 */
export function createNotesStore({ notes, sync, saveDelayMs = 400 }: NotesStoreOptions): StoreApi<NotesState> {
  const store = createStore<NotesState>()((set, get) => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    /** The open note's file as last read or written: what the editor's text is a change of. */
    let base: NoteDocument | null = null;
    /** Saves and takes-in run one at a time, in order. */
    let chain: Promise<void> = Promise.resolve();

    const withTree = async (service: Notes) => {
      const tree = await service.tree();
      set({ tree, folders: foldersOf(tree), loadProblem: null });
    };

    const serial = (work: () => Promise<void>): Promise<void> => {
      chain = chain.then(work, work);
      return chain;
    };

    /** Applies what saving did to the open note, typing done meanwhile included. */
    const settle = async (service: Notes, path: string, sent: string, result: NoteSaveResult, by: string) => {
      const now = get().open;
      if (now?.path !== path) {
        return;
      }
      let { text, external, notice } = now;
      // What was typed while saving goes onto what the file holds now; where it overlaps the change that landed, the
      // base stays, so the next save merges the lines and keeps both (AF-01).
      const rebased = text === sent ? result.document.text : rebaseText(sent, text, result.document.text);
      if (rebased !== null) {
        base = result.document;
        if (rebased !== text) {
          text = rebased;
          external += 1;
        }
      }
      if (result.outcome === 'reloaded' || result.outcome === 'merged') {
        notice = { kind: 'updated', by };
      } else if (result.outcome === 'conflict-copy' && result.conflictCopy !== undefined) {
        notice = { kind: 'conflict-copy', by, copy: result.conflictCopy };
        await withTree(service);
      }
      const saved = rebased !== null && text === result.document.text;
      set({ open: { ...now, text, external, notice, failure: null, saving: saved ? 'saved' : 'unsaved' } });
      if (!saved) {
        schedule();
      }
    };

    /**
     * Saves the open note, or only takes in a change of its file when nothing was typed (`force`); `quiet` for a change
     * this device made itself (links rewritten by organizing), which needs no notice.
     */
    const saveNow = async (options: { force?: boolean; by?: string; quiet?: boolean } = {}): Promise<void> => {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      const open = get().open;
      if (notes === null || open === null || base === null || (open.saving !== 'unsaved' && options.force !== true)) {
        return;
      }
      const service = notes();
      const sent = open.text;
      const by = options.by ?? ANOTHER_APP;
      set({ open: { ...open, saving: open.saving === 'unsaved' ? 'saving' : open.saving } });
      try {
        const result = await service.save({ path: open.path, base, next: base.withText(sent), by });
        const quiet = options.quiet === true && result.outcome !== 'conflict-copy';
        await settle(service, open.path, sent, quiet ? { ...result, outcome: 'saved' } : result, by);
      } catch (error) {
        const now = get().open;
        if (now?.path === open.path) {
          set({ open: { ...now, saving: 'failed', failure: failureOf(error) } });
        }
      }
    };

    const save = (options: { force?: boolean; by?: string } = {}): Promise<void> => serial(() => saveNow(options));

    /** Makes the open note follow what organizing did: its new path, and its links rewritten. */
    const follow = async (result: OrganizeResult) => {
      const open = get().open;
      if (open === null) {
        return;
      }
      const path = result.moved.find((each) => each.from === open.path)?.to ?? open.path;
      if (path !== open.path) {
        set({ open: { ...open, path, name: noteTitle(path) } });
      }
      if (result.updated.includes(path)) {
        await saveNow({ force: true, quiet: true });
      }
    };

    /** Runs an organizing operation after the typing is saved, saves waiting meanwhile, then reads the tree again. */
    const organize = async (
      work: (service: Notes) => Promise<OrganizeResult>,
      summary: (result: OrganizeResult) => Organized,
    ): Promise<boolean> => {
      if (notes === null || get().busy) {
        return false;
      }
      set({ busy: true, organizeProblem: null });
      try {
        await get().flush();
        const service = notes();
        let result: OrganizeResult | undefined;
        await serial(async () => {
          result = await work(service);
          await follow(result);
        });
        await withTree(service);
        set({ organizing: null, organized: result === undefined ? null : summary(result) });
        return true;
      } catch (error) {
        set({ organizeProblem: problemOf(error) });
        return false;
      } finally {
        set({ busy: false });
      }
    };

    const startOrganizing = (action: 'rename' | 'move', path: string) => {
      const tree = get().tree;
      const entry = tree === null ? null : entryAt(tree, path);
      if (entry !== null) {
        set({ organizing: { action, path, ...entry }, organizeProblem: null, creating: null });
      }
    };

    const schedule = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        void save();
      }, saveDelayMs);
    };

    const show = async (service: Notes, path: string) => {
      const opened = await service.open(path);
      base = opened.document;
      set({
        open: {
          path: opened.path,
          name: noteTitle(opened.path),
          itemId: opened.itemId,
          text: opened.document.text,
          saving: 'saved',
          failure: null,
          notice: null,
          external: 0,
        },
        reading: false,
      });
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
      organizing: null,
      organizeProblem: null,
      organized: null,
      reading: false,
      writing: DEFAULT_WRITING_SETTINGS,

      async load() {
        if (notes === null) {
          return;
        }
        try {
          const service = notes();
          await withTree(service);
          set({ templates: await service.templates(), writing: await service.writingSettings() });
        } catch (error) {
          set({ loadProblem: problemOf(error) });
        }
      },

      startCreating(folder) {
        set({ creating: { folder }, createProblem: null, organizing: null });
      },

      startNewFolder(parent) {
        set({ organizing: { action: 'new-folder', parent }, organizeProblem: null, creating: null });
      },

      startRename(path) {
        startOrganizing('rename', path);
      },

      startMove(path) {
        startOrganizing('move', path);
      },

      cancelOrganizing() {
        set({ organizing: null, organizeProblem: null });
      },

      async createFolder(parent, name) {
        if (notes === null || get().busy) {
          return false;
        }
        set({ busy: true, organizeProblem: null });
        try {
          const service = notes();
          const created = await service.createFolder(parent === '' ? name : `${parent}/${name}`);
          await withTree(service);
          set({ organizing: null, organized: { action: 'created', path: created.path } });
          return true;
        } catch (error) {
          set({ organizeProblem: problemOf(error) });
          return false;
        } finally {
          set({ busy: false });
        }
      },

      rename(path, name) {
        return organize(
          (service) => service.rename(path, name),
          (result) => ({ action: 'renamed', ...counts(result) }),
        );
      },

      move(path, folder) {
        return organize(
          (service) => service.move(path, folder),
          (result) => ({ action: 'moved', ...counts(result) }),
        );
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
          await show(service, created.path);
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
          await show(notes(), path);
          set({ loadProblem: null });
        } catch (error) {
          base = null;
          set({ open: null, loadProblem: problemOf(error) });
        }
      },

      edit(text) {
        const open = get().open;
        if (open === null || text === open.text) {
          return;
        }
        set({ open: { ...open, text, saving: 'unsaved' } });
        schedule();
      },

      async flush() {
        await save();
      },

      async refresh() {
        if (notes === null) {
          return;
        }
        try {
          await withTree(notes());
        } catch {
          // The next sync or opening tries again; what is on screen stays.
        }
        await save({ force: true });
      },

      toggleReading() {
        set({ reading: !get().reading });
      },

      async loadWriting() {
        try {
          set({ writing: (await notes?.().writingSettings()) ?? DEFAULT_WRITING_SETTINGS });
        } catch {
          // The defaults stay.
        }
      },

      async setWriting(settings) {
        set({ writing: { ...get().writing, ...settings } });
        try {
          await notes?.().setWritingSettings(settings);
        } catch {
          // Shown for now; the setting is kept the next time it can be.
        }
      },

      forget() {
        clearTimeout(saveTimer);
        saveTimer = undefined;
        base = null;
        set({
          tree: null,
          folders: [],
          templates: NO_TEMPLATES,
          loadProblem: null,
          creating: null,
          createProblem: null,
          open: null,
          organizing: null,
          organizeProblem: null,
          organized: null,
          reading: false,
        });
      },

      receive(change) {
        const open = get().open;
        if (open === null || (change.itemId !== open.itemId && change.name !== open.path)) {
          return;
        }
        if (change.name !== open.path) {
          // Renamed or moved on another device: the same note, at its new path.
          set({ open: { ...open, path: change.name, name: noteTitle(change.name), itemId: change.itemId } });
        }
        void save({ force: true, by: change.by });
      },
    };
  });
  // A change of another device applied to the open note is taken into the editor (AF-01).
  sync?.onRemoteChange((change) => {
    if (change.kind === 'note') {
      store.getState().receive(change);
    }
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
