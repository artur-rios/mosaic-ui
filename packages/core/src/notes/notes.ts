import { eq } from 'drizzle-orm';

import { sameBytes } from '../encoding';
import { isMosaicError, MosaicError } from '../errors';
import type { Clock } from '../platform/clock';
import { VaultFileNotFoundError } from '../storage/errors';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import type { VaultStore } from '../storage/vault-store';
import { ItemChangedError, type SyncEngine } from '../sync/sync-engine';
import { encryptedItemSize } from '../sync/item-envelope';
import type { RecordStoreSyncItems } from '../sync/sync-items';
import { mergeText } from '../sync/three-way-merge';
import { findTrashEntry, trashEntries, type TrashEntry } from '../trash/trash';
import {
  ATTACHMENT_KIND,
  ATTACHMENTS_FOLDER_KEY,
  attachmentName,
  AttachmentTooLargeError,
  DEFAULT_ATTACHMENTS_FOLDER,
  embedText,
} from './attachments';
import { conflictCopiesIn, type ConflictCopy } from './conflict-copies';
import {
  checkDrawingName,
  DRAWING_KIND,
  emptyDrawing,
  isDrawingPath,
  parseDrawing,
  type DrawingScene,
} from './drawings';
import {
  checkFolderPath,
  checkNoteName,
  FolderNameInvalidError,
  freeEntryName,
  isNotePath,
  noteTitle,
  sameEntryName,
} from './entry-names';
import { noteHeadings, type NoteHeading } from './headings';
import { LinkTargets } from './links';
import type { Backlink, NoteIndex, NoteSearchOptions, NoteSearchResults, OutgoingLink, TagCount } from './note-index';
import { NoteDocument } from './note-document';
import { NotePins, type PinChange, type PinnedNote } from './note-pins';
import { PIN_KIND, readPinRecord } from './pins';
import { RECENT_NOTES, recentNotes, type RecentNote } from './recent-notes';
import {
  isShownPath,
  namesIn,
  spellFolder,
  VaultOrganizer,
  type CreatedFolder,
  type Entry,
  type OrganizeResult,
  type RestoredFromTrash,
  type TrashResult,
} from './organize';

/** A file of the vault as the file tree shows it: a note by its name without `.md`, any other file by its name. */
export interface VaultTreeFile {
  name: string;
  path: string;
  /** Whether it is a note: a Markdown file, which opens for writing. */
  note: boolean;
  /** Set when it is a drawing (UC-26): an `.excalidraw` file, which opens in the canvas. */
  drawing?: true;
  /** Its conflict copies beside it (UC-16 step 2), when it has some. */
  conflictCopies?: ConflictCopy[];
}

/** A file of the vault with conflict copies beside it (UC-16): a note, a drawing or another file, an attachment. */
export interface ConflictedFile {
  path: string;
  kind: 'note' | 'drawing' | 'attachment';
  copies: ConflictCopy[];
}

/** A folder of the vault and what it holds, folders first, each sorted by name without case. */
export interface VaultTreeFolder {
  /** Its name; `''` for the vault's root. */
  name: string;
  /** Its vault path; `''` for the vault's root. */
  path: string;
  folders: VaultTreeFolder[];
  files: VaultTreeFile[];
}

/** What deleting a Trash entry permanently did (UC-52 step 2). */
export interface DeletedPermanently {
  /** The entry deleted: an item, or a folder with what was deleted with it. */
  entry: TrashEntry;
  /**
   * How many of its items wait to be deleted from the remote at the next sync (AF-01); the others were never uploaded
   * and are gone already.
   */
  waiting: number;
}

/** What deleting to the Trash did (UC-50), and how many pinned notes it released (UC-24 AF-02). */
export interface DeletedToTrash extends TrashResult {
  unpinned: number;
}

/** A template: a note of the templates folder (FR-NO-03), named by its path in that folder without `.md`. */
export interface NoteTemplate {
  name: string;
  path: string;
}

export interface NoteTemplates {
  /** The templates folder; null when none is set (UC-18 AF-02). */
  folder: string | null;
  templates: NoteTemplate[];
}

export interface CreateNoteInput {
  /** The note's name, with or without `.md`. */
  name: string;
  /** The folder it goes in, as a vault path; `''` (or `/`) for the vault's root. A folder that does not exist is made. */
  folder: string;
  /** The template whose content the note starts with, by its name in the templates folder; a blank note without one. */
  template?: string;
}

export interface CreatedNote {
  itemId: string;
  path: string;
}

/** A file to add to a note (UC-23 step 1): picked, dropped or pasted. */
export interface AddAttachmentInput {
  /** The file's name as it came: what it is named in the vault, made valid and unused (step 2). */
  name: string;
  /** The file's bytes, copied as they are. */
  content: Uint8Array;
  /** The note it is added to, by its path: its embed is the shortest link from there. */
  note: string;
}

/** The attachment added: its item, its path in the vault, and its embed to insert in the note (step 3). */
export interface AddedAttachment {
  itemId: string;
  path: string;
  embed: string;
}

/** UC-18 AF-02: a template was asked for, but no templates folder is set. */
export class TemplatesFolderNotSetError extends MosaicError {
  constructor(message = 'No templates folder is set: choose one, or create a blank note.') {
    super('templates-folder-not-set', message);
  }
}

/** The template asked for is not a note of the templates folder. */
export class TemplateNotFoundError extends MosaicError {
  constructor() {
    super('template-not-found', 'The templates folder holds no such template.');
  }
}

/** The device setting that names the templates folder (FR-NO-03): this device's own, like the writing mode (FR-NO-07). */
export const TEMPLATES_FOLDER_KEY = 'notes.templates-folder';

/** The device setting of the writing mode (FR-NO-07): `live-preview` or `edit`. */
export const WRITING_MODE_KEY = 'notes.writing-mode';

/** The device setting of the formatting toolbar (FR-NO-06, FR-NO-07): `on` or `off`. */
export const TOOLBAR_KEY = 'notes.toolbar';

/**
 * How a note opens (UC-19 step 1): in live preview, formatting shown as typed outside the line being edited (FR-NO-04),
 * or in edit mode, the Markdown as it is, with one action to read it rendered (FR-NO-05).
 */
export type WritingMode = 'live-preview' | 'edit';

/** This device's writing settings (FR-NO-07): kept on the device, never synced. */
export interface WritingSettings {
  mode: WritingMode;
  /** Whether the formatting toolbar shows (FR-NO-06). */
  toolbar: boolean;
}

export const DEFAULT_WRITING_SETTINGS: WritingSettings = { mode: 'live-preview', toolbar: true };

