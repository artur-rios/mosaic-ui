import {
  ANOTHER_DEVICE,
  ATTACHMENT_KIND,
  AttachmentTooLargeError,
  AttachmentWriteFailedError,
  DEFAULT_ATTACHMENTS_FOLDER,
  DEFAULT_WRITING_SETTINGS,
  DRAWING_KIND,
  EntryNameInvalidError,
  EntryNotFoundError,
  FolderIntoItselfError,
  FolderNameInvalidError,
  findSubpath,
  isDrawingPath,
  isMosaicError,
  isNotePath,
  isProgramFile,
  linkChecklistLineInNote,
  LinkTargets,
  noteForLink,
  noteHeadings,
  rebaseText,
  NoteWriteFailedError,
  taskOfChecklistLine,
  withChecklistLineLinked,
  VaultFileNotFoundError,
  noteTitle,
  pastedImageName,
  PROJECT_RECORD_KINDS,
  type Backlink,
  type ChecklistLine,
  type ConflictCopy,
  type CreateDrawingInput,
  type CreateNoteInput,
  type DeletedToTrash,
  type EntryKind,
  type EntryNameProblem,
  type NoteDocument,
  type NoteHeading,
  type Notes,
  type NoteSaveResult,
  type NoteTemplates,
  type NoteWriteProblem,
  type OrganizeResult,
  type PinnedNote,
  type RemoteChange,
  type SyncState,
  type VaultTreeFolder,
  type WritingSettings,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { AttachVia } from '../editor/NoteEditor';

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

/**
 * A conflict copy open beside its note (UC-16 step 3, FR-SY-19): its path, the device and the date its name gives, and
 * its text, read as it is now.
 */
export interface BesideCopy extends ConflictCopy {
  text: string;
}

/** The organizing form open in the notes pane (UC-20): a new folder in `parent`, or renaming or moving `path`. */
export type OrganizeForm =
  { action: 'new-folder'; parent: string } | { action: 'rename' | 'move'; path: string; kind: EntryKind; name: string };

/**
 * What the last organizing did, said beside the tree: a folder made, a file or folder renamed or moved, or one put in
 * the Trash (UC-50), with how many files and folders in it went with it.
 */
export type Organized =
  | { action: 'created'; path: string }
  | { action: 'renamed' | 'moved'; from: string; to: string; links: number; notes: number }
  | { action: 'trashed'; kind: EntryKind; path: string; files: number; folders: number };

/**
 * What another device's change did about the Trash (UC-50), said by the notes: it put the open note there, which closed
 * (`trashed`); or it changed a note, drawing or file deleted here, which came back, a change winning over a deletion
 * (`came-back`). With its path then, and that device's name. Or another device deleted permanently a note, drawing or
 * file changed here and not synced yet, and the change was kept as a new one at `path` (`kept`, UC-52, FR-SY-27), with
 * the name of the device that deleted it when it is known, null otherwise.
 */
export type TrashNotice =
  { kind: 'trashed' | 'came-back'; path: string; by: string } | { kind: 'kept'; path: string; by: string | null };

/** The device a permanent deletion is said to come from: null when none can be named (UC-52). */
function deletedBy(by: string | undefined): string | null {
  return by === undefined || by === ANOTHER_DEVICE || by === ANOTHER_APP ? null : by;
}

/** What the last pin action did (UC-24): the note at `path` is pinned now, or unpinned (AF-01). */
export interface PinChangeShown {
  path: string;
  pinned: boolean;
}

/**
 * What following a link found instead of a note to open (UC-21): the heading it names is not in the note, which opened at
 * its start (AF-02); it leads to a file that is not a note; or to nothing, and is not a link to a note to create.
 */
export type LinkNotice =
  | { kind: 'heading-missing'; heading: string; note: string }
  | { kind: 'not-a-note'; path: string }
  | { kind: 'not-in-vault'; path: string }
  /** UC-23 AF-03: a file that is not a note, which the system could not open. */
  | { kind: 'cannot-open'; path: string }
  /** A program, an installer or a script: the app never starts one (UC-23 AF-03). */
  | { kind: 'program'; path: string };

/**
 * Why a file was not added to the open note (UC-23), named by the file: it is larger than the server's item limit
 * (AF-01), it could not be written, or the notes failed otherwise.
 */
export type AttachProblem = { name: string } & (
  { kind: 'too-large'; limitBytes: number } | { kind: 'write-failed'; problem: NoteWriteProblem } | NotesProblem
);

/** Where the open note shows from: a line, and the heading on it for read mode; each `seq` asks again. */
export interface NoteJump {
  line: number;
  heading: string | null;
  seq: number;
}

/** A link followed (UC-21 step 3): its path as written (`''` for the note itself) and its heading or block. */
/** A drawing to open in the canvas (UC-26, FR-DG-05): each ask has its own number, so the same drawing opens again. */
export interface DrawingToOpen {
  path: string;
  seq: number;
}

export interface FollowedLink {
  path: string;
  subpath: string | null;
}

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
  /** Where to show it from, when a link or a backlink opened it (UC-21); null for its start. */
  jump: NoteJump | null;
}

