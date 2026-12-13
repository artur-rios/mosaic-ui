import { eq, notInArray } from 'drizzle-orm';

import { loadSodium } from '../crypto/sodium';
import { toHex } from '../encoding';
import { systemClock, type Clock } from '../platform/clock';
import { VaultFileNotFoundError } from '../storage/errors';
import type { RecordStore } from '../storage/record-store';
import { unreadableFile } from '../storage/schema';
import { parentFolders } from '../storage/vault-path';
import type { VaultEntry, VaultFolderState, VaultStore } from '../storage/vault-store';
import { ItemChangedError, type RemoteChange, type SyncEngine } from '../sync/sync-engine';
import {
  contentHash,
  FOLDER_KIND,
  NAME_ONLY_BASE_KINDS,
  type IndexEntry,
  type RecordStoreSyncItems,
} from '../sync/sync-items';
import { randomUuid } from '../vault/content-keys';
import { ATTACHMENT_KIND } from './attachments';
import { DRAWING_KIND, isDrawingPath } from './drawings';
import { isNotePath, sameEntryName } from './entry-names';
import type { NoteIndex } from './note-index';
import type { Notes } from './notes';
import { isShownPath } from './organize';

// Picking up outside changes (UC-17, FR-SY-17, FR-NO-19, BR-11, BR-13): other apps can write the vault folder of the
// installed apps and the CLI, so Mosaic compares the folder with its index when it starts and when it comes back to the
// foreground. A file whose size and change time are those the index recorded is not read; another is hashed, in pieces,
// and only a new hash is a change. New files become items, changed ones new revisions, a file gone and one come with the
// same bytes a move of the same item, and files gone go to the Trash, all through the paths Mosaic's own changes take,
// so they are indexed and synced alike. A vault folder that went as a whole is never read as every file deleted (AF-03),
// and a file that cannot be read is skipped and listed (AF-02).

/** Who made an outside change, as the editor names its conflict copy (UC-16) and the notices say it. */
export const ANOTHER_APP = 'another app';

/** Why a file of the vault folder could not be read (UC-17 AF-02): the system refused it, or something else failed. */
export type UnreadableReason = 'permission' | 'unknown';

/** A file the last scan could not read, listed in the sync state until a scan reads it (AF-02). */
export interface UnreadableFile {
  path: string;
  reason: UnreadableReason;
  /** When a scan first failed to read it. */
  since: Date;
}

/** What a scan did (UC-17 steps 2 and 3), each list by path, sorted. */
export interface ScanReport {
  /**
   * `done`; `unavailable` when the vault folder cannot be read as a whole (AF-03: `folder` says how), nothing compared;
   * `locked` when this device holds no notes to compare (a locked vault, an agent device).
   */
  status: 'done' | 'unavailable' | 'locked';
  folder: VaultFolderState;
  /** How many files of the vault folder the scan looked at. */
  files: number;
  /** New files, now items. */
  added: string[];
  /** Changed files, now new revisions of their items. */
  changed: string[];
  /** Files another app moved or renamed, each the same item at its new path. */
  moved: { from: string; to: string }[];
  /** Files and folders gone, now in the Trash. */
  trashed: string[];
  /**
   * Files gone whose bytes this device never held and no remote holds (an attachment never uploaded): forgotten, as
   * there is nothing to keep in the Trash; the other app's own trash has them.
   */
  forgotten: string[];
  /** Folders another app made, empty, now folder items (UC-20). */
  folders: string[];
  /**
   * New files left for a later scan: the vault syncs and this device has never read the remote, which may hold them as
   * items already.
   */
  waiting: string[];
  /** Files that could not be read (AF-02). */
  unreadable: UnreadableFile[];
}

export interface ScanOptions {
  /**
   * Builds the index again (FR-NO-19, AF-01): every file is read and hashed, whatever its size and change time, and the
   * note index (links, tags, search) is rebuilt from the files.
   */
  rebuild?: boolean;
  /** Told how many files were looked at of how many, as the scan goes: what a rebuild shows. */
  onProgress?: (done: number, total: number) => void;
}