export interface CreateDrawingInput {
  /** The drawing's name, with or without `.excalidraw`. */
  name: string;
  /** The folder it goes in, as a vault path; `''` (or `/`) for the vault's root. A folder that does not exist is made. */
  folder: string;
}

/** A drawing opened in the canvas (UC-26 step 1): its path, its item (null for a file another app wrote), its file and scene. */
export interface OpenedDrawing {
  path: string;
  itemId: string | null;
  bytes: Uint8Array;
  scene: DrawingScene;
}

export interface SaveDrawingInput {
  path: string;
  /** The file as it was opened or last saved: a file that is no longer this changed meanwhile. */
  base: Uint8Array;
  /** The file to write: the canvas's scene, as Excalidraw writes it. */
  next: Uint8Array;
  /** Who wrote a change found on disk, for its conflict copy's name: the device that signed it, or another app. */
  by?: string;
  /**
   * The drawing's item, as it was opened: when another device put it in the Trash meanwhile, what was drawn brings that
   * same drawing back out of it (UC-50: a change wins over a deletion) rather than making a new one.
   */
  itemId?: string | null;
}

/**
 * What saving a drawing did: nothing changed (`unchanged`); the file is the canvas's (`saved`); the file had changed and
 * nothing was drawn, so the change is taken as it is (`reloaded`); or both changed, so the file keeps what was drawn and
 * the other version is a conflict copy beside it (`conflict-copy`, FR-SY-07). `bytes` is the file as it is now.
 */
/** The new item a change met by a permanent deletion was kept as (UC-52, FR-SY-27). */
export interface KeptAfterDeletion {
  itemId: string;
  path: string;
}

export interface DrawingSaveResult {
  outcome: 'unchanged' | 'saved' | 'reloaded' | 'conflict-copy';
  bytes: Uint8Array;
  /** The conflict copy's path, when one was made. */
  conflictCopy?: string;
  /**
   * Set when the item was deleted permanently on another device since it was opened (UC-52, FR-SY-27): the change was
   * kept as a new item, at the path it had or at a numbered name free there; the editor follows it.
   */
  kept?: KeptAfterDeletion;
}

/** A drawing of the vault (FR-CL-02: drawings are listed): its path, and its item (null for a file another app wrote). */
export interface VaultDrawing {
  path: string;
  itemId: string | null;
}

/** A note opened for writing (UC-19): its path, its item (null for a file another app wrote) and its file. */
/** A note of the vault folder, as the notes are listed: its path, its item (null before the index has it) and title. */
export interface VaultNote {
  path: string;
  itemId: string | null;
  title: string;
}

export interface OpenedNote {
  path: string;
  itemId: string | null;
  document: NoteDocument;
}

export interface SaveNoteInput {
  path: string;
  /** The file as it was when the change was made: the merge base when the file changed since (AF-01). */
  base: NoteDocument;
  /** The file to write: the base with the User's text (`base.withText`), or bytes the User gave whole (the CLI). */
  next: NoteDocument;
  /** Who wrote a change found on disk, for its conflict copy's name: the device that signed it, or another app. */
  by?: string;
  /**
   * The note's item, as it was opened: when another device put it in the Trash meanwhile, this change brings that same
   * note back out of it (UC-50: a change wins over a deletion) rather than making a new one.
   */
  itemId?: string | null;
}

/**
 * What saving did: nothing changed (`unchanged`); the file is the User's (`saved`); the file had changed and nothing
 * was typed, so the change is taken as it is (`reloaded`); the change was merged with what was typed (`merged`); or
 * both changed the same lines, so the note keeps what was typed and the other version is a conflict copy beside it
 * (`conflict-copy`, FR-SY-05). `document` is the file as it is now.
 */
export interface NoteSaveResult {
  outcome: 'unchanged' | 'saved' | 'reloaded' | 'merged' | 'conflict-copy';
  document: NoteDocument;
  /** The conflict copy's path, when one was made. */
  conflictCopy?: string;
  /**
   * Set when the item was deleted permanently on another device since it was opened (UC-52, FR-SY-27): the change was
   * kept as a new item, at the path it had or at a numbered name free there; the editor follows it.
   */
  kept?: KeptAfterDeletion;
}

/** Why a note's file could not be written (UC-19 AF-02). */
export type NoteWriteProblem = 'permission' | 'disk-full' | 'quota' | 'folder-missing' | 'unknown';

const WRITE_PROBLEM_TEXT: Readonly<Record<NoteWriteProblem, string>> = {
  permission: 'The note cannot be written: this device does not allow writing to the vault folder.',
  'disk-full': 'The note cannot be written: the disk is full.',
  quota: "The note cannot be written: the browser's storage for Mosaic is full.",
  'folder-missing': 'The note cannot be written: the vault folder is gone.',
  unknown: 'The note cannot be written to the vault folder.',
};

const ATTACHMENT_WRITE_PROBLEM_TEXT: Readonly<Record<NoteWriteProblem, string>> = {
  permission: 'The file cannot be added: this device does not allow writing to the vault folder.',
  'disk-full': 'The file cannot be added: the disk is full.',
  quota: "The file cannot be added: the browser's storage for Mosaic is full.",
  'folder-missing': 'The file cannot be added: the vault folder is gone.',
  unknown: 'The file cannot be added to the vault folder.',
};

/** UC-23: the attachment's copy could not be written, and why. The message never names the file. */
export class AttachmentWriteFailedError extends MosaicError {
  constructor(
    readonly problem: NoteWriteProblem,
    options?: ErrorOptions,
  ) {
    super('attachment-write-failed', ATTACHMENT_WRITE_PROBLEM_TEXT[problem], options);
  }
}

const DRAWING_WRITE_PROBLEM_TEXT: Readonly<Record<NoteWriteProblem, string>> = {
  permission: 'The drawing cannot be saved: this device does not allow writing to the vault folder.',
  'disk-full': 'The drawing cannot be saved: the disk is full.',
  quota: "The drawing cannot be saved: the browser's storage for Mosaic is full.",
  'folder-missing': 'The drawing cannot be saved: the vault folder is gone.',
  unknown: 'The drawing cannot be saved to the vault folder.',
};

/** UC-26: the drawing's file could not be written, and why. The message never names the drawing. */
export class DrawingWriteFailedError extends MosaicError {
  constructor(
    readonly problem: NoteWriteProblem,
    options?: ErrorOptions,
  ) {
    super('drawing-write-failed', DRAWING_WRITE_PROBLEM_TEXT[problem], options);
  }
}

/** UC-19 AF-02: the note's file could not be written, and why. The message never names the note. */
export class NoteWriteFailedError extends MosaicError {
  constructor(
    readonly problem: NoteWriteProblem,
    options?: ErrorOptions,
  ) {
    super('note-write-failed', WRITE_PROBLEM_TEXT[problem], options);
  }
}