/**
 * A checklist line being made a task (UC-37 steps 1 and 2): the note and the line as they were when it was chosen, and
 * the task its text proposes, a longer text split between the title and the description (AF-01).
 */
export interface ChecklistTaskForm {
  path: string;
  line: ChecklistLine;
  title: string;
  description: string | null;
  /** Whether the text was longer than a title holds. */
  split: boolean;
  /** Counts the forms opened, so each opens anew. */
  seq: number;
}

/** What making a task of a checklist line did (UC-37 step 4): the task's title, its project, and the line rewritten. */
export interface ChecklistNotice {
  title: string;
  project: string;
  /** Whether the line now links to the task; false when it changed meanwhile and was left as it is. */
  rewritten: boolean;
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
  /**
   * The new-note form, open on the folder it was started from (step 1), with a name when a link to a missing note
   * offered it (UC-21 AF-01); null while closed.
   */
  creating: { folder: string; name?: string } | null;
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
  /** The vault's files as links lead to them (UC-21): what `[[` suggests and links are resolved against. */
  targets: LinkTargets;
  /** The open note's backlinks with their context (FR-NO-12): null while read, `unavailable` when they cannot be. */
  backlinks: Backlink[] | 'unavailable' | null;
  /** What the last link followed found instead of a note to open. */
  linkNotice: LinkNotice | null;
  /** Why the last file was not added to the open note (UC-23). */
  attachProblem: AttachProblem | null;
  /** The folder this device puts attachments in (UC-23 step 2): `''` is the vault's top. */
  attachmentsFolder: string;
  /** Why the last choice of the attachments folder did nothing. */
  attachmentsFolderProblem: NotesProblem | null;
  /** The pinned notes (UC-24), by title, read with the tree: never a deleted note's (AF-02). */
  pinned: PinnedNote[];
  /** What the last pin action did. */
  pinChange: PinChangeShown | null;
  /** Why the last pin action did nothing. */
  pinProblem: NotesProblem | null;
  /** The open note another device put in the Trash (UC-50), said where it was. */
  trashNotice: TrashNotice | null;
  /** The conflict copy open beside the open note (UC-16 step 3); null when none is. */
  beside: BesideCopy | null;
  /** Why the copy asked for could not be opened beside the note, or deleted. */
  besideProblem: NotesProblem | null;
  /** Opens the conflict copy at `path` beside the open note (FR-SY-19), which stays open for writing. */
  openBeside: (path: string) => Promise<void>;
  /** Closes the copy beside the note. */
  closeBeside: () => void;
  /**
   * Deletes the conflict copy at `path` to the Trash (UC-16 step 4, UC-50), closing it beside the note; the note's mark
   * goes with its last copy. Answers whether it went.
   */
  deleteCopy: (path: string) => Promise<boolean>;
  /** The new-drawing form's folder while it is open (UC-26 step 1). */
  creatingDrawing: { folder: string } | null;
  /** Why the drawing was not created (AF-01). */
  drawingProblem: NotesProblem | null;
  /** The drawing the screen is to open in the canvas, until it says it did. */
  drawingToOpen: DrawingToOpen | null;
  /**
   * Counts the changes to the vault's embedded files that other devices made (UC-26 step 3): embeds show again when it
   * changes, so a drawing's preview follows the drawing.
   */
  embedsVersion: number;
  startCreatingDrawing: (folder: string) => void;
  cancelCreatingDrawing: () => void;
  /** Creates an empty drawing; answers whether it did, and asks for it to open. */
  createDrawing: (input: CreateDrawingInput) => Promise<boolean>;
  /** Asks for the drawing at `path` to open in the canvas, the open note saved first. */
  openDrawing: (path: string) => Promise<void>;
  /** The screen opened the drawing asked for. */
  drawingOpened: () => void;
  /**
   * Pins the note at `path`, or unpins it when it is pinned (UC-24 steps 1 and 2, AF-01); answers whether it did, else
   * `pinProblem` says why.
   */
  togglePin: (path: string) => Promise<boolean>;
  /** Reads the tree, the templates and the writing settings. */
  load: () => Promise<void>;
  /** Opens the new-note form on `folder` (`''`: the vault's root). */
  startCreating: (folder: string) => void;
  cancelCreating: () => void;
  /** Creates the note and opens it (steps 2–4); answers whether it was created, else `createProblem` says why. */
  create: (input: CreateNoteInput) => Promise<boolean>;
  /** Sets the templates folder (AF-02) and reads its templates. */
  chooseTemplatesFolder: (folder: string) => Promise<void>;
  /** Opens the note at `path`, at a line or at a link's heading or block (UC-21) when given. */
  openNote: (path: string, at?: { line?: number; subpath?: string | null }) => Promise<void>;
  /**
   * Follows a link of the open note (UC-21 step 3): opens its note at its heading (at its start when the heading is gone,
   * AF-02), or, when no note is there, opens the new-note form on the name and folder the link gives (AF-01).
   */
  follow: (link: FollowedLink) => Promise<void>;
  /** The headings of the note at `path`, for `[[Note#` (UC-21 step 1). */
  headings: (path: string) => Promise<NoteHeading[]>;
  /** Reads the open note's backlinks again (FR-NO-12). */
  loadBacklinks: () => Promise<void>;
  /**
   * Adds `files` to the vault for the open note (UC-23 steps 1 and 2), a pasted image named for when it was pasted;
   * answers their embeds, in order, for the editor to insert. Stops at the first refused, which `attachProblem` names.
   */
  attach: (files: readonly File[], via: AttachVia) => Promise<string[]>;
  /** The bytes of the vault's file at `path`, which an embed shows (step 3). */
  readFile: (path: string) => Promise<Uint8Array>;
  /** Chooses this device's attachments folder (`''` for the vault's top). */
  chooseAttachmentsFolder: (folder: string) => Promise<void>;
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
  /**
   * Puts the note, file or folder at `path` in the Trash (UC-50), a folder with everything in it (AF-01), after the
   * typing is saved; the open note closes when it went. No confirmation: the Trash is the undo. Answers whether it went.
   */
  trash: (path: string) => Promise<boolean>;
  /** Reads the tree again, and takes in a change of the open note's file (AF-01): after a sync brought changes. */
  refresh: () => Promise<void>;
  /** Switches the open note between read mode and writing, in one action (FR-NO-05). */
  toggleReading: () => void;
  /** Reads this device's writing settings, and its attachments folder. */
  loadWriting: () => Promise<void>;
  /** Changes this device's writing settings (UC-19 step 4). */
  setWriting: (settings: Partial<WritingSettings>) => Promise<void>;
  /** Takes in another device's change when it is the open note's (AF-01), following it when it was renamed. */
  receive: (change: RemoteChange) => void;
  /** The device signed out or its session ended: nothing of the vault stays on screen. */
  forget: () => void;
  /** The task form open for a checklist line of the open note (UC-37); null while closed. */
  checklistTask: ChecklistTaskForm | null;
  /** What the last task made of a checklist line did; null until one is, and once another note opens. */
  checklistNotice: ChecklistNotice | null;
  /** Opens the task form for the checklist line `line` of the open note (UC-37 step 1). */
  startChecklistTask: (line: ChecklistLine) => void;
  /** Closes the task form: nothing is made. */
  cancelChecklistTask: () => void;
  /**
   * The task `task` was made of the form's line, in the project named `project` (step 3): the line is rewritten as a link
   * to it and the note saved (step 4), found again by its text when the note changed meanwhile; when it is gone or
   * ambiguous, the note stays as it is. Answers whether the line was rewritten, and says it.
   */
  checklistTaskMade: (task: { id: string; title: string }, project: string) => Promise<boolean>;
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
  /**
   * Opens the vault's file at `path` with the system (UC-23 AF-03): with its app where the app is installed, a download
   * on the web. Without it, a link to a file that is not a note says so.
   */
  openFile?: (path: string) => Promise<void>;
  /** The time a pasted image is named after. */
  now?: () => Date;
}