export interface VaultScanOptions {
  /** The vault folder as the platform reads it: its files, in pieces, and whether it is there at all. */
  vault: () => Promise<VaultStore>;
  items: () => Promise<
    Pick<
      RecordStoreSyncItems,
      'indexEntries' | 'recordSeen' | 'unplaced' | 'folders' | 'summary' | 'cursor' | 'remove' | 'get'
    >
  >;
  sync: Pick<
    SyncEngine,
    'save' | 'setTrashed' | 'trashMissingFile' | 'exclusive' | 'item' | 'keptOnDevice' | 'announce'
  >;
  notes: () => Pick<Notes, 'reconcilePins' | 'followMoves'>;
  /** The note index: what a note last held, refreshed after a scan and rebuilt by a rebuild. */
  index?: () => Promise<Pick<NoteIndex, 'refresh' | 'rebuild' | 'indexedText'>>;
  /** The device's records, where the files that could not be read are listed. */
  store: () => Promise<RecordStore>;
  /** Whether this device holds the vault's notes: unlocked, and a full device (§7: an agent device holds none). */
  holdsNotes: () => Promise<boolean>;
  clock?: Clock;
  newId?: () => string;
}

interface Seen {
  entry: VaultEntry;
  hash: string;
}

const encoder = new TextEncoder();

function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Whether `path` is under `folder`, compared without case. */
function under(path: string, folder: string): boolean {
  const segments = folder.split('/');
  const parts = path.split('/');
  return parts.length > segments.length && segments.every((segment, i) => sameEntryName(segment, parts[i] ?? ''));
}

/** The kind of item a file is, by its name, as Mosaic's own files are (UC-18, UC-23, UC-26). */
export function fileKindOf(path: string): string {
  return isNotePath(path) ? 'note' : isDrawingPath(path) ? DRAWING_KIND : ATTACHMENT_KIND;
}

/** The reason a read failed, as the sync state says it (AF-02). */
function reasonOf(error: unknown): UnreadableReason {
  for (let cause = error, depth = 0; cause !== undefined && cause !== null && depth < 5; depth++) {
    const { code, name, message } = cause as { code?: unknown; name?: unknown; message?: unknown };
    if (code === 'EACCES' || code === 'EPERM' || name === 'NotAllowedError' || name === 'SecurityError') {
      return 'permission';
    }
    const text = typeof message === 'string' ? message : typeof cause === 'string' ? cause : '';
    if (/os error (?:1|5|13)\b|permission denied|access is denied/iu.test(text)) {
      return 'permission';
    }
    cause = (cause as { cause?: unknown }).cause;
  }
  return 'unknown';
}

/**
 * The hex BLAKE2b-256 of the file at `path`, as `contentHash` gives it: read in pieces where the store can, so a large file
 * is never held whole.
 */
export async function fileHash(vault: VaultStore, path: string): Promise<string> {
  if (vault.chunks === undefined) {
    return contentHash(await vault.read(path));
  }
  const sodium = await loadSodium();
  const state = sodium.crypto_generichash_init(null, 32);
  for await (const chunk of vault.chunks(path)) {
    // Copied into this realm's Uint8Array: libsodium refuses another realm's.
    sodium.crypto_generichash_update(state, Uint8Array.from(chunk));
  }
  return toHex(sodium.crypto_generichash_final(state, 32));
}

/** A report of nothing done yet, with lists of its own. */
function nothing(): Omit<ScanReport, 'status' | 'folder'> {
  return {
    files: 0,
    added: [],
    changed: [],
    moved: [],
    trashed: [],
    forgotten: [],
    folders: [],
    waiting: [],
    unreadable: [],
  };
}

/**
 * Scans the vault folder for other apps' changes (UC-17), one scan at a time, with no sync beside it (so a download never
 * writes over a change it has not seen). The changes it takes in are told to the listeners as other devices' are, by
 * ANOTHER_APP, so an open note merges them or keeps a conflict copy as with any change found on disk (UC-19 AF-01).
 */