const PERMISSION_CODES = new Set(['EACCES', 'EPERM', 'EROFS']);
const FULL_CODES = new Set(['ENOSPC', 'EDQUOT']);
const MISSING_CODES = new Set(['ENOENT', 'ENOTDIR']);

/**
 * Why a write failed, from what each platform throws: Node.js's error codes (the CLI), the Origin Private File System's
 * DOMException names (the web), the operating system's error text through Tauri's plugins (`os error 13`), and SQLite's
 * full disk. The error's causes are read too.
 */
export function noteWriteProblemOf(error: unknown): NoteWriteProblem {
  for (let cause = error, depth = 0; cause !== undefined && cause !== null && depth < 5; depth++) {
    const problem = problemOfOne(cause);
    if (problem !== 'unknown') {
      return problem;
    }
    cause = (cause as { cause?: unknown }).cause;
  }
  return 'unknown';
}

function problemOfOne(error: unknown): NoteWriteProblem {
  const { code, name, message } = error as { code?: unknown; name?: unknown; message?: unknown };
  if (typeof code === 'string') {
    if (PERMISSION_CODES.has(code)) {
      return 'permission';
    }
    if (FULL_CODES.has(code)) {
      return 'disk-full';
    }
    if (MISSING_CODES.has(code)) {
      return 'folder-missing';
    }
  }
  switch (name) {
    case 'QuotaExceededError':
      return 'quota';
    case 'NotAllowedError':
    case 'SecurityError':
    case 'NoModificationAllowedError':
      return 'permission';
    case 'NotFoundError':
      return 'folder-missing';
  }
  const text = typeof message === 'string' ? message : typeof error === 'string' ? error : '';
  if (/os error (?:1|13|30)\b|permission denied|read-only file system/iu.test(text)) {
    return 'permission';
  }
  if (/os error (?:28|122)\b|no space left|disk is full|disk full/iu.test(text)) {
    return 'disk-full';
  }
  if (/os error (?:2|3|20)\b|no such file or directory|cannot find the path/iu.test(text)) {
    return 'folder-missing';
  }
  if (/quota/iu.test(text)) {
    return 'quota';
  }
  return 'unknown';
}

/** How many times a save refused because a change arrived meanwhile reads the file again before it gives up. */
const SAVE_ATTEMPTS = 4;

export interface NotesOptions {
  /** The vault folder (UC-18: the platform's, until UC-54 lets the User choose). */
  vault: () => Promise<VaultStore>;
  /**
   * The vault index, which says which item a file is, the folders that are items (UC-20), and the records of the notes'
   * pins with where their notes stand (UC-24).
   */
  items: () => Promise<
    Pick<RecordStoreSyncItems, 'itemAt' | 'folders' | 'files' | 'fileChanges' | 'ofKind' | 'summary' | 'trashed'>
  >;
  /**
   * Saving a note's change or an item's new name, which queues its upload (UC-15), and the item limit the remote said
   * when it last refused an item as too large, which an attachment is checked against too (UC-23 AF-01).
   */
  sync: Pick<SyncEngine, 'save' | 'rename' | 'item' | 'setTrashed' | 'saveConflictCopy' | 'deletePermanently'> &
    Partial<Pick<SyncEngine, 'knownItemLimit' | 'contentKeyOfDeleted'>>;
  /**
   * The account's item limit, as its details last said it (UC-07, FR-AC-14: AccountView.itemLimit), which a file added
   * to a note is checked against before it is copied (UC-23 AF-01); null while not known (offline before any was read,
   * a server that does not say it), when only the remote's refusals tell it.
   */
  itemLimit?: () => Promise<number | null>;
  /** The device's settings, where the templates folder is kept. */
  settings: () => Promise<RecordStore>;
  /** When a deletion to the Trash happens (UC-50). */
  clock?: Clock;
  /** The note index (UC-21): backlinks, and the notes a rename reads; without it, a rename reads every note. */
  index?: () => Promise<NoteIndex>;
}

const decoder = new TextDecoder();

function byName(a: { name: string }, b: { name: string }): number {
  const left = a.name.toLowerCase();
  const right = b.name.toLowerCase();
  return left < right ? -1 : left > right ? 1 : a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function sortTree(folder: VaultTreeFolder): VaultTreeFolder {
  return { ...folder, folders: folder.folders.map(sortTree).sort(byName), files: [...folder.files].sort(byName) };
}

/** The folder of `parent` named `segment`, made when it is not there yet; one that differs only in case when `loose`. */
function childFolder(parent: VaultTreeFolder, segment: string, loose: boolean): VaultTreeFolder {
  let child =
    parent.folders.find((each) => each.name === segment) ??
    (loose ? parent.folders.find((each) => sameEntryName(each.name, segment)) : undefined);
  if (child === undefined) {
    child = { name: segment, path: parent.path === '' ? segment : `${parent.path}/${segment}`, folders: [], files: [] };
    parent.folders.push(child);
  }
  return child;
}

/**
 * The tree of the vault's files from their paths, and of the folders that are items (UC-20), which show while empty: a
 * folder item merges with a folder of files spelled in another case, since every platform sees them as one.
 */
export function vaultTree(paths: readonly string[], folders: readonly string[] = []): VaultTreeFolder {
  const root: VaultTreeFolder = { name: '', path: '', folders: [], files: [] };
  const shown = paths.filter(isShownPath);
  const copies = conflictCopiesIn(shown);
  for (const path of shown) {
    const segments = path.split('/');
    const name = segments.pop() ?? '';
    const folder = segments.reduce((parent, segment) => childFolder(parent, segment, false), root);
    const conflictCopies = copies.get(path);
    folder.files.push({
      name: isNotePath(name) ? noteTitle(name) : name,
      path,
      note: isNotePath(name),
      ...(isDrawingPath(name) ? { drawing: true as const } : {}),
      ...(conflictCopies === undefined ? {} : { conflictCopies }),
    });
  }
  for (const path of folders.filter(isShownPath)) {
    path.split('/').reduce((parent, segment) => childFolder(parent, segment, true), root);
  }
  return sortTree(root);
}

/** Extensions of files a link may lead to that are not notes: a missing one is not offered as a note to create. */
const ATTACHMENT_EXTENSIONS = new Set(
  'png jpg jpeg gif bmp svg webp avif ico tif tiff heic pdf mp3 wav m4a ogg oga flac 3gp webm mp4 m4v mov ogv mkv avi canvas excalidraw'.split(
    ' ',
  ),
);

/** Where a note a link names would be created (UC-21 AF-01): its folder (`''`: the vault's top) and its name. */
export interface NoteForLink {
  folder: string;
  name: string;
}

/**
 * The note following a link to a missing file creates (UC-21 AF-01, UC-18), where Obsidian creates it by default: at the
 * link's path, from the linking note's folder for a relative one, and at the vault's top for a bare name. Null when the
 * link is not to a note (a missing attachment, the note itself) or leaves the vault.
 */
export function noteForLink(path: string, source: string): NoteForLink | null {
  const trimmed = path.trim();
  const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  if (name === '' || (dot > 0 && ATTACHMENT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase()))) {
    return null;
  }
  const folder = source.includes('/') ? source.slice(0, source.lastIndexOf('/')) : '';
  const segments =
    trimmed.startsWith('./') || trimmed.startsWith('../') ? (folder === '' ? [] : folder.split('/')) : [];
  for (const segment of trimmed.replace(/^\/+/u, '').split('/').slice(0, -1)) {
    if (segment === '..') {
      if (segments.length === 0) {
        return null;
      }
      segments.pop();
    } else if (segment !== '.' && segment !== '') {
      segments.push(segment);
    }
  }
  return { folder: segments.join('/'), name: isNotePath(name) ? name.slice(0, -3) : name };
}

