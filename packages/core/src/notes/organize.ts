import { eq } from 'drizzle-orm';

import { loadSodium } from '../crypto/sodium';
import { toHex } from '../encoding';
import { MosaicError } from '../errors';
import { systemClock, type Clock } from '../platform/clock';
import type { ProjectKind } from '../projects/project-records';
import type { RecordStore } from '../storage/record-store';
import { appSetting } from '../storage/schema';
import { parentFolders } from '../storage/vault-path';
import type { VaultStore } from '../storage/vault-store';
import { ItemChangedError, type SyncEngine } from '../sync/sync-engine';
import { FOLDER_KIND, VAULT_FILE_KINDS, type RecordStoreSyncItems } from '../sync/sync-items';
import type { TrashedEvent, TrashEntry } from '../trash/trash';
import { randomUuid } from '../vault/content-keys';
import { ATTACHMENT_KIND } from './attachments';
import { conflictCopiesIn, renamedConflictCopy } from './conflict-copies';
import { DRAWING_KIND, isDrawingPath } from './drawings';
import {
  checkFolderPath,
  checkNoteName,
  entryNameProblem,
  EntryNameInvalidError,
  FolderNameInvalidError,
  freeEntryName,
  isNameTaken,
  isNotePath,
  sameEntryName,
} from './entry-names';
import type { NoteIndex } from './note-index';
import { applyLinkEdits, fileNameKeys, LinkTargets, linkEdits, type LinkEdit } from './links';
import { NoteDocument } from './note-document';

// Organizing the vault (UC-20): folders made, files and folders renamed and moved, every link and embed to what moved
// rewritten in the other notes (FR-NO-09, FR-NO-10, FR-NO-17). A rename is the item's new name, never a new item.
//
// An operation is planned whole first (every file that moves, every folder item renamed, every link edit) and the plan
// kept in the device's settings while it runs. Each step checks what is already done (a note's hash, an item's name, a
// file's place), so a run stopped part way, by a crash or a closed tab, is finished by replaying the plan the next time
// the notes are used, and nothing is done twice.

/** The device setting that holds an organizing operation while it runs, so a stopped one is finished. */
export const ORGANIZE_JOURNAL_KEY = 'notes.organize-journal';

/** The device setting that holds a deletion to the Trash while it runs (UC-50), so a stopped one is finished. */
export const TRASH_JOURNAL_KEY = 'notes.trash-journal';

/** The device setting that holds a restoring from the Trash while it runs (UC-51), so a stopped one is finished. */
export const RESTORE_JOURNAL_KEY = 'notes.restore-journal';

/** Nothing in the vault folder is at the path given. */
export class EntryNotFoundError extends MosaicError {
  constructor(message = 'Nothing in the vault folder is at that path.') {
    super('entry-not-found', message);
  }
}

/** UC-20 AF-02: a folder cannot go into itself or a folder inside it. */
export class FolderIntoItselfError extends MosaicError {
  constructor() {
    super('folder-into-itself', 'A folder cannot be moved into itself or into a folder inside it.');
  }
}

/** What a path of the vault is: a note, another file (an attachment, a drawing), or a folder. */
export type EntryKind = 'note' | 'file' | 'folder';

/** What renaming or moving did (UC-20 steps 3 and 4). */
export interface OrganizeResult {
  kind: EntryKind;
  /** Its path before and after; the same when nothing changed. */
  from: string;
  to: string;
  /** Every file that moved, by its path before and after; empty when nothing changed. */
  moved: { from: string; to: string }[];
  /** The notes whose links were rewritten, by their path now. */
  updated: string[];
  /** How many links and embeds were rewritten. */
  links: number;
}

export interface CreatedFolder {
  itemId: string;
  path: string;
}

/**
 * What deleting to the Trash did (UC-50): what was deleted, as the vault spells it, and when, the one time every item it
 * took has (so the Trash lists and restores a folder with its contents as one, UC-51); the files that left the vault
 * folder, and the folders that went with it (AF-01), by their paths, sorted.
 */
export interface TrashResult {
  kind: EntryKind;
  path: string;
  trashedAt: Date;
  files: string[];
  folders: string[];
}

/**
 * What restoring from the Trash did (UC-51 step 3): the entry restored, where it was and where it is now, every file and
 * folder that came back with it by its path now, sorted, and the files that came back with a numbered name because
 * theirs was taken (AF-01).
 */