const NO_TEMPLATES: NoteTemplates = { folder: null, templates: [] };
const NO_TARGETS = new LinkTargets([]);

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

/** Why a file was not added to the vault (UC-23 AF-01, UC-27 AF-02), named by the file. */
export function attachProblemOf(name: string, error: unknown): AttachProblem {
  if (error instanceof AttachmentTooLargeError) {
    return { name, kind: 'too-large', limitBytes: error.limitBytes };
  }
  if (error instanceof AttachmentWriteFailedError) {
    return { name, kind: 'write-failed', problem: error.problem };
  }
  return { name, ...problemOf(error) };
}

/** The name a file is added under: a pasted image's is when it was pasted, as Obsidian names it. */
function attachedName(file: File, via: AttachVia, now: () => Date): string {
  return via === 'paste' && file.type.startsWith('image/') ? pastedImageName(now(), file.type) : file.name;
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

function filesOf(folder: VaultTreeFolder): string[] {
  return [...folder.files.map((file) => file.path), ...folder.folders.flatMap(filesOf)];
}

/** The tree's files as links lead to them: every file the tree shows. */
function targetsOf(tree: VaultTreeFolder): LinkTargets {
  return new LinkTargets(filesOf(tree).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The conflict copies beside the file at `path` (UC-16 step 2), as the tree shows them; none without a tree. */
export function conflictCopiesOf(tree: VaultTreeFolder | null, path: string): ConflictCopy[] {
  if (tree === null) {
    return [];
  }
  const file = tree.files.find((each) => each.path === path);
  if (file !== undefined) {
    return file.conflictCopies ?? [];
  }
  for (const folder of tree.folders) {
    const copies = conflictCopiesOf(folder, path);
    if (copies.length > 0) {
      return copies;
    }
  }
  return [];
}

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
export function createNotesStore({
  notes,
  sync,
  saveDelayMs = 400,
  openFile,
  now = () => new Date(),
}: NotesStoreOptions): StoreApi<NotesState> {
  const store = createStore<NotesState>()((set, get) => {
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    /** The open note's file as last read or written: what the editor's text is a change of. */
    let base: NoteDocument | null = null;
    /** Saves and takes-in run one at a time, in order. */
    let chain: Promise<void> = Promise.resolve();

    const withTree = async (service: Notes) => {
      const tree = await service.tree();
      const pinned = await service.pinnedNotes();
      set({ tree, folders: foldersOf(tree), loadProblem: null, targets: targetsOf(tree), pinned });
      await followBeside(service);
    };

    /** The copy beside the open note, read again: closed once it is no longer beside it (deleted, renamed by hand). */
    const followBeside = async (service: Notes) => {
      const { beside, open, tree } = get();
      if (beside === null) {
        return;
      }
      const copy =
        open === null ? undefined : conflictCopiesOf(tree, open.path).find((each) => each.path === beside.path);
      if (copy === undefined) {
        set({ beside: null });
        return;
      }
      try {
        const text = await service.read(copy.path);
        if (get().beside?.path === copy.path && text !== get().beside?.text) {
          set({ beside: { ...copy, text } });
        }
      } catch {
        set({ beside: null });
      }
    };

    /**
     * Releases the pins of notes deleted since (UC-24 AF-02): put in the Trash by a sync, or removed by another app. What
     * cannot be released now (a locked vault) is tried at the next reading; the pinned notes never list them meanwhile.
     */
    const releasePins = async (service: Notes) => {
      await service.reconcilePins().catch(() => 0);
    };

    /** Each jump asked for has its own number, so the same line asked again jumps again. */
    let jumps = 0;
    /** Each drawing asked to open has its own number too. */
    let drawingAsks = 0;
    const jumpTo = (text: string, line: number): NoteJump => ({
      line,
      heading: noteHeadings(text).find((heading) => heading.line === line)?.text ?? null,
      seq: ++jumps,
    });

    /** Where `at` asks the note to show from; says when its heading is gone (AF-02), which shows it from its start. */
    const jumpFor = (path: string, text: string, at?: { line?: number; subpath?: string | null }): NoteJump | null => {
      if (at?.subpath !== undefined && at.subpath !== null) {
        const line = findSubpath(text, at.subpath);
        if (line === null) {
          set({
            linkNotice: { kind: 'heading-missing', heading: at.subpath.replace(/^#/u, ''), note: noteTitle(path) },
          });
        }
        return line === null ? { line: 1, heading: null, seq: ++jumps } : jumpTo(text, line);
      }
      return at?.line === undefined ? null : jumpTo(text, at.line);
    };

    let backlinksAsked = 0;
    const loadBacklinks = async () => {
      const open = get().open;
      const asked = ++backlinksAsked;
      if (notes === null || open === null) {
        set({ backlinks: null });
        return;
      }
      let backlinks: Backlink[] | 'unavailable';
      try {
        backlinks = await notes().backlinks(open.path);
      } catch {
        backlinks = 'unavailable';
      }
      // Only the latest reading of the note still open counts.
      if (asked === backlinksAsked && get().open?.path === open.path) {
        set({ backlinks });
      }
    };

    /** Follows the vault's links being indexed: the open note's backlinks are read again. */
    let watching = false;
    const watchLinks = async (service: Notes) => {
      if (watching) {
        return;
      }
      watching = true;
      try {
        await service.onIndexChanged(() => {
          void loadBacklinks();
        });
      } catch {
        watching = false;
      }
    };

    const serial = (work: () => Promise<void>): Promise<void> => {
      chain = chain.then(work, work);
      return chain;
    };

    /** Applies what saving did to the open note, typing done meanwhile included. */
    const settle = async (service: Notes, path: string, sent: string, result: NoteSaveResult, by: string) => {
      let now = get().open;
      if (now?.path !== path) {
        return;
      }
      if (result.kept !== undefined) {
        // Deleted permanently on another device while the typing waited (UC-52, FR-SY-27): kept as a new note, which the
        // editor follows.
        const { kept } = result;
        now = { ...now, path: kept.path, name: noteTitle(kept.path), itemId: kept.itemId };
        set({ trashNotice: { kind: 'kept', path: kept.path, by: deletedBy(by) } });
        await withTree(service);
        void loadBacklinks();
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
        const result = await service.save({
          path: open.path,
          base,
          next: base.withText(sent),
          by,
          itemId: open.itemId,
        });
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
        void loadBacklinks();
      }
      const beside = get().beside;
      const besideTo = beside === null ? undefined : result.moved.find((each) => each.from === beside.path)?.to;
      if (beside !== null && besideTo !== undefined) {
        // The note's copies follow it (UC-20 with UC-16): the one beside it is the same file at its new path.
        set({ beside: { ...beside, path: besideTo } });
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
      set({ busy: true, organizeProblem: null, pinChange: null });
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

    const show = async (service: Notes, path: string, at?: { line?: number; subpath?: string | null }) => {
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
          jump: jumpFor(opened.path, opened.document.text, at),
        },
        backlinks: null,
      });
      void loadBacklinks();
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
      targets: NO_TARGETS,
      backlinks: null,
      linkNotice: null,
      attachProblem: null,
      attachmentsFolder: DEFAULT_ATTACHMENTS_FOLDER,
      attachmentsFolderProblem: null,
      pinned: [],
      pinChange: null,
      pinProblem: null,
      trashNotice: null,
      beside: null,
      besideProblem: null,
      creatingDrawing: null,
      drawingProblem: null,
      drawingToOpen: null,
      embedsVersion: 0,
      checklistTask: null,
      checklistNotice: null,

      startChecklistTask(line) {
        const open = get().open;
        if (open === null) {
          return;
        }
        const proposed = taskOfChecklistLine(line.text);
        set({
          checklistTask: { path: open.path, line, ...proposed, seq: (get().checklistTask?.seq ?? 0) + 1 },
          checklistNotice: null,
        });
      },

      cancelChecklistTask() {
        set({ checklistTask: null });
      },

      async checklistTaskMade(task, project) {
        const form = get().checklistTask;
        if (form === null) {
          return false;
        }
        set({ checklistTask: null });
        const open = get().open;
        let rewritten = false;
        if (open?.path === form.path) {
          // The editor's text, with what was typed since: saved as typing is, merged with any change that came meanwhile.
          const next = withChecklistLineLinked(open.text, form.line, task.id);
          if (next !== null) {
            rewritten = true;
            set({ open: { ...open, text: next, external: open.external + 1, saving: 'unsaved' } });
            await save();
          }
        } else if (notes !== null) {
          rewritten = await linkChecklistLineInNote(notes(), form.path, form.line, task.id).catch(() => false);
        }
        set({ checklistNotice: { title: task.title, project, rewritten } });
        return rewritten;
      },

      async openBeside(path) {
        if (notes === null) {
          return;
        }
        set({ besideProblem: null });
        try {
          const service = notes();
          const text = await service.read(path);
          const open = get().open;
          const copy = (open === null ? [] : await service.conflictCopies(open.path)).find(
            (each) => each.path === path,
          );
          if (copy === undefined) {
            set({ besideProblem: { kind: 'not-found' } });
            return;
          }
          set({ beside: { ...copy, text } });
        } catch (error) {
          set({ besideProblem: error instanceof VaultFileNotFoundError ? { kind: 'not-found' } : problemOf(error) });
        }
      },

      closeBeside() {
        set({ beside: null, besideProblem: null });
      },

      async deleteCopy(path) {
        set({ besideProblem: null });
        const deleted = await get().trash(path);
        if (deleted && get().beside?.path === path) {
          set({ beside: null });
        }
        return deleted;
      },

      startCreatingDrawing(folder) {
        set({ creatingDrawing: { folder }, drawingProblem: null, creating: null, organizing: null });
      },

      cancelCreatingDrawing() {
        set({ creatingDrawing: null, drawingProblem: null });
      },

      async createDrawing(input) {
        if (notes === null || get().busy) {
          return false;
        }
        set({ busy: true, drawingProblem: null });
        try {
          await get().flush();
          const service = notes();
          const created = await service.createDrawing(input);
          set({ creatingDrawing: null });
          await withTree(service);
          await get().openDrawing(created.path);
          return true;
        } catch (error) {
          set({ drawingProblem: problemOf(error) });
          return false;
        } finally {
          set({ busy: false });
        }
      },

      async openDrawing(path) {
        await get().flush();
        set({ drawingToOpen: { path, seq: ++drawingAsks }, linkNotice: null });
      },

      drawingOpened() {
        set({ drawingToOpen: null });
      },

      async load() {
        if (notes === null) {
          return;
        }
        try {
          const service = notes();
          void watchLinks(service);
          await releasePins(service);
          await withTree(service);
          set({
            templates: await service.templates(),
            writing: await service.writingSettings(),
            attachmentsFolder: await service.attachmentsFolder(),
          });
        } catch (error) {
          set({ loadProblem: problemOf(error) });
        }
      },

      startCreating(folder) {
        set({ creating: { folder }, createProblem: null, organizing: null, creatingDrawing: null });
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

      async trash(path) {
        if (notes === null || get().busy) {
          return false;
        }
        set({ busy: true, organizeProblem: null, organized: null, pinChange: null, trashNotice: null });
        try {
          // The typing is saved first, so the Trash keeps the note as it was written.
          await get().flush();
          const service = notes();
          let result: DeletedToTrash | undefined;
          await serial(async () => {
            result = await service.trash(path);
            const open = get().open;
            if (open !== null && result.files.includes(open.path)) {
              clearTimeout(saveTimer);
              saveTimer = undefined;
              base = null;
              set({ open: null, backlinks: null, beside: null });
            }
          });
          await withTree(service);
          if (result !== undefined) {
            const { kind, files, folders } = result;
            set({
              organizing: null,
              organized: { action: 'trashed', kind, path: result.path, files: files.length, folders: folders.length },
            });
          }
          return true;
        } catch (error) {
          set({ organizeProblem: problemOf(error) });
          return false;
        } finally {
          set({ busy: false });
        }
      },

      cancelCreating() {
        set({ creating: null, createProblem: null });
      },

      async togglePin(path) {
        if (notes === null || get().busy) {
          return false;
        }
        set({ busy: true, pinProblem: null, pinChange: null, organized: null });
        try {
          const service = notes();
          const change = await service.togglePin(path);
          set({ pinned: await service.pinnedNotes(), pinChange: { path, pinned: change.pinned } });
          return true;
        } catch (error) {
          set({ pinProblem: problemOf(error) });
          return false;
        } finally {
          set({ busy: false });
        }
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
          set({ creating: null, reading: false, linkNotice: null });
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

      async openNote(path, at) {
        if (notes === null) {
          return;
        }
        await get().flush();
        set({
          linkNotice: null,
          trashNotice: null,
          reading: at === undefined ? false : get().reading,
          checklistTask: null,
          checklistNotice: null,
        });
        if (get().open?.path !== path) {
          set({ beside: null, besideProblem: null });
        }
        try {
          await show(notes(), path, at);
          set({ loadProblem: null });
        } catch (error) {
          base = null;
          set({ open: null, loadProblem: problemOf(error) });
        }
      },

      async follow(link) {
        const open = get().open;
        if (notes === null || open === null) {
          return;
        }
        const service = notes();
        set({ linkNotice: null });
        if (link.path === '') {
          // A heading of this note: it stays open, and shows from there.
          const jump = jumpFor(open.path, open.text, { subpath: link.subpath });
          const now = get().open;
          if (now !== null) {
            set({ open: { ...now, jump } });
          }
          return;
        }
        let target = get().targets.resolve(link.path, open.path);
        if (target === null) {
          // A file may have come since the tree was read.
          try {
            await withTree(service);
            target = get().targets.resolve(link.path, open.path);
          } catch {
            // Resolved against what is on screen.
          }
        }
        if (target === null) {
          const placed = noteForLink(link.path, open.path);
          if (placed === null) {
            set({ linkNotice: { kind: 'not-in-vault', path: link.path } });
            return;
          }
          await get().flush();
          set({ creating: { folder: placed.folder, name: placed.name }, createProblem: null, organizing: null });
          return;
        }
        if (isDrawingPath(target)) {
          await get().openDrawing(target);
          return;
        }
        if (!isNotePath(target)) {
          if (openFile === undefined) {
            set({ linkNotice: { kind: 'not-a-note', path: target } });
            return;
          }
          if (isProgramFile(target)) {
            set({ linkNotice: { kind: 'program', path: target } });
            return;
          }
          try {
            await openFile(target);
          } catch {
            set({ linkNotice: { kind: 'cannot-open', path: target } });
          }
          return;
        }
        await get().openNote(target, { subpath: link.subpath });
      },

      async headings(path) {
        return notes === null ? [] : notes().headings(path);
      },

      loadBacklinks,

      async attach(files, via) {
        const open = get().open;
        if (notes === null || open === null) {
          return [];
        }
        const service = notes();
        const embeds: string[] = [];
        set({ attachProblem: null });
        for (const file of files) {
          const name = attachedName(file, via, now);
          try {
            const added = await service.addAttachment({
              name,
              content: new Uint8Array(await file.arrayBuffer()),
              note: open.path,
            });
            embeds.push(added.embed);
          } catch (error) {
            set({ attachProblem: attachProblemOf(name, error) });
            break;
          }
        }
        if (embeds.length > 0) {
          try {
            await withTree(service);
          } catch {
            // The next sync or opening reads it again.
          }
        }
        return embeds;
      },

      async readFile(path) {
        if (notes === null) {
          throw new Error('No vault to read files from.');
        }
        return notes().readFile(path);
      },

      async chooseAttachmentsFolder(folder) {
        if (notes === null) {
          return;
        }
        set({ attachmentsFolderProblem: null });
        try {
          const service = notes();
          await service.setAttachmentsFolder(folder);
          set({ attachmentsFolder: await service.attachmentsFolder(), attachmentsFolderProblem: null });
        } catch (error) {
          set({ attachmentsFolderProblem: problemOf(error) });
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
          const service = notes();
          await releasePins(service);
          await withTree(service);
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
          set({
            writing: (await notes?.().writingSettings()) ?? DEFAULT_WRITING_SETTINGS,
            attachmentsFolder: (await notes?.().attachmentsFolder()) ?? DEFAULT_ATTACHMENTS_FOLDER,
          });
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
          targets: NO_TARGETS,
          backlinks: null,
          linkNotice: null,
          attachProblem: null,
          attachmentsFolder: DEFAULT_ATTACHMENTS_FOLDER,
          attachmentsFolderProblem: null,
          pinned: [],
          pinChange: null,
          pinProblem: null,
          trashNotice: null,
          beside: null,
          besideProblem: null,
          creatingDrawing: null,
          drawingProblem: null,
          drawingToOpen: null,
          checklistTask: null,
          checklistNotice: null,
        });
      },

      receive(change) {
        const open = get().open;
        const kept = change.keptFrom !== undefined && change.keptFrom === open?.itemId;
        if (open === null || (!kept && change.itemId !== open.itemId && change.name !== open.path)) {
          return;
        }
        if (change.trashed && open.saving !== 'unsaved') {
          // Put in the Trash on another device (UC-50): the note closes, what was saved of it in the Trash. Typing still
          // waiting is saved instead, which brings it back: a change wins over a deletion.
          clearTimeout(saveTimer);
          saveTimer = undefined;
          base = null;
          set({
            open: null,
            backlinks: null,
            beside: null,
            trashNotice: { kind: 'trashed', path: open.path, by: change.by },
          });
          return;
        }
        if (change.name !== open.path || kept) {
          // Renamed or moved on another device: the same note, at its new path. Or deleted permanently there while a
          // change of it waited here: kept as a new note (UC-52, FR-SY-27), which the editor follows.
          set({ open: { ...open, path: change.name, name: noteTitle(change.name), itemId: change.itemId } });
          void loadBacklinks();
        }
        void save({ force: true, by: change.by });
      },
    };
  });
  // A change of another device applied to the open note is taken into the editor (AF-01).
  sync?.onRemoteChange((change) => {
    if (PROJECT_RECORD_KINDS.has(change.kind)) {
      // A project's records, which come back with it (UC-31): the projects say so.
      return;
    }
    if (change.keptFrom !== undefined) {
      // Changed here and deleted permanently on another device: kept as a new one (UC-52, FR-SY-27), which the notes say.
      store.setState({ trashNotice: { kind: 'kept', path: change.name, by: deletedBy(change.by) } });
    } else if (change.cameBack) {
      // Deleted here, and changed on another device meanwhile: it came back (UC-50), which the notes say.
      store.setState({ trashNotice: { kind: 'came-back', path: change.name, by: change.by } });
    }
    if (change.kind === 'note') {
      store.getState().receive(change);
    } else if (change.kind === DRAWING_KIND || change.kind === ATTACHMENT_KIND) {
      // An embedded file changed: the open note's embeds show it again (UC-26 step 3).
      store.setState((state) => ({ embedsVersion: state.embedsVersion + 1 }));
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