/**
 * The vault's notes (UC-18): the file tree, creating a note in a folder, blank or from a template, and, until the editor
 * of UC-19, reading and writing a note's text. A note is a Markdown file of the vault folder that syncs as an item of
 * kind `note`, named by its path, encrypted with the personal content key.
 */
export class Notes {
  private readonly organizer: VaultOrganizer;
  private readonly pins: NotePins;

  constructor(private readonly options: NotesOptions) {
    this.organizer = new VaultOrganizer(options);
    this.pins = new NotePins(options);
  }

  /**
   * The vault folder's files as a tree (FR-NO-09), hidden files left out, with the empty folders the User made. An
   * organizing operation a stop left part way is finished first; when it cannot be yet, the tree shows what is there.
   */
  async tree(): Promise<VaultTreeFolder> {
    await this.organizer.recover().catch(() => undefined);
    const vault = await this.options.vault();
    const folders = (await (await this.options.items()).folders()).map((folder) => folder.path);
    return vaultTree(
      (await vault.list()).map((entry) => entry.path),
      folders,
    );
  }

  /**
   * The vault's files that have conflict copies beside them (UC-16 step 2), by path without case, each with its kind and
   * its copies: read from the copies' names, so the copies another device or an Obsidian user made count too.
   */
  async conflicts(): Promise<ConflictedFile[]> {
    const paths = (await (await this.options.vault()).list()).map((entry) => entry.path).filter(isShownPath);
    return [...conflictCopiesIn(paths)]
      .map(([path, copies]) => ({
        path,
        kind: isNotePath(path)
          ? ('note' as const)
          : isDrawingPath(path)
            ? ('drawing' as const)
            : ('attachment' as const),
        copies,
      }))
      .sort((a, b) => byName({ name: a.path }, { name: b.path }));
  }

  /** The conflict copies beside the file at `path`, in any case (UC-16 step 2); none when it has none. */
  async conflictCopies(path: string): Promise<ConflictCopy[]> {
    return (await this.conflicts()).find((file) => sameEntryName(file.path, path))?.copies ?? [];
  }

  /** The file or folder at `path`, in any case, and what it is; EntryNotFoundError when nothing is there. */
  entry(path: string): Promise<Entry> {
    return this.organizer.locate(path);
  }

  /** Makes an empty folder (UC-20, FR-NO-09): `path` is its parent's path and its name. AF-01 as for a note. */
  createFolder(path: string): Promise<CreatedFolder> {
    return this.organizer.createFolder(path);
  }

  /**
   * Renames a note, another file or a folder (UC-20), rewriting every link and embed to what moved (FR-NO-10): a note's
   * name is taken without `.md`. AF-01 when the name cannot be used or is taken in its folder.
   */
  rename(path: string, name: string): Promise<OrganizeResult> {
    return this.organizer.rename(path, name);
  }

  /**
   * Moves a note, another file or a folder into `folder` (`''`: the vault's top), rewriting every link and embed to what
   * moved (FR-NO-10). AF-02 when a folder would go into itself; AF-01 when its name is taken there.
   */
  move(path: string, folder: string): Promise<OrganizeResult> {
    return this.organizer.move(path, folder);
  }

  /**
   * Follows files another app moved or renamed in the vault folder (UC-17): each item takes its new name, keeping its
   * identity, and links that would stop finding it are rewritten as UC-20 rewrites them.
   */
  followMoves(
    moves: readonly { from: string; to: string; itemId: string }[],
  ): Promise<{ updated: string[]; links: number }> {
    return this.organizer.followMoves(moves);
  }

  /**
   * Deletes the note, drawing, attachment or folder at `path`, in any case, to the Trash (UC-50, FR-TR-01): its files
   * leave the vault folder for the device's Trash area, a folder's contents with it (AF-01), and every item waits to
   * upload marked trashed with the one deletion time (step 3); the pins of the notes that went are released (UC-24
   * AF-02). EntryNotFoundError when nothing is there.
   */
  async trash(path: string): Promise<DeletedToTrash> {
    const result = await this.organizer.trash(path);
    const unpinned = await this.pins.reconcile();
    return { ...result, unpinned };
  }

  /**
   * The pinned notes (UC-24, FR-NO-18), by title without case, then by path: what the Today dashboard lists among its
   * notes (UC-38 step 4). A deleted note is never among them (AF-02).
   */
  pinnedNotes(): Promise<PinnedNote[]> {
    return this.pins.pinned();
  }

  /**
   * The notes changed most recently on any device, newest first, at most `limit` (UC-38 step 4, FR-TD-07): the same list
   * on every device once synced, the pinned notes left out, as the dashboard lists them in their own section.
   */
  async recentNotes(limit = RECENT_NOTES): Promise<RecentNote[]> {
    const pinned = new Set((await this.pins.pinned()).map((note) => note.itemId));
    const files = await (await this.options.items()).fileChanges();
    return recentNotes(files, pinned, await this.options.vault(), limit);
  }

  /** Whether the note at `path` is pinned (UC-24). */
  isPinned(path: string): Promise<boolean> {
    return this.pins.isPinned(path);
  }

  /**
   * Pins the note at `path` (UC-24 steps 1 and 2): a record naming its item, which waits to upload; or unpins it when it
   * is pinned (AF-01). NotANoteError for another file, EntryNotFoundError when nothing is there.
   */
  togglePin(path: string): Promise<PinChange> {
    return this.pins.toggle(path);
  }