export interface RestoredFromTrash {
  id: string;
  kind: string;
  from: string;
  path: string;
  /** When it had been deleted. */
  trashedAt: Date;
  files: string[];
  folders: string[];
  renamed: { from: string; to: string }[];
  /**
   * Set for a project restored (UC-31, UC-51): its kind, its key now, and its key when deleted; `from` and `path` are its
   * name when deleted and now, numbered when another project took them since.
   */
  project?: { kind: ProjectKind; key: string; fromKey: string };
  /**
   * Set for a task or an issue restored (UC-33 and UC-62 with UC-51): the project and the column it is in now, whether
   * that is the Inbox because its own project is gone (AF-02); for an issue, whether its issue project came back with it
   * from the Trash (AF-04) or it went into an issue project picked, its own gone for good (AF-05), a draft there until
   * the next sync numbers it. `from` and `path` are its title.
   */
  task?: {
    project: { id: string; name: string; key: string };
    column: string;
    inbox: boolean;
    issue: boolean;
    projectRestored: boolean;
    moved: boolean;
  };
  /** Set for an event restored (UC-41 with UC-51): its first day and time, and whether it repeats; `path` is its title. */
  event?: TrashedEvent;
  /**
   * Set for a milestone restored (UC-65 with UC-51): the issue project it is in now, whether that project came back with
   * it from the Trash (AF-04), or it went into an issue project picked, its own gone for good (AF-05). `from` is its title
   * when deleted, `path` its title now, numbered when another milestone of the project took it since.
   */
  milestone?: {
    project: { id: string; name: string; key: string };
    projectRestored: boolean;
    moved: boolean;
  };
}

/**
 * A restoring, planned whole (UC-51): each item of the entry by the name it takes, its folders first, the shallowest
 * first, so a stop part way is finished with the same names.
 */
interface RestoreJournal {
  version: 1;
  items: { itemId: string; kind: string; to: string }[];
}

interface PlannedRewrite {
  /** The note's path before the operation. */
  path: string;
  itemId: string | null;
  /** The hashes of its bytes before and after the edits. */
  before: string;
  after: string;
  edits: LinkEdit[];
}

interface Journal {
  version: 1;
  /** A folder item made for a folder the move empties, so it stays as in Obsidian. */
  keep: { itemId: string; path: string } | null;
  rewrites: PlannedRewrite[];
  moves: { from: string; to: string; itemId: string | null }[];
  folders: { itemId: string; to: string }[];
  /** Folders to remove once emptied. */
  prune: string[];
}

/**
 * A deletion to the Trash, planned whole (UC-50): each file and folder item it takes, by its item (one made for a file no
 * item holds, or for a folder only its files imply), all at the one time `at`.
 */
interface TrashJournal {
  version: 1;
  at: number;
  keep: { itemId: string; path: string } | null;
  files: { path: string; itemId: string; kind: string; isNew: boolean }[];
  folders: { path: string; itemId: string; isNew: boolean }[];
}

/** The targets of the links before and after the operation, for edits made again on a note changed meanwhile. */
interface LiveTargets {
  before: LinkTargets;
  after: LinkTargets;
  moved: ReadonlyMap<string, string>;
}

export interface OrganizerOptions {
  vault: () => Promise<VaultStore>;
  items: () => Promise<Pick<RecordStoreSyncItems, 'itemAt' | 'folders' | 'files'>>;
  sync: Pick<SyncEngine, 'save' | 'rename' | 'item' | 'setTrashed'>;
  settings: () => Promise<RecordStore>;
  /**
   * The link index (UC-21): when given, only the notes that move or hold a link named like a file that moves are read
   * for links to rewrite, after the index takes in what other apps changed; without it, every note is.
   */
  index?: () => Promise<Pick<NoteIndex, 'refresh' | 'sourcesNamed'>>;
  newId?: () => string;
  /** When a deletion puts things in the Trash. */
  clock?: Clock;
}

/** How many times a note changed while its links were rewritten is read again before the operation stops. */
const WRITE_ATTEMPTS = 4;