export class VaultScan {
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly listeners = new Set<(changes: readonly RemoteChange[], report: ScanReport) => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: VaultScanOptions) {
    this.clock = options.clock ?? systemClock;
    this.newId = options.newId ?? randomUuid;
  }

  /** Calls `listener` after each scan with the changes it took in and what it did; answers how to stop. */
  onScanned(listener: (changes: readonly RemoteChange[], report: ScanReport) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The files the last scan could not read (AF-02), by path. */
  async unreadable(): Promise<UnreadableFile[]> {
    const store = await this.options.store();
    const rows = await store.db.select().from(unreadableFile);
    return rows
      .map((row) => ({
        path: row.path,
        reason: row.reason === 'permission' ? ('permission' as const) : ('unknown' as const),
        since: new Date(row.failedAt),
      }))
      .sort((a, b) => byPath(a.path, b.path));
  }

  /** Compares the vault folder with the index and takes in what other apps changed (steps 2 and 3). */
  scan(options: ScanOptions = {}): Promise<ScanReport> {
    const run = this.queue.then(() => this.scanOnce(options));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Builds the index again from the files (AF-01, FR-NO-19): a scan that reads every file. */
  rebuild(onProgress?: (done: number, total: number) => void): Promise<ScanReport> {
    return this.scan({ rebuild: true, ...(onProgress === undefined ? {} : { onProgress }) });
  }

  private async scanOnce(options: ScanOptions): Promise<ScanReport> {
    if (!(await this.options.holdsNotes())) {
      return { status: 'locked', folder: 'ready', ...nothing() };
    }
    const { sync } = this.options;
    const items = await this.options.items();
    // A device that never synced may find on the remote, as items, the files it holds (a lost index, AF-01): its new
    // files wait until its first sync has placed those, so no file becomes an item twice. The scan itself reaches no
    // server to find out; the sync that follows it does.
    const neverSynced = !sync.keptOnDevice && (await items.cursor()) === null;
    const changes: RemoteChange[] = [];
    const report = await sync.exclusive(() => this.compare(options, neverSynced, changes));
    if (report.status === 'done') {
      const index = await this.options.index?.();
      await (options.rebuild === true ? index?.rebuild() : index?.refresh());
    }
    // An editor holding a changed item takes it in as another device's change (UC-19 AF-01), by another app.
    for (const change of changes) {
      sync.announce(change);
    }
    for (const listener of [...this.listeners]) {
      listener(changes, report);
    }
    return report;
  }

  private async compare(options: ScanOptions, deferNew: boolean, changes: RemoteChange[]): Promise<ScanReport> {
    const vault = await this.options.vault();
    const items = await this.options.items();
    const index = await items.indexEntries();
    const state = (await vault.folderState?.()) ?? 'ready';
    if (state === 'no-permission' || state === 'unreadable' || (state === 'missing' && index.length > 0)) {
      return { status: 'unavailable', folder: state, ...nothing() };
    }
    let everything: VaultEntry[];
    try {
      everything = state === 'missing' ? [] : await vault.list();
    } catch {
      return { status: 'unavailable', folder: 'unreadable', ...nothing() };
    }
    const listing = everything.filter((entry) => isShownPath(entry.path));
    // A folder that lists nothing while the index holds files went as a whole, as a drive no longer mounted does: it is
    // asked for again, never read as every file deleted (AF-03).
    if (listing.length === 0 && index.length > 0) {
      return { status: 'unavailable', folder: 'missing', ...nothing() };
    }
    const known = new Map(index.map((entry) => [entry.path, entry]));
    const unreadable = new Map<string, UnreadableReason>();
    const changed: { known: IndexEntry; seen: Seen }[] = [];
    const fresh: Seen[] = [];
    let done = 0;
    for (const entry of listing) {
      const row = known.get(entry.path);
      done += 1;
      if (options.rebuild !== true && row?.size === entry.size && row.modifiedAt === entry.modifiedAt.getTime()) {
        options.onProgress?.(done, listing.length);
        continue;
      }
      let hash: string;
      try {
        hash = await fileHash(vault, entry.path);
      } catch (error) {
        // Gone since it was listed: the next scan finds it missing. Anything else is listed as unreadable (AF-02).
        if (!(error instanceof VaultFileNotFoundError)) {
          unreadable.set(entry.path, reasonOf(error));
        }
        options.onProgress?.(done, listing.length);
        continue;
      }
      if (row === undefined) {
        fresh.push({ entry, hash });
      } else if (row.hash === hash) {
        // Touched, not changed: only its size and change time are kept, so it is not read again.
        await items.recordSeen(row.itemId, row.path, entry, hash);
      } else {
        changed.push({ known: row, seen: { entry, hash } });
      }
      options.onProgress?.(done, listing.length);
    }
    const listed = new Set(listing.map((entry) => entry.path));
    const missing = index.filter((row) => !listed.has(row.path));
    const report: ScanReport = { status: 'done', folder: 'ready', ...nothing(), files: listing.length };
    // What the note index last read of the notes gone, kept before anything below has the index read the vault again
    // (a move's links followed), which forgets the text of files no longer there.
    const noteIndex = await this.options.index?.();
    const lastTexts = new Map<string, string | null>();
    for (const row of missing.filter((each) => fileKindOf(each.path) === 'note')) {
      lastTexts.set(row.path, (await noteIndex?.indexedText(row.path)) ?? null);
    }

    // Moves: a file gone and a file come with the same bytes, the only ones with them on each side (UC-20).
    const moves: { from: string; to: string; itemId: string; seen: Seen }[] = [];
    for (const gone of missing) {
      const away = missing.filter((each) => each.hash === gone.hash);
      const come = fresh.filter((each) => each.hash === gone.hash);
      const [arrived] = come;
      if (away.length === 1 && come.length === 1 && arrived !== undefined) {
        moves.push({ from: gone.path, to: arrived.entry.path, itemId: gone.itemId, seen: arrived });
      }
    }
    const movedFrom = new Set(moves.map((move) => move.from));
    const movedTo = new Set(moves.map((move) => move.to));
    if (moves.length > 0) {
      for (const move of moves) {
        await items.recordSeen(move.itemId, move.from, move.seen.entry, move.seen.hash);
      }
      await this.options.notes().followMoves(moves.map(({ from, to, itemId }) => ({ from, to, itemId })));
      for (const move of moves) {
        const item = await items.summary(move.itemId);
        report.moved.push({ from: move.from, to: move.to });
        if (item !== null) {
          changes.push(this.change(move.itemId, item.kind, move.to, false));
        }
      }
    }

    // Changes: a new revision of the same item, at the file's change time (UC-38).
    for (const { known: row, seen } of changed) {
      const item = await items.summary(row.itemId);
      if (item === null) {
        continue;
      }
      let body: Uint8Array;
      try {
        body = await vault.read(row.path);
      } catch (error) {
        if (!(error instanceof VaultFileNotFoundError)) {
          unreadable.set(row.path, reasonOf(error));
        }
        continue;
      }
      await items.recordSeen(row.itemId, row.path, seen.entry, await contentHash(body));
      try {
        await this.options.sync.save({
          itemId: row.itemId,
          kind: item.kind,
          name: row.path,
          body,
          expectedBody: body,
          changedOutsideAt: seen.entry.modifiedAt,
        });
      } catch (error) {
        // Written here meanwhile: this device's change is the file's now, and the next scan compares again.
        if (error instanceof ItemChangedError) {
          continue;
        }
        throw error;
      }
      report.changed.push(row.path);
      changes.push(this.change(row.itemId, item.kind, row.path, false));
    }

    // New files: an item that lost its index entry (AF-01) takes the file at its name, or else the one with the bytes it
    // last held, the only one with them, as a rename; any other file becomes a new item.
    const unplaced = await items.unplaced();
    const adopted = new Set<string>();
    let heldHashes: Map<string, string> | null = null;
    const heldHashOf = async (itemId: string): Promise<string | null> => {
      if (heldHashes === null) {
        heldHashes = new Map();
        for (const item of unplaced) {
          const held = await items.get(item.itemId);
          if (held !== null && held.body.length > 0) {
            heldHashes.set(item.itemId, await contentHash(held.body));
          }
        }
      }
      return heldHashes.get(itemId) ?? null;
    };
    const fresher = fresh.filter((each) => !movedTo.has(each.entry.path));
    for (const seen of fresher) {
      const path = seen.entry.path;
      let owner = unplaced.find((item) => !adopted.has(item.itemId) && sameEntryName(item.name, path));
      let renamed = false;
      if (owner === undefined && unplaced.length > 0) {
        const sameBytes: typeof unplaced = [];
        for (const item of unplaced) {
          if (!adopted.has(item.itemId) && (await heldHashOf(item.itemId)) === seen.hash) {
            sameBytes.push(item);
          }
        }
        const others = fresher.filter((each) => each.hash === seen.hash);
        if (sameBytes.length === 1 && others.length === 1) {
          owner = sameBytes[0];
          renamed = true;
        }
      }
      if (owner === undefined && deferNew) {
        report.waiting.push(path);
        continue;
      }
      let body: Uint8Array;
      try {
        body = await vault.read(path);
      } catch (error) {
        if (!(error instanceof VaultFileNotFoundError)) {
          unreadable.set(path, reasonOf(error));
        }
        continue;
      }
      if (owner !== undefined) {
        adopted.add(owner.itemId);
        // What the item held, read before its index entry points at the file, which it would then read instead.
        const heldHash = await heldHashOf(owner.itemId);
        if (renamed) {
          await items.recordSeen(owner.itemId, owner.name, seen.entry, seen.hash);
          await this.options.notes().followMoves([{ from: owner.name, to: path, itemId: owner.itemId }]);
          report.moved.push({ from: owner.name, to: path });
          changes.push(this.change(owner.itemId, owner.kind, path, false));
          continue;
        }
        await items.recordSeen(owner.itemId, path, seen.entry, seen.hash);
        if (heldHash === seen.hash) {
          continue;
        }
        await this.options.sync.save({ itemId: owner.itemId, kind: owner.kind, name: path, body });
        report.changed.push(path);
        changes.push(this.change(owner.itemId, owner.kind, path, false));
        continue;
      }
      const itemId = this.newId();
      const kind = fileKindOf(path);
      // Recorded first, so the item takes the file where it is rather than writing it again.
      await items.recordSeen(itemId, path, seen.entry, seen.hash);
      await this.options.sync.save({ itemId, kind, name: path, body, changedOutsideAt: seen.entry.modifiedAt });
      report.added.push(path);
    }

    // Folders another app made, empty: folder items, as Mosaic's own (UC-20).
    const folderItems = await items.folders();
    const onDisk = vault.folders === undefined ? null : (await vault.folders()).filter(isShownPath);
    if (onDisk !== null && !deferNew) {
      const implied = new Set(listing.flatMap((entry) => parentFolders(entry.path)));
      for (const folder of onDisk) {
        // A folder holding only hidden files (another app's own) is no folder of the vault's to keep.
        const empty = !everything.some((entry) => under(entry.path, folder));
        if (
          empty &&
          !implied.has(folder) &&
          !folderItems.some((item) => sameEntryName(item.path, folder)) &&
          !onDisk.some((other) => under(other, folder))
        ) {
          await this.options.sync.save({ kind: FOLDER_KIND, name: folder, body: new Uint8Array() });
          report.folders.push(folder);
        }
      }
    }

    // Files and folders gone: to the Trash (UC-50), a folder with what was in it as one entry (UC-51).
    const gone = missing.filter((row) => !movedFrom.has(row.path));
    const goneFolder = (folder: string) =>
      folder !== '' &&
      !listing.some((entry) => under(entry.path, folder)) &&
      (onDisk === null ? false : !onDisk.some((each) => sameEntryName(each, folder)));
    const candidates = new Set<string>();
    if (onDisk !== null) {
      for (const row of gone) {
        parentFolders(row.path).forEach((folder) => candidates.add(folder));
      }
      for (const item of folderItems) {
        candidates.add(item.path);
      }
    }
    const goneFolders = [...candidates].filter(goneFolder);
    const topmost = goneFolders.filter((folder) => !goneFolders.some((other) => under(folder, other))).sort(byPath);
    const at = this.clock.now();
    const trashedFiles = new Set<string>();
    for (const folder of topmost) {
      const files = gone.filter((row) => under(row.path, folder));
      for (const row of files) {
        trashedFiles.add(row.path);
        await this.trashFile(row, at, report, changes, false, lastTexts.get(row.path) ?? null);
      }
      const inside = folderItems.filter((item) => sameEntryName(item.path, folder) || under(item.path, folder));
      for (const item of inside) {
        await this.options.sync.setTrashed(item.itemId, at);
      }
      if (!inside.some((item) => sameEntryName(item.path, folder))) {
        // A folder only its files implied goes as a folder item, so the Trash holds it as one entry (UC-50 AF-01).
        await this.options.sync.save({ kind: FOLDER_KIND, name: folder, body: new Uint8Array(), trashedAt: at });
      }
      report.trashed.push(folder);
    }
    for (const row of gone.filter((each) => !trashedFiles.has(each.path))) {
      await this.trashFile(row, at, report, changes, true, lastTexts.get(row.path) ?? null);
    }
    if (report.trashed.length > 0 || report.forgotten.length > 0) {
      await this.options.notes().reconcilePins();
    }

    report.unreadable = await this.keepUnreadable(unreadable);
    for (const list of [
      report.added,
      report.changed,
      report.trashed,
      report.forgotten,
      report.folders,
      report.waiting,
    ]) {
      list.sort(byPath);
    }
    report.moved.sort((a, b) => byPath(a.from, b.from));
    return report;
  }

  /**
   * Puts a file another app removed in the Trash (UC-50) with the last bytes Mosaic knows of it: a note's text as the note
   * index last read it, else the version last synced; an attachment's or a drawing's as the remote holds them. A file
   * whose bytes exist nowhere, never uploaded, is forgotten; one another device changed meanwhile is left for the next
   * sync to bring back (FR-SY-27), as one the remote cannot be reached for is left for a later scan.
   */
  private async trashFile(
    row: IndexEntry,
    at: Date,
    report: ScanReport,
    changes: RemoteChange[],
    /** Whether it is listed on its own: not when its folder is, which it goes with. */
    listed: boolean,
    /** A note's text as the note index last read it; null when it holds none. */
    text: string | null,
  ): Promise<void> {
    const items = await this.options.items();
    const item = await items.get(row.itemId);
    if (item === null) {
      return;
    }
    if (NAME_ONLY_BASE_KINDS.has(item.kind)) {
      const done = await this.options.sync.trashMissingFile(row.itemId, at);
      if (done === 'trashed') {
        if (listed) {
          report.trashed.push(row.path);
        }
        changes.push(this.change(row.itemId, item.kind, row.path, true));
      } else if (done === 'never-uploaded') {
        await items.remove(row.itemId);
        report.forgotten.push(row.path);
        changes.push(this.change(row.itemId, item.kind, row.path, true));
      }
      return;
    }
    // A note goes with the text the note index last read from its file, which may be another app's later than Mosaic's
    // own; else with the text last synced, the item's merge base. Neither held, its text exists nowhere Mosaic can read:
    // it is forgotten, as its file is only in the other app's own trash.
    const body = text !== null ? encoder.encode(text) : item.base === null ? null : item.base.body;
    if (body === null) {
      await items.remove(row.itemId);
      report.forgotten.push(row.path);
    } else {
      await this.options.sync.save({ itemId: row.itemId, kind: item.kind, name: item.name, body, trashedAt: at });
      if (listed) {
        report.trashed.push(row.path);
      }
    }
    changes.push(this.change(row.itemId, item.kind, row.path, true));
  }

  /** Lists the files this scan could not read (AF-02), keeping when each was first, and drops those read since. */
  private async keepUnreadable(found: ReadonlyMap<string, UnreadableReason>): Promise<UnreadableFile[]> {
    const store = await this.options.store();
    const { db } = store;
    const paths = [...found.keys()];
    await (paths.length === 0
      ? db.delete(unreadableFile)
      : db.delete(unreadableFile).where(notInArray(unreadableFile.path, paths)));
    const now = this.clock.now().getTime();
    for (const [path, reason] of found) {
      const kept = await db.select().from(unreadableFile).where(eq(unreadableFile.path, path)).limit(1);
      const failedAt = kept[0]?.failedAt ?? now;
      await db
        .insert(unreadableFile)
        .values({ path, reason, failedAt })
        .onConflictDoUpdate({ target: unreadableFile.path, set: { reason } });
    }
    return this.unreadable();
  }

  private change(itemId: string, kind: string, name: string, trashed: boolean): RemoteChange {
    return { itemId, kind, name, by: ANOTHER_APP, trashed, cameBack: false };
  }
}