  /** Pins or unpins the note at `path`, as asked; nothing changes when it already is. Errors as `togglePin`. */
  setPinned(path: string, pinned: boolean): Promise<PinChange> {
    return this.pins.set(path, pinned);
  }

  /**
   * Releases the pins of deleted notes (AF-02): in the Trash, here or by another device's change, or removed from the
   * vault folder by another app. Answers how many pinned notes were released; their release waits to upload.
   */
  reconcilePins(): Promise<number> {
    return this.pins.reconcile();
  }

  /**
   * The Trash (UC-51 step 1, FR-TR-02): each note, drawing, attachment and folder in it, a folder with what was deleted
   * with it as one entry, with when it was deleted, the latest first. What a deletion took is listed once it is done.
   */
  async trashEntries(): Promise<TrashEntry[]> {
    await this.organizer.recover().catch(() => undefined);
    return trashEntries(await (await this.options.items()).trashed());
  }

  /**
   * Restores what `given` names in the Trash, its identifier or where it was, in any case (UC-51 steps 2 and 3,
   * FR-TR-03): back where it was, its folder made again when gone, a folder with everything deleted with it, a file whose
   * name is taken since with a numbered one (AF-01); each item waits to upload out of the Trash. A note comes back
   * unpinned (UC-24 AF-02). TrashEntryNotFoundError, TrashEntryAmbiguousError and TrashEntryInFolderError say why
   * nothing was.
   */
  async restore(given: string): Promise<RestoredFromTrash> {
    return this.organizer.restore(findTrashEntry(await this.trashEntries(), given));
  }

  /**
   * Deletes what `given` names in the Trash permanently, its identifier or where it was, in any case (UC-52 step 2,
   * FR-TR-04): every item of the entry, a folder's whole group with it, and the released pins of its notes (UC-24
   * AF-02), leave the Trash at once and wait to be deleted from the remote at the next sync (AF-01), after which their
   * files leave the Trash area. TrashEntryNotFoundError, TrashEntryAmbiguousError and TrashEntryInFolderError say why
   * nothing was.
   */
  async deletePermanently(given: string): Promise<DeletedPermanently> {
    return this.deleteEntry(findTrashEntry(await this.trashEntries(), given, 'delete'));
  }

  /** Empties the Trash (UC-52): deletes every entry in it permanently, as `deletePermanently` does each. */
  async emptyTrash(): Promise<DeletedPermanently[]> {
    const deleted: DeletedPermanently[] = [];
    for (const entry of await this.trashEntries()) {
      deleted.push(await this.deleteEntry(entry));
    }
    return deleted;
  }

  private async deleteEntry(entry: TrashEntry): Promise<DeletedPermanently> {
    const notes = new Set(entry.items.filter((item) => item.kind === 'note').map((item) => item.itemId));
    const pins =
      notes.size === 0
        ? []
        : (await (await this.options.items()).ofKind(PIN_KIND))
            .filter((pin) => pin.trashedAt !== null && notes.has(readPinRecord(pin.body)?.note ?? ''))
            .map((pin) => pin.itemId);
    let waiting = 0;
    for (const itemId of [...entry.items.map((item) => item.itemId), ...pins]) {
      const deleted = await this.options.sync.deletePermanently(itemId);
      waiting += deleted !== null && !deleted.removed && !pins.includes(itemId) ? 1 : 0;
    }
    return { entry, waiting };
  }

  /** Finishes an organizing operation a stop left part way (a crash, a closed tab), when there is one. */
  recover(): Promise<void> {
    return this.organizer.recover();
  }

  /**
   * Creates a note (UC-18 steps 2 and 3, FR-NO-01, FR-NO-02): checks its name and its folder (AF-01), copies the
   * template's content when one is named (AF-02 when no templates folder is set), writes the file and queues its upload.
   * Answers the note's item and path.
   */
  async create({ name, folder, template }: CreateNoteInput): Promise<CreatedNote> {
    const vault = await this.options.vault();
    const paths = (await vault.list()).map((entry) => entry.path);
    const folders = (await (await this.options.items()).folders()).map((each) => each.path);
    const target = spellFolder(checkFolderPath(folder), paths, folders);
    const fileName = checkNoteName(name, namesIn(target, [...paths, ...folders]));
    const body = template === undefined ? new Uint8Array() : await this.templateContent(vault, template);
    const path = target === '' ? fileName : `${target}/${fileName}`;
    const item = await this.options.sync.save({ kind: 'note', name: path, body });
    return { itemId: item.itemId, path };
  }