/** Whether a vault path is shown: not a hidden file or folder (`.obsidian/…`), which other apps keep for themselves. */
export function isShownPath(path: string): boolean {
  return !path.split('/').some((segment) => segment.startsWith('.'));
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The kind of item a file of the vault is, by its name: a note, a drawing, or an attachment. */
function fileKind(path: string): string {
  return isNotePath(path) ? 'note' : isDrawingPath(path) ? DRAWING_KIND : ATTACHMENT_KIND;
}

function sortedPaths(paths: readonly string[]): string[] {
  return [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function joinPath(folder: string, name: string): string {
  return folder === '' ? name : `${folder}/${name}`;
}

/** Whether `path` is `folder` or under it, compared without case. */
function within(path: string, folder: string): boolean {
  const segments = folder.split('/');
  const parts = path.split('/');
  return (
    parts.length >= segments.length && segments.every((segment, index) => sameEntryName(segment, parts[index] ?? ''))
  );
}

/** `path`, under `from`, moved under `to`. */
function moved(path: string, from: string, to: string): string {
  return [to, ...path.split('/').slice(from.split('/').length)].filter((part) => part !== '').join('/');
}

/** The names directly in `folder` (`''`: the root), of files and folders, among the vault's `paths`. */
export function namesIn(folder: string, paths: readonly string[]): string[] {
  const names = new Set<string>();
  for (const path of paths) {
    if (folder === '' || (within(path, folder) && path.split('/').length > folder.split('/').length)) {
      names.add(path.split('/')[folder === '' ? 0 : folder.split('/').length] ?? '');
    }
  }
  names.delete('');
  return [...names];
}

/**
 * A folder as the vault already spells it: each name typed in another case is the one that exists, since every platform
 * must see them as one (FR-NO-17); new names are kept as typed. A file where a folder would go makes it taken.
 */
export function spellFolder(folder: string, files: readonly string[], folders: readonly string[]): string {
  let resolved = '';
  for (const segment of folder === '' ? [] : folder.split('/')) {
    const existing = namesIn(resolved, [...files, ...folders]).find((name) => sameEntryName(name, segment));
    const path = joinPath(resolved, existing ?? segment);
    if (files.some((file) => sameEntryName(file, path))) {
      throw new FolderNameInvalidError('taken');
    }
    resolved = path;
  }
  return resolved;
}

async function hashOf(bytes: Uint8Array): Promise<string> {
  const sodium = await loadSodium();
  return toHex(sodium.crypto_generichash(32, Uint8Array.from(bytes), null));
}

/** A file or folder of the vault, as it is spelled there. */
export interface Entry {
  kind: EntryKind;
  path: string;
}

/**
 * Folders made, files and folders renamed and moved, links kept (UC-20). One operation runs at a time; a stopped one is
 * finished by `recover` before the next starts.
 */
/**
 * The moves of the conflict copies beside the file at `from` (UC-16), which follow it to `to`: each takes the name of a
 * copy of the file's new name, beside it, free there among what stays and the copies moved before it, so the file keeps
 * its mark wherever it goes.
 */
function copiesFollowing(
  from: string,
  to: string,
  all: readonly string[],
  index: ReadonlyMap<string, string>,
): { from: string; to: string; itemId: string | null }[] {
  const copies = conflictCopiesIn(all).get(from) ?? [];
  const moving = new Set([from, ...copies.map((copy) => copy.path)]);
  const taken = namesIn(
    folderOf(to),
    all.filter((path) => !moving.has(path)),
  );
  taken.push(nameOf(to));
  return copies.map((copy) => {
    const next = renamedConflictCopy(copy.path, to, taken) ?? copy.path;
    taken.push(nameOf(next));
    return { from: copy.path, to: next, itemId: index.get(copy.path) ?? null };
  });
}

export class VaultOrganizer {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly newId: () => string;
  private readonly clock: Clock;

  constructor(private readonly options: OrganizerOptions) {
    this.newId = options.newId ?? randomUuid;
    this.clock = options.clock ?? systemClock;
  }

  /**
   * Makes a folder (UC-20 step 1, FR-NO-09): `path` is its parent's path and its name; the parent is spelled as the vault
   * spells it and made with it. The name must be one the vault can hold and not used in the parent (AF-01). The folder
   * is an item, so it reaches the other devices while empty.
   */
  createFolder(path: string): Promise<CreatedFolder> {
    return this.serial(async () => {
      const wanted = checkFolderPath(
        path
          .replace(/^\/+|\/+$/gu, '')
          .split('/')
          .slice(0, -1)
          .join('/'),
      );
      const name =
        path
          .replace(/^\/+|\/+$/gu, '')
          .split('/')
          .pop() ?? '';
      const problem = entryNameProblem(name);
      if (problem !== null) {
        throw new EntryNameInvalidError(problem);
      }
      const { files, folders } = await this.entries();
      const parent = spellFolder(wanted, files, folders);
      if (isNameTaken(name, namesIn(parent, [...files, ...folders]))) {
        throw new EntryNameInvalidError('taken');
      }
      const target = joinPath(parent, name);
      const item = await this.options.sync.save({ kind: FOLDER_KIND, name: target, body: new Uint8Array() });
      return { itemId: item.itemId, path: target };
    });
  }

  /**
   * Renames the file or folder at `path` (UC-20): a note's name is taken without `.md`, which is added; another file's
   * name is taken whole, with its extension. AF-01 when the name cannot be used or is taken in its folder.
   */
  rename(path: string, name: string): Promise<OrganizeResult> {
    return this.serial(async () => {
      const entry = await this.locate(path);
      const { files, folders } = await this.entries();
      const siblings = namesIn(folderOf(entry.path), [...files, ...folders]).filter(
        (sibling) => !sameEntryName(sibling, nameOf(entry.path)),
      );
      let newName: string;
      if (entry.kind === 'note') {
        newName = checkNoteName(name, siblings);
      } else {
        const problem = entryNameProblem(name);
        if (problem !== null) {
          throw new EntryNameInvalidError(problem);
        }
        if (isNameTaken(name, siblings)) {
          throw new EntryNameInvalidError('taken');
        }
        newName = name;
      }
      return this.organize(entry, joinPath(folderOf(entry.path), newName));
    });
  }

  /**
   * Moves the file or folder at `path` into `folder` (`''`: the vault's top), spelled as the vault spells it and made
   * when new (UC-20). AF-02 when a folder would go into itself; AF-01 when its name is taken there.
   */
  move(path: string, folder: string): Promise<OrganizeResult> {
    return this.serial(async () => {
      const entry = await this.locate(path);
      const { files, folders } = await this.entries();
      const destination = spellFolder(checkFolderPath(folder), files, folders);
      if (entry.kind === 'folder' && destination !== '' && within(destination, entry.path)) {
        throw new FolderIntoItselfError();
      }
      if (sameEntryName(destination, folderOf(entry.path))) {
        return this.organize(entry, entry.path);
      }
      if (isNameTaken(nameOf(entry.path), namesIn(destination, [...files, ...folders]))) {
        throw new EntryNameInvalidError('taken');
      }
      return this.organize(entry, joinPath(destination, nameOf(entry.path)));
    });
  }

  /**
   * Deletes the file or folder at `path` to the Trash (UC-50 steps 1 and 2, FR-TR-01): each file leaves the vault folder
   * for the device's Trash area and each item waits to upload marked trashed, all at one time. A folder takes everything
   * in it (AF-01): its files, the folders made in it, and itself, as a folder item made for it when only its files
   * implied it, so the Trash holds it as one entry; hidden files, which other apps keep for themselves, stay. A file no
   * item holds becomes an item in the Trash. Links to what went stay as written and lead nowhere (UC-20 AF-03). The
   * folder a deletion empties stays, as a folder of its own, as in Obsidian. EntryNotFoundError when nothing is there.
   */
  trash(path: string): Promise<TrashResult> {
    return this.serial(async () => {
      const entry = await this.locate(path);
      const vault = await this.options.vault();
      const items = await this.options.items();
      const all = (await vault.list()).map((each) => each.path);
      const index = new Map((await items.files()).map((file) => [file.path, file.itemId]));
      const folderItems = await items.folders();
      const going = (entry.kind === 'folder' ? all.filter((each) => within(each, entry.path)) : [entry.path]).filter(
        isShownPath,
      );
      const files = going.map((each) => {
        const itemId = index.get(each);
        return { path: each, itemId: itemId ?? this.newId(), kind: fileKind(each), isNew: itemId === undefined };
      });
      const folders: TrashJournal['folders'] = [];
      if (entry.kind === 'folder') {
        folders.push(
          ...folderItems
            .filter((folder) => within(folder.path, entry.path))
            .map((folder) => ({ path: folder.path, itemId: folder.itemId, isNew: false })),
        );
        if (!folders.some((folder) => sameEntryName(folder.path, entry.path))) {
          folders.push({ path: entry.path, itemId: this.newId(), isNew: true });
        }
      }
      const leaving = new Set(going);
      const journal: TrashJournal = {
        version: 1,
        at: this.clock.now().getTime(),
        keep: this.emptiedBy(entry, all, leaving, folderItems),
        files,
        folders,
      };
      await this.keepTrashJournal(journal);
      await this.runTrash(journal);
      return {
        kind: entry.kind,
        path: entry.path,
        trashedAt: new Date(journal.at),
        files: sortedPaths(files.map((file) => file.path)),
        folders: sortedPaths(folders.map((folder) => folder.path)),
      };
    });
  }

  /**
   * Follows files another app moved or renamed (UC-17), which are on disk at their new paths already: each item takes its
   * new name, so it keeps its identity (UC-20), and the links and embeds that would stop finding what moved are rewritten
   * as a move made here rewrites them (FR-NO-10). Links the other app rewrote itself, as Obsidian does, already find
   * their target and stay as they are.
   */
  followMoves(
    moves: readonly { from: string; to: string; itemId: string }[],
  ): Promise<{ updated: string[]; links: number }> {
    return this.serial(async () => {
      const { sync } = this.options;
      for (const move of moves) {
        const item = await sync.item(move.itemId);
        if (item !== null && item.name !== move.to) {
          await sync.rename(move.itemId, move.to);
        }
      }
      const vault = await this.options.vault();
      const shown = (await vault.list()).map((each) => each.path).filter(isShownPath);
      const back = new Map(moves.map((move) => [move.to, move.from]));
      const movedMap = new Map(moves.map((move) => [move.from, move.to]));
      const live: LiveTargets = {
        before: new LinkTargets(sortedPaths(shown.map((path) => back.get(path) ?? path))),
        after: new LinkTargets(shown),
        moved: movedMap,
      };
      const index = new Map((await (await this.options.items()).files()).map((file) => [file.path, file.itemId]));
      const linking = new Set(
        (
          await this.linkingNotes(
            shown,
            moves.map((move) => ({ ...move, itemId: null })),
          )
        ).map((path) => movedMap.get(path) ?? path),
      );
      for (const move of moves) {
        if (isNotePath(move.to)) {
          linking.add(move.to);
        }
      }
      const updated: string[] = [];
      let links = 0;
      for (const path of sortedPaths([...linking].filter((each) => shown.includes(each)))) {
        const bytes = await vault.read(path);
        const document = NoteDocument.decode(bytes);
        const edits = linkEdits({
          text: document.text,
          source: { before: back.get(path) ?? path, after: path },
          before: live.before,
          after: live.after,
          moved: movedMap,
        });
        if (edits.length === 0) {
          continue;
        }
        const next = document.withText(applyLinkEdits(document.text, edits));
        await this.writeNote(path, index.get(path) ?? null, next.bytes, bytes);
        updated.push(path);
        links += edits.length;
      }
      return { updated, links };
    });
  }

  /**
   * Restores a Trash entry (UC-51 steps 2 and 3, FR-TR-03): each of its items leaves the Trash, a file back at its path
   * and a folder made again, the folders a file was in made with it, as the vault spells them now (FR-NO-17), and each
   * change waits to upload, the item's next revision without a trashed time. A file whose name is taken in its folder
   * since comes back with a numbered name (AF-01), as a file added to a note is numbered. A record leaves the Trash as it
   * is; finding a record's place again (AF-02 to AF-05) is its feature's, before it calls this. Links to a restored note
   * lead to it again; a note's pin stays released (UC-24 AF-02).
   */
  restore(entry: TrashEntry): Promise<RestoredFromTrash> {
    return this.serial(async () => {
      const { files, folders } = await this.entries();
      const takenFiles = [...files];
      const takenFolders = [...folders];
      const spelled = (folder: string) => {
        try {
          return spellFolder(folder, takenFiles, takenFolders);
        } catch (error) {
          // A file stands where the folder goes: the folder keeps its name, and sync keeps what cannot be placed.
          if (error instanceof FolderNameInvalidError) {
            return folder;
          }
          throw error;
        }
      };
      const items: RestoreJournal['items'] = [];
      const byDepth = (a: { path: string }, b: { path: string }) =>
        a.path.split('/').length - b.path.split('/').length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      for (const folder of entry.items.filter((item) => item.kind === FOLDER_KIND).sort(byDepth)) {
        const to = spelled(folder.path);
        items.push({ itemId: folder.itemId, kind: folder.kind, to });
        takenFolders.push(to);
      }
      for (const file of entry.items.filter((item) => VAULT_FILE_KINDS.has(item.kind)).sort(byDepth)) {
        const folder = spelled(folderOf(file.path));
        const to = joinPath(
          folder,
          freeEntryName(nameOf(file.path), namesIn(folder, [...takenFiles, ...takenFolders])),
        );
        items.push({ itemId: file.itemId, kind: file.kind, to });
        takenFiles.push(to);
      }
      for (const record of entry.items.filter(
        (item) => item.kind !== FOLDER_KIND && !VAULT_FILE_KINDS.has(item.kind),
      )) {
        items.push({ itemId: record.itemId, kind: record.kind, to: record.path });
      }
      const journal: RestoreJournal = { version: 1, items };
      await this.keepPlan(RESTORE_JOURNAL_KEY, journal);
      await this.runRestore(journal);
      const from = new Map(entry.items.map((item) => [item.itemId, item.path]));
      const restored = (kinds: (kind: string) => boolean) =>
        sortedPaths(items.filter((item) => kinds(item.kind)).map((item) => item.to));
      return {
        id: entry.id,
        kind: entry.kind,
        from: entry.path,
        path: items.find((item) => item.itemId === entry.id)?.to ?? entry.path,
        trashedAt: entry.trashedAt,
        files: restored((kind) => VAULT_FILE_KINDS.has(kind)),
        folders: restored((kind) => kind === FOLDER_KIND),
        renamed: items
          .filter(
            (item) => VAULT_FILE_KINDS.has(item.kind) && nameOf(item.to) !== nameOf(from.get(item.itemId) ?? item.to),
          )
          .map((item) => ({ from: from.get(item.itemId) ?? item.to, to: item.to })),
      };
    });
  }

  /**
   * Runs a planned restoring, each step only when it is not done yet, then forgets the plan: each item still in the Trash
   * takes its planned name there, then leaves it. An item gone meanwhile (purged, UC-52, UC-53) or brought back by
   * another device is left as it is.
   */
  private async runRestore(journal: RestoreJournal): Promise<void> {
    const { sync } = this.options;
    for (const planned of journal.items) {
      const item = await sync.item(planned.itemId);
      if (item?.trashedAt == null) {
        continue;
      }
      if (item.name !== planned.to) {
        await sync.rename(planned.itemId, planned.to);
      }
      await sync.setTrashed(planned.itemId, null);
    }
    await this.forgetPlan(RESTORE_JOURNAL_KEY);
  }

  /** Finishes an operation a stop left part way (a crash, a closed tab), when there is one. */
  recover(): Promise<void> {
    return this.serial(() => Promise.resolve());
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const journal = await this.journal();
      if (journal !== null) {
        await this.run(journal, null);
      }
      const trash = await this.trashJournal();
      if (trash !== null) {
        await this.runTrash(trash);
      }
      const restore = await this.plan<RestoreJournal>(RESTORE_JOURNAL_KEY);
      if (restore !== null) {
        await this.runRestore(restore);
      }
      return work();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * The folder a deletion leaves holding nothing shown, which stays as a folder item; null when there is none: the vault's
   * top, a folder still holding something, or one that is a folder item already.
   */
  private emptiedBy(
    entry: Entry,
    all: readonly string[],
    leaving: ReadonlySet<string>,
    folderItems: readonly { path: string }[],
  ): TrashJournal['keep'] {
    const source = folderOf(entry.path);
    if (source === '') {
      return null;
    }
    const holdsFile = all.some((each) => isShownPath(each) && within(each, source) && !leaving.has(each));
    const holdsFolder = folderItems.some(
      (folder) => within(folder.path, source) && !(entry.kind === 'folder' && within(folder.path, entry.path)),
    );
    return holdsFile || holdsFolder ? null : { itemId: this.newId(), path: source };
  }

  /**
   * Runs a planned deletion, each step only when it is not done yet, then forgets the plan: the folder it empties kept,
   * each file put in the Trash (one no item holds made an item there, and its file removed), then each folder item.
   */
  private async runTrash(journal: TrashJournal): Promise<void> {
    const { sync } = this.options;
    const at = new Date(journal.at);
    if (journal.keep !== null && (await sync.item(journal.keep.itemId)) === null) {
      await sync.save({
        itemId: journal.keep.itemId,
        kind: FOLDER_KIND,
        name: journal.keep.path,
        body: new Uint8Array(),
      });
    }
    const vault = await this.options.vault();
    for (const file of journal.files) {
      const item = await sync.item(file.itemId);
      if (item === null && file.isNew) {
        const body = await vault.read(file.path).catch(() => null);
        if (body !== null) {
          await sync.save({ itemId: file.itemId, kind: file.kind, name: file.path, body, trashedAt: at });
        }
      } else if (item !== null && item.trashedAt === null) {
        await sync.setTrashed(file.itemId, at);
      }
      if (file.isNew && (await vault.stat(file.path)) !== null && (await sync.item(file.itemId)) !== null) {
        if ((await (await this.options.items()).itemAt(file.path)) === null) {
          await vault.delete(file.path);
        }
      }
    }
    for (const folder of journal.folders) {
      const item = await sync.item(folder.itemId);
      if (item === null && folder.isNew) {
        await sync.save({
          itemId: folder.itemId,
          kind: FOLDER_KIND,
          name: folder.path,
          body: new Uint8Array(),
          trashedAt: at,
        });
      } else if (item !== null && item.trashedAt === null) {
        await sync.setTrashed(folder.itemId, at);
      }
    }
    for (const folder of journal.folders) {
      await this.prune(folder.path);
    }
    for (const file of journal.files) {
      await this.prune(folderOf(file.path));
    }
    await this.forgetTrashJournal();
  }

  /** The vault's files and the folders that are items. */
  private async entries(): Promise<{ files: string[]; folders: string[] }> {
    const files = (await (await this.options.vault()).list()).map((entry) => entry.path);
    const folders = (await (await this.options.items()).folders()).map((folder) => folder.path);
    return { files, folders };
  }

  /** The file or folder at `path`, compared without case, spelled as the vault spells it; EntryNotFoundError if none. */
  async locate(path: string): Promise<Entry> {
    const wanted = path.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '');
    if (wanted === '') {
      throw new EntryNotFoundError();
    }
    const { files, folders } = await this.entries();
    const file = files.find((each) => each === wanted) ?? files.find((each) => sameEntryName(each, wanted));
    if (file !== undefined) {
      return { kind: isNotePath(file) ? 'note' : 'file', path: file };
    }
    const depth = wanted.split('/').length;
    const holder = [...folders, ...files].find((each) => within(each, wanted));
    if (holder === undefined) {
      throw new EntryNotFoundError();
    }
    return { kind: 'folder', path: holder.split('/').slice(0, depth).join('/') };
  }

  /** Plans moving `entry` to `target`, keeps the plan, and runs it. */
  private async organize(entry: Entry, target: string): Promise<OrganizeResult> {
    if (target === entry.path) {
      return { kind: entry.kind, from: entry.path, to: target, moved: [], updated: [], links: 0 };
    }
    const vault = await this.options.vault();
    const items = await this.options.items();
    const all = (await vault.list()).map((each) => each.path);
    const index = new Map((await items.files()).map((file) => [file.path, file.itemId]));
    const folderItems = await items.folders();
    const moves = (entry.kind === 'folder' ? all.filter((path) => within(path, entry.path)) : [entry.path]).map(
      (path) => ({
        from: path,
        to: entry.kind === 'folder' ? moved(path, entry.path, target) : target,
        itemId: index.get(path) ?? null,
      }),
    );
    if (entry.kind !== 'folder') {
      moves.push(...copiesFollowing(entry.path, target, all, index));
    }
    const movedMap = new Map(moves.map((move) => [move.from, move.to]));
    const folders =
      entry.kind === 'folder'
        ? folderItems
            .filter((folder) => within(folder.path, entry.path))
            .map((folder) => ({ itemId: folder.itemId, to: moved(folder.path, entry.path, target) }))
        : [];
    const shown = all.filter(isShownPath);
    const live: LiveTargets = {
      before: new LinkTargets(shown),
      after: new LinkTargets(shown.map((path) => movedMap.get(path) ?? path)),
      moved: movedMap,
    };
    const rewrites: PlannedRewrite[] = [];
    for (const path of await this.linkingNotes(shown, moves)) {
      const bytes = await vault.read(path);
      const document = NoteDocument.decode(bytes);
      const edits = this.editsOf(document, path, live);
      if (edits.length > 0) {
        const next = document.withText(applyLinkEdits(document.text, edits));
        rewrites.push({
          path,
          itemId: index.get(path) ?? null,
          before: await hashOf(bytes),
          after: await hashOf(next.bytes),
          edits,
        });
      }
    }
    const journal: Journal = {
      version: 1,
      keep: this.emptied(entry, target, all, movedMap, folderItems),
      rewrites,
      moves,
      folders,
      prune: entry.kind === 'folder' ? [entry.path] : [],
    };
    await this.keepJournal(journal);
    await this.run(journal, live);
    return {
      kind: entry.kind,
      from: entry.path,
      to: target,
      moved: moves.map(({ from, to }) => ({ from, to })),
      updated: rewrites.map((rewrite) => movedMap.get(rewrite.path) ?? rewrite.path),
      links: rewrites.reduce((sum, rewrite) => sum + rewrite.edits.length, 0),
    };
  }

  /**
   * The notes whose links a move may change: every note, or, with the link index, the notes that move (their relative
   * links and the folder their names are looked for from change) and those holding a link named like a file that moves,
   * before or after (where else could a link by name lead, or stop leading).
   */
  private async linkingNotes(shown: readonly string[], moves: Journal['moves']): Promise<string[]> {
    const notes = shown.filter(isNotePath);
    if (this.options.index === undefined) {
      return notes;
    }
    const index = await this.options.index();
    await index.refresh();
    const named = new Set(
      await index.sourcesNamed(moves.flatMap((move) => [...fileNameKeys(move.from), ...fileNameKeys(move.to)])),
    );
    const moving = new Set(moves.map((move) => move.from));
    return notes.filter((path) => moving.has(path) || named.has(path));
  }

  private editsOf(document: NoteDocument, path: string, live: LiveTargets): LinkEdit[] {
    return linkEdits({
      text: document.text,
      source: { before: path, after: live.moved.get(path) ?? path },
      before: live.before,
      after: live.after,
      moved: live.moved,
    });
  }

  /** The folder a move out of it leaves holding nothing, which stays as a folder item; null when there is none. */
  private emptied(
    entry: Entry,
    target: string,
    all: readonly string[],
    movedMap: ReadonlyMap<string, string>,
    folderItems: readonly { path: string }[],
  ): Journal['keep'] {
    const source = folderOf(entry.path);
    if (source === '' || sameEntryName(source, folderOf(target))) {
      return null;
    }
    const holdsFile = all.some((path) => within(path, source) && !movedMap.has(path));
    const holdsFolder = folderItems.some(
      (folder) => within(folder.path, source) && !(entry.kind === 'folder' && within(folder.path, entry.path)),
    );
    return holdsFile || holdsFolder ? null : { itemId: this.newId(), path: source };
  }

  /** Runs a planned operation, each step only when it is not done yet, then forgets the plan. */
  private async run(journal: Journal, live: LiveTargets | null): Promise<void> {
    const { sync } = this.options;
    if (journal.keep !== null && (await sync.item(journal.keep.itemId)) === null) {
      await sync.save({
        itemId: journal.keep.itemId,
        kind: FOLDER_KIND,
        name: journal.keep.path,
        body: new Uint8Array(),
      });
    }
    for (const rewrite of journal.rewrites) {
      await this.rewrite(rewrite, journal, live);
    }
    for (const move of journal.moves) {
      await this.moveOne(move);
    }
    for (const folder of journal.folders) {
      const item = await sync.item(folder.itemId);
      if (item !== null && item.name !== folder.to) {
        await sync.rename(folder.itemId, folder.to);
      }
    }
    for (const folder of journal.prune) {
      await this.prune(folder);
    }
    await this.forgetJournal();
  }

  /**
   * Rewrites a note's links, wherever it is now, when it still holds what the plan read: a note changed since is edited
   * again from what it holds while the operation runs, and left as it is by a replay, which cannot know the vault before.
   */
  private async rewrite(rewrite: PlannedRewrite, journal: Journal, live: LiveTargets | null): Promise<void> {
    const vault = await this.options.vault();
    const movedTo = journal.moves.find((move) => move.from === rewrite.path)?.to;
    for (let attempt = 1; ; attempt++) {
      let at: string | null = null;
      for (const path of movedTo === undefined ? [rewrite.path] : [rewrite.path, movedTo]) {
        if (at === null && (await vault.stat(path)) !== null) {
          at = path;
        }
      }
      if (at === null) {
        return;
      }
      const bytes = await vault.read(at);
      const hash = await hashOf(bytes);
      if (hash === rewrite.after || (hash !== rewrite.before && live === null)) {
        return;
      }
      const document = NoteDocument.decode(bytes);
      const edits =
        hash === rewrite.before || live === null ? rewrite.edits : this.editsOf(document, rewrite.path, live);
      const next = document.withText(applyLinkEdits(document.text, edits));
      if (next === document) {
        return;
      }
      try {
        await this.writeNote(at, rewrite.itemId ?? (await (await this.options.items()).itemAt(at)), next.bytes, bytes);
        return;
      } catch (error) {
        if (!(error instanceof ItemChangedError) || attempt >= WRITE_ATTEMPTS) {
          throw error;
        }
      }
    }
  }

  /** Saves a note's new bytes: through its item when it has one, else as a new item where it is. */
  private async writeNote(path: string, itemId: string | null, body: Uint8Array, expected: Uint8Array): Promise<void> {
    if (itemId === null) {
      await (await this.options.vault()).write(path, body);
      await this.options.sync.save({ kind: 'note', name: path, body });
      return;
    }
    await this.options.sync.save({ itemId, kind: 'note', name: path, body, expectedBody: expected });
  }

  /** Moves one file: an item by its new name (the file follows), another file on disk. */
  private async moveOne(move: Journal['moves'][number]): Promise<void> {
    const { sync } = this.options;
    const itemId = move.itemId ?? (await (await this.options.items()).itemAt(move.from));
    if (itemId !== null) {
      const item = await sync.item(itemId);
      if (item !== null && item.name !== move.to) {
        await sync.rename(itemId, move.to);
      }
      return;
    }
    const vault = await this.options.vault();
    if ((await vault.stat(move.from)) !== null && (await vault.stat(move.to)) === null) {
      await vault.move(move.from, move.to);
      await this.prune(folderOf(move.from));
    }
  }

  /** Removes `folder` and those holding it while they hold no file and are no folder item's. */
  private async prune(folder: string): Promise<void> {
    if (folder === '') {
      return;
    }
    const vault = await this.options.vault();
    const kept = (await (await this.options.items()).folders()).map((each) => each.path);
    for (const path of [...parentFolders(folder), folder].reverse()) {
      if (kept.some((each) => sameEntryName(each, path)) || !(await vault.removeFolder(path))) {
        return;
      }
    }
  }

  private journal(): Promise<Journal | null> {
    return this.plan<Journal>(ORGANIZE_JOURNAL_KEY);
  }

  private trashJournal(): Promise<TrashJournal | null> {
    return this.plan<TrashJournal>(TRASH_JOURNAL_KEY);
  }

  private keepTrashJournal(journal: TrashJournal): Promise<void> {
    return this.keepPlan(TRASH_JOURNAL_KEY, journal);
  }

  private forgetTrashJournal(): Promise<void> {
    return this.forgetPlan(TRASH_JOURNAL_KEY);
  }

  private keepJournal(journal: Journal): Promise<void> {
    return this.keepPlan(ORGANIZE_JOURNAL_KEY, journal);
  }

  private forgetJournal(): Promise<void> {
    return this.forgetPlan(ORGANIZE_JOURNAL_KEY);
  }

  /** The plan kept under `key` while it runs; null when none is, or one this version cannot read. */
  private async plan<T extends { version: 1 }>(key: string): Promise<T | null> {
    const store = await this.options.settings();
    const rows = await store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, key))
      .limit(1);
    const value = rows[0]?.value;
    if (value === undefined) {
      return null;
    }
    // A plan this version cannot read (from a newer one) is left alone rather than replayed wrongly.
    const plan = JSON.parse(value) as Omit<T, 'version'> & { version: unknown };
    return plan.version === 1 ? ({ ...plan, version: 1 } as T) : null;
  }

  private async keepPlan(key: string, plan: { version: 1 }): Promise<void> {
    const store = await this.options.settings();
    const value = JSON.stringify(plan);
    await store.db
      .insert(appSetting)
      .values({ key, value })
      .onConflictDoUpdate({ target: appSetting.key, set: { value } });
  }

  private async forgetPlan(key: string): Promise<void> {
    const store = await this.options.settings();
    await store.db.delete(appSetting).where(eq(appSetting.key, key));
  }
}