  /**
   * Adds a file to a note (UC-23 steps 2 and 3, FR-NO-16): copies it into the attachments folder under a name every
   * platform can keep and none in the folder uses (FR-NO-17), as an item of kind `attachment` that waits to upload
   * (step 4), and answers its embed for the note. A file larger than the item limit, once encrypted, is refused before
   * anything is copied (AF-01): the account's, or the one the remote said when it refused an item, the smaller when both
   * are known. With neither known, the file is copied and the remote judges it (UC-15 AF-05). A write that fails throws
   * AttachmentWriteFailedError saying why.
   */
  async addAttachment({ name, content, note }: AddAttachmentInput): Promise<AddedAttachment> {
    const vault = await this.options.vault();
    const paths = (await vault.list()).map((entry) => entry.path);
    const folders = (await (await this.options.items()).folders()).map((each) => each.path);
    const target = spellFolder(checkFolderPath(await this.attachmentsFolder()), paths, folders);
    const fileName = attachmentName(name, namesIn(target, [...paths, ...folders]));
    const path = target === '' ? fileName : `${target}/${fileName}`;
    const limit = await this.itemLimit();
    // A drawing added to a note is a drawing all the same (UC-26), which keeps both versions alike (FR-SY-07).
    const kind = isDrawingPath(path) ? DRAWING_KIND : ATTACHMENT_KIND;
    if (limit !== null && encryptedItemSize({ kind, name: path, body: content }) > limit) {
      throw new AttachmentTooLargeError(limit);
    }
    let itemId: string;
    try {
      ({ itemId } = await this.options.sync.save({ kind, name: path, body: content }));
    } catch (error) {
      if (isMosaicError(error) && !(error instanceof VaultFileNotFoundError)) {
        throw error;
      }
      throw new AttachmentWriteFailedError(noteWriteProblemOf(error), { cause: error });
    }
    const targets = new LinkTargets([...paths, path].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    return { itemId, path, embed: embedText(path, note, targets) };
  }

  /** The smallest item limit known (UC-23 AF-01): the account's, the remote's last refusal's, or null for neither. */
  private async itemLimit(): Promise<number | null> {
    const account = (await this.options.itemLimit?.().catch(() => null)) ?? null;
    const remote = this.options.sync.knownItemLimit?.() ?? null;
    if (account === null || remote === null) {
      return account ?? remote;
    }
    return Math.min(account, remote);
  }

  /**
   * Creates a drawing (UC-26 step 1, FR-DG-04): checks its name and its folder as a note's (AF-01), writes an empty
   * Excalidraw scene as `<name>.excalidraw`, an item of kind `drawing` waiting to upload. Answers its item and path.
   */
  async createDrawing({ name, folder }: CreateDrawingInput): Promise<CreatedNote> {
    const vault = await this.options.vault();
    const paths = (await vault.list()).map((entry) => entry.path);
    const folders = (await (await this.options.items()).folders()).map((each) => each.path);
    const target = spellFolder(checkFolderPath(folder), paths, folders);
    const fileName = checkDrawingName(name, namesIn(target, [...paths, ...folders]));
    const path = target === '' ? fileName : `${target}/${fileName}`;
    const item = await this.options.sync.save({ kind: DRAWING_KIND, name: path, body: emptyDrawing() });
    return { itemId: item.itemId, path };
  }

  /**
   * Opens a drawing for the canvas (UC-26 step 1, FR-DG-05): its file, read as an Excalidraw scene. A file that is not
   * one is DrawingInvalidError (AF-02); nothing is written to it, now or later, since it never opens.
   */
  async openDrawing(path: string): Promise<OpenedDrawing> {
    const bytes = await (await this.options.vault()).read(path);
    const scene = parseDrawing(bytes);
    const itemId = await (await this.options.items()).itemAt(path);
    return { path, itemId, bytes, scene };
  }

  /**
   * Saves a drawing from the canvas (UC-26 step 2), only when it changed, and queues its upload. The file on disk is read
   * first: when it is no longer `base`, another device or app changed it while it was open, and that change is taken
   * when nothing was drawn; otherwise the file keeps what was drawn and the other version is kept beside it as a
   * conflict copy named after `by` and the date (FR-SY-07), since a drawing has no lines to merge. Only a valid drawing
   * is ever written (DrawingInvalidError otherwise). A write that fails throws DrawingWriteFailedError saying why.
   */
  async saveDrawing({
    path,
    base,
    next,
    by = 'another app',
    itemId = null,
  }: SaveDrawingInput): Promise<DrawingSaveResult> {
    parseDrawing(next);
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          const kept = itemId === null ? null : await this.keptAfterDeletion(DRAWING_KIND, itemId, path, base, next);
          if (kept !== null) {
            return { outcome: 'saved', bytes: next, kept };
          }
          if (itemId !== null && (await this.drawnOutOfTrash(itemId, path, base, next))) {
            return { outcome: 'saved', bytes: next };
          }
          return await this.saveDrawingOnce(path, base, next, by);
        } catch (error) {
          if (!(error instanceof ItemChangedError) || attempt >= SAVE_ATTEMPTS) {
            throw error;
          }
        }
      }
    } catch (error) {
      if (isMosaicError(error) && !(error instanceof VaultFileNotFoundError)) {
        throw error;
      }
      throw new DrawingWriteFailedError(noteWriteProblemOf(error), { cause: error });
    }
  }

  /**
   * A change to a note or drawing deleted permanently on another device since it was opened here (UC-52, FR-SY-27): it
   * is kept as a new item of `kind`, in the content key the deleted item used, at `path`, or at the first numbered name
   * free there when a file or folder holds that path now, waiting to upload like any new file. Null when the item is
   * still held here, or nothing was changed.
   */
  private async keptAfterDeletion(
    kind: string,
    itemId: string,
    path: string,
    base: Uint8Array,
    next: Uint8Array,
  ): Promise<KeptAfterDeletion | null> {
    if (sameBytes(next, base) || (await this.options.sync.item(itemId)) !== null) {
      return null;
    }
    const vault = await this.options.vault();
    const paths = (await vault.list()).map((entry) => entry.path);
    const folders = (await (await this.options.items()).folders()).map((each) => each.path);
    const slash = path.lastIndexOf('/');
    const folder = slash === -1 ? '' : path.slice(0, slash);
    const name = freeEntryName(path.slice(slash + 1), namesIn(folder, [...paths, ...folders]));
    const contentKeyId = this.options.sync.contentKeyOfDeleted?.(itemId) ?? null;
    const item = await this.options.sync.save({
      kind,
      name: folder === '' ? name : `${folder}/${name}`,
      body: next,
      ...(contentKeyId === null ? {} : { contentKeyId }),
    });
    return { itemId: item.itemId, path: item.name };
  }

  /**
   * What was drawn on a drawing another device put in the Trash since it was opened here (UC-50): the same drawing comes
   * back out of the Trash at `path` with it, the canvas's as a drawing's change always is. False when the drawing is
   * not in the Trash, or nothing was drawn.
   */
  private async drawnOutOfTrash(itemId: string, path: string, base: Uint8Array, next: Uint8Array): Promise<boolean> {
    const item = await this.options.sync.item(itemId);
    if (item?.trashedAt == null || item.kind !== DRAWING_KIND || sameBytes(next, base)) {
      return false;
    }
    await this.options.sync.save({
      itemId,
      kind: DRAWING_KIND,
      name: path,
      body: next,
      trashedAt: null,
      expectedBody: item.body,
    });
    return true;
  }

  private async saveDrawingOnce(
    path: string,
    base: Uint8Array,
    next: Uint8Array,
    by: string,
  ): Promise<DrawingSaveResult> {
    const vault = await this.options.vault();
    const disk = await this.onDisk(vault, path);
    if (disk === null || sameBytes(disk, base)) {
      if (sameBytes(next, base)) {
        return { outcome: 'unchanged', bytes: base };
      }
      await this.write(vault, path, next, disk === null ? undefined : base, DRAWING_KIND);
      return { outcome: 'saved', bytes: next };
    }
    if (sameBytes(next, base)) {
      return { outcome: 'reloaded', bytes: disk };
    }
    await this.write(vault, path, next, disk, DRAWING_KIND);
    const conflictCopy = await this.writeConflictCopy(vault, path, disk, by, DRAWING_KIND);
    return { outcome: 'conflict-copy', bytes: next, conflictCopy };
  }

  /** The vault's drawings (FR-CL-02), hidden files left out, by path, each with its item. */
  /** The vault folder's notes, by path, each with its item and its title, its name without `.md` (FR-CL-02). */
  async notes(): Promise<VaultNote[]> {
    const vault = await this.options.vault();
    const index = new Map((await (await this.options.items()).files()).map((file) => [file.path, file.itemId]));
    return (await vault.list())
      .map((entry) => entry.path)
      .filter((path) => isNotePath(path) && isShownPath(path))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((path) => ({ path, itemId: index.get(path) ?? null, title: noteTitle(path) }));
  }

  async drawings(): Promise<VaultDrawing[]> {
    const vault = await this.options.vault();
    const index = new Map((await (await this.options.items()).files()).map((file) => [file.path, file.itemId]));
    return (await vault.list())
      .map((entry) => entry.path)
      .filter((path) => isDrawingPath(path) && isShownPath(path))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((path) => ({ path, itemId: index.get(path) ?? null }));
  }

  /** The bytes of the file at `path`, an attachment above all, as they are (UC-23 step 3). */
  async readFile(path: string): Promise<Uint8Array> {
    return (await this.options.vault()).read(path);
  }

  /** The attachments folder: the one this device chose, else `attachments` at the vault's top; `''` is the top. */
  async attachmentsFolder(): Promise<string> {
    return (await this.setting(ATTACHMENTS_FOLDER_KEY)) ?? DEFAULT_ATTACHMENTS_FOLDER;
  }

  /** Chooses this device's attachments folder (`''` or `/` for the vault's top), or the default again with null. */
  async setAttachmentsFolder(folder: string | null): Promise<void> {
    if (folder === null) {
      const store = await this.options.settings();
      await store.db.delete(appSetting).where(eq(appSetting.key, ATTACHMENTS_FOLDER_KEY));
      return;
    }
    await this.setSetting(ATTACHMENTS_FOLDER_KEY, checkFolderPath(folder));
  }

  /** The note index, or an error saying there is none here. */
  private async noteIndex(): Promise<NoteIndex> {
    if (this.options.index === undefined) {
      throw new MosaicError('note-index-unavailable', 'Notes are not indexed here.');
    }
    return this.options.index();
  }

  /** The links and embeds of the note at `path` (UC-21), each with the file it leads to, or none (AF-01). */
  async links(path: string): Promise<OutgoingLink[]> {
    return (await this.noteIndex()).linksOf(path);
  }

  /** The notes linking to the file at `path`, with each link's context (UC-21 step 3, FR-NO-12). */
  async backlinks(path: string): Promise<Backlink[]> {
    return (await this.noteIndex()).backlinks(path);
  }

  /** Calls `listener` with the paths whose links, tags and text were indexed, each time some were; answers how to stop. */
  async onIndexChanged(listener: (paths: readonly string[]) => void): Promise<() => void> {
    return (await this.noteIndex()).onChange(listener);
  }

  /**
   * Searches the vault's notes (UC-22, FR-NO-14): those matching what the User typed, best first, with their context
   * highlighted; with a tag, only the notes with it (FR-NO-13), and with a tag alone, every note that has it.
   */
  async search(query: string, options?: NoteSearchOptions): Promise<NoteSearchResults> {
    return (await this.noteIndex()).search(query, options);
  }

  /** The tags of the vault's notes, each with how many notes have it (FR-NO-13): what a tag is picked from. */
  async tags(): Promise<TagCount[]> {
    return (await this.noteIndex()).tags();
  }

  /** Brings the note index up to date with the vault folder, changes other apps made included (UC-17). */
  async refreshIndex(): Promise<void> {
    await (await this.noteIndex()).refresh();
  }

  /** Builds the note index again from the files (FR-NO-19); UC-17 offers it to the User. */
  async rebuildIndex(): Promise<void> {
    await (await this.noteIndex()).rebuild();
  }

  /** The headings of the note at `path` (UC-21 step 1): what `[[Note#` suggests. */
  async headings(path: string): Promise<NoteHeading[]> {
    return noteHeadings(await this.read(path));
  }

  /** A note's text. */
  async read(path: string): Promise<string> {
    return decoder.decode(await (await this.options.vault()).read(path));
  }

  /** Opens a note for writing (UC-19 step 1): its file as a document, and its item. */
  async open(path: string): Promise<OpenedNote> {
    const document = NoteDocument.decode(await (await this.options.vault()).read(path));
    const itemId = await (await this.options.items()).itemAt(path);
    return { path, itemId, document };
  }

  /**
   * Saves a note (UC-19 step 3, FR-NO-08), only when it changed, and queues its upload. The file on disk is read first:
   * when it is no longer `base`, another device or app changed it while it was open (AF-01), and that change is taken
   * (nothing typed), merged three-way with what was typed, or, where both changed the same lines, kept as a conflict
   * copy named after `by` and the date while the note keeps what was typed (FR-SY-05). A file another app wrote becomes
   * an item where it is. A write that fails throws NoteWriteFailedError saying why (AF-02); the vault's other errors
   * (locked, no key) pass as they are.
   */
  async save({ path, base, next, by = 'another app', itemId = null }: SaveNoteInput): Promise<NoteSaveResult> {
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          const kept =
            itemId === null ? null : await this.keptAfterDeletion('note', itemId, path, base.bytes, next.bytes);
          if (kept !== null) {
            return { outcome: 'saved', document: next, kept };
          }
          const back = itemId === null ? null : await this.saveOutOfTrash(itemId, path, base, next, by);
          if (back !== null) {
            return back;
          }
          return await this.saveOnce(path, base, next, by);
        } catch (error) {
          if (!(error instanceof ItemChangedError) || attempt >= SAVE_ATTEMPTS) {
            throw error;
          }
        }
      }
    } catch (error) {
      if (isMosaicError(error) && !(error instanceof VaultFileNotFoundError)) {
        throw error;
      }
      throw new NoteWriteFailedError(noteWriteProblemOf(error), { cause: error });
    }
  }

  /**
   * A change to a note another device put in the Trash since it was opened here (UC-50): the same note comes back out of
   * the Trash at `path` with the change, merged with what it holds there when that differs from what was opened. Null
   * when the note is not in the Trash, or nothing was changed.
   */
  private async saveOutOfTrash(
    itemId: string,
    path: string,
    base: NoteDocument,
    next: NoteDocument,
    by: string,
  ): Promise<NoteSaveResult | null> {
    const item = await this.options.sync.item(itemId);
    if (item?.trashedAt == null || item.kind !== 'note' || sameBytes(next.bytes, base.bytes)) {
      return null;
    }
    const trashed = NoteDocument.decode(item.body);
    const unchanged = sameBytes(item.body, base.bytes);
    const merged = unchanged ? next.text : mergeText(base.text, next.text, trashed.text);
    // Where the same lines changed on both sides, the note comes back with what was typed, and the version deleted
    // beside it as a conflict copy (FR-SY-05).
    const document = unchanged || merged === null ? next : trashed.withText(merged);
    await this.options.sync.save({
      itemId,
      kind: 'note',
      name: path,
      body: document.bytes,
      trashedAt: null,
      expectedBody: item.body,
    });
    if (merged === null) {
      const conflictCopy = await this.writeConflictCopy(await this.options.vault(), path, item.body, by);
      return { outcome: 'conflict-copy', document, conflictCopy };
    }
    return { outcome: document === next ? 'saved' : 'merged', document };
  }

  private async saveOnce(path: string, base: NoteDocument, next: NoteDocument, by: string): Promise<NoteSaveResult> {
    const vault = await this.options.vault();
    const disk = await this.onDisk(vault, path);
    if (disk === null || sameBytes(disk, base.bytes)) {
      if (sameBytes(next.bytes, base.bytes)) {
        return { outcome: 'unchanged', document: base };
      }
      await this.write(vault, path, next.bytes, disk === null ? undefined : base.bytes);
      return { outcome: 'saved', document: next };
    }
    const current = NoteDocument.decode(disk);
    if (sameBytes(next.bytes, base.bytes)) {
      return { outcome: 'reloaded', document: current };
    }
    const merged = mergeText(base.text, next.text, current.text);
    if (merged !== null) {
      const document = current.withText(merged);
      if (document !== current) {
        await this.write(vault, path, document.bytes, current.bytes);
      }
      return { outcome: 'merged', document };
    }
    await this.write(vault, path, next.bytes, current.bytes);
    const conflictCopy = await this.writeConflictCopy(vault, path, current.bytes, by);
    return { outcome: 'conflict-copy', document: next, conflictCopy };
  }

  /** The file's bytes, or null when it is gone, which writing makes again. */
  private async onDisk(vault: VaultStore, path: string): Promise<Uint8Array | null> {
    try {
      return await vault.read(path);
    } catch (error) {
      if (error instanceof VaultFileNotFoundError) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Writes a note's file and queues its upload, refused with ItemChangedError when its item no longer holds `expected`.
   * A file another app wrote becomes an item where it is.
   */
  private async write(
    vault: VaultStore,
    path: string,
    body: Uint8Array,
    expected?: Uint8Array,
    kind = 'note',
  ): Promise<void> {
    const itemId = await (await this.options.items()).itemAt(path);
    if (itemId === null) {
      // Written first, so the index takes the file in place rather than moving it aside as someone else's.
      await vault.write(path, body);
    }
    await this.options.sync.save({
      ...(itemId === null ? {} : { itemId, ...(expected === undefined ? {} : { expectedBody: expected }) }),
      kind,
      name: path,
      body,
    });
  }

  /**
   * Keeps `body`, the version `by` wrote, as a conflict copy beside the note, drawing or attachment at `path` (UC-16,
   * FR-SY-05, FR-SY-07), through the sync engine's one way of making them, which names it among the item's and the vault
   * folder's files there; in the item's content key. Answers its path.
   */
  private async writeConflictCopy(
    vault: VaultStore,
    path: string,
    body: Uint8Array,
    by: string,
    kind = 'note',
  ): Promise<string> {
    const slash = path.lastIndexOf('/');
    const folder = slash === -1 ? '' : path.slice(0, slash);
    const taken = (await vault.list(folder === '' ? undefined : folder))
      .map((entry) => entry.path.slice(slash + 1))
      .filter((name) => !name.includes('/'));
    const itemId = await (await this.options.items()).itemAt(path);
    const contentKeyId = itemId === null ? undefined : (await this.options.sync.item(itemId))?.contentKeyId;
    const copy = await this.options.sync.saveConflictCopy({
      of: path,
      kind,
      body,
      by,
      ...(contentKeyId === undefined ? {} : { contentKeyId }),
      taken,
    });
    return copy.name;
  }

  /** This device's writing mode and toolbar (FR-NO-07); the defaults for what was never chosen. */
  async writingSettings(): Promise<WritingSettings> {
    const mode = await this.setting(WRITING_MODE_KEY);
    const toolbar = await this.setting(TOOLBAR_KEY);
    return {
      mode: mode === 'live-preview' || mode === 'edit' ? mode : DEFAULT_WRITING_SETTINGS.mode,
      toolbar: toolbar === 'on' ? true : toolbar === 'off' ? false : DEFAULT_WRITING_SETTINGS.toolbar,
    };
  }

  /** Changes this device's writing settings (UC-19 step 4): what is given, kept on the device only. */
  async setWritingSettings(settings: Partial<WritingSettings>): Promise<void> {
    if (settings.mode !== undefined) {
      await this.setSetting(WRITING_MODE_KEY, settings.mode);
    }
    if (settings.toolbar !== undefined) {
      await this.setSetting(TOOLBAR_KEY, settings.toolbar ? 'on' : 'off');
    }
  }

  private async setting(key: string): Promise<string | null> {
    const store = await this.options.settings();
    const rows = await store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, key))
      .limit(1);
    return rows[0]?.value ?? null;
  }

  private async setSetting(key: string, value: string): Promise<void> {
    const store = await this.options.settings();
    await store.db
      .insert(appSetting)
      .values({ key, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } });
  }

  /** The templates folder, or null when none is set. */
  templatesFolder(): Promise<string | null> {
    return this.setting(TEMPLATES_FOLDER_KEY);
  }

  /** Sets the templates folder (AF-02), or clears it with null. The vault's root cannot be it. */
  async setTemplatesFolder(folder: string | null): Promise<void> {
    const store = await this.options.settings();
    if (folder === null) {
      await store.db.delete(appSetting).where(eq(appSetting.key, TEMPLATES_FOLDER_KEY));
      return;
    }
    const path = checkFolderPath(folder);
    if (path === '') {
      throw new FolderNameInvalidError('empty');
    }
    await this.setSetting(TEMPLATES_FOLDER_KEY, path);
  }

  /** The templates folder and its notes, at any depth (FR-NO-03). */
  async templates(): Promise<NoteTemplates> {
    const folder = await this.templatesFolder();
    if (folder === null) {
      return { folder: null, templates: [] };
    }
    const entries = await (await this.options.vault()).list(folder);
    const templates = entries
      .map((entry) => entry.path)
      .filter((path) => isNotePath(path) && isShownPath(path))
      .map((path) => ({ name: path.slice(folder.length + 1, -'.md'.length), path }))
      .sort(byName);
    return { folder, templates };
  }

  private async templateContent(vault: VaultStore, name: string): Promise<Uint8Array> {
    const { folder, templates } = await this.templates();
    if (folder === null) {
      throw new TemplatesFolderNotSetError();
    }
    const template = templates.find((each) => sameEntryName(each.name, name));
    if (template === undefined) {
      throw new TemplateNotFoundError();
    }
    return vault.read(template.path);
  }
}
