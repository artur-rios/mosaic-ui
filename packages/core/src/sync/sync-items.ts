import { and, asc, desc, eq, inArray, isNotNull } from 'drizzle-orm';

import { loadSodium } from '../crypto/sodium';
import { fromBase64, sameBytes, toBase64, toHex } from '../encoding';
import { ATTACHMENT_KIND } from '../notes/attachments';
import { DRAWING_KIND } from '../notes/drawings';
import { sameEntryName } from '../notes/entry-names';
import { systemClock, type Clock } from '../platform/clock';
import { VaultFileNotFoundError, VaultPathTakenError } from '../storage/errors';
import type { RecordStore } from '../storage/record-store';
import { appSetting, syncItem, vaultFile } from '../storage/schema';
import { isVaultPath, parentFolders } from '../storage/vault-path';
import type { VaultStore } from '../storage/vault-store';
import type { RevisionRejection } from './revision-check';

/**
 * Why an item's upload is refused, which it keeps until it uploads (UC-15 AF-04, AF-05, AF-09, AF-10), a payment
 * overdue among them (FR-BL-15).
 */
export type UploadFailure =
  'quota-exceeded' | 'item-too-large' | 'subscription-required' | 'payment-overdue' | 'agent-refused' | 'key-unknown';

/**
 * Why a downloaded revision was not applied: rejected (AF-08), a rollback to a revision older than the one held (AF-08),
 * or encrypted with a key this device lacks.
 */
export type DownloadRejection = RevisionRejection | 'rollback' | 'key-unknown' | 'unreadable';

/** An item as this device holds it for sync. */
export interface LocalItem {
  itemId: string;
  kind: string;
  contentKeyId: string;
  name: string;
  body: Uint8Array;
  trashedAt: Date | null;
  /** The remote's revision this copy is based on; null for an item never uploaded. */
  revision: string | null;
  /**
   * The version both sides last had, the three-way merge's base; null for an item never synced. `trashedAt` is when it
   * was in the Trash (UC-50), absent or null when it was not. A drawing's or a file's base keeps only its name, read back
   * with an empty body, and `bodyHash`, the hex BLAKE2b-256 of the body it had (`contentHash`), null when it was kept
   * before the hash was; a base given with its body has none, its hash taken when it is kept.
   */
  base: { name: string; body: Uint8Array; trashedAt?: Date | null; bodyHash?: string | null } | null;
  /** Whether a change waits to upload. */
  pending: boolean;
  /**
   * Whether the change waiting to upload brought the item back out of another device's Trash, this device's change
   * winning over its deletion (FR-SY-27): the upload says so, and a restoring (UC-51) is never this. Absent: it did not.
   */
  overruledDeletion?: boolean;
  /**
   * Whether the item waits to be deleted permanently (UC-52): out of the Trash's list, the deletion sent once the
   * remote holds it in the Trash, and the item removed here once it is deleted there. Absent: it does not.
   */
  deleting?: boolean;
  /** When it last changed on this device: saved here, or a download applied. */
  changedAt: Date;
  /**
   * When its content or name last changed, on whichever device changed it (UC-38): set by the change made here, and
   * otherwise the time its revision carries, kept through merges and re-encryption, so it is the same on every device.
   * Absent when unknown: a revision written before change times travelled.
   */
  revisedAt?: Date;
  rejection: DownloadRejection | null;
  failure: UploadFailure | null;
}

/** What sync's state needs of an item: everything but its body, which may be a file to read. */
export interface LocalItemState {
  itemId: string;
  kind: string;
  name: string;
  /** The remote's revision this device last synced; null for an item never uploaded. */
  revision: string | null;
  pending: boolean;
  rejection: DownloadRejection | null;
  failure: UploadFailure | null;
}

/** The device's sync records: its items and the change feed's cursor (UC-15 AF-02, AF-03). */
export interface SyncItems {
  get(itemId: string): Promise<LocalItem | null>;
  /** Every item, the earliest changed first. */
  all(): Promise<LocalItem[]>;
  /** The items of `kind`, in the Trash or out of it, the earliest changed first: a kind of record. */
  ofKind(kind: string): Promise<LocalItem[]>;
  /** Every item's state, without reading its body, the earliest changed first. */
  states(): Promise<LocalItemState[]>;
  /** The items whose change waits to upload, the earliest changed first. */
  pending(): Promise<LocalItem[]>;
  countPending(): Promise<number>;
  put(item: LocalItem): Promise<void>;
  /**
   * Forgets the item for good, deleted permanently (UC-52): its record, and its file, in the vault folder or in the
   * Trash area. Nothing happens when there is no such item.
   */
  remove(itemId: string): Promise<void>;
  /** The last change feed cursor applied; null before the first sync. */
  cursor(): Promise<string | null>;
  saveCursor(cursor: string): Promise<void>;
  /** Forgets the cursor: the next sync reads the feed from the start, of another remote (UC-55). */
  clearCursor(): Promise<void>;
  /** Forgets every item and the cursor: signing out leaves nothing of the vault's sync behind. */
  clear(): Promise<void>;
}

const CURSOR_KEY = 'sync.cursor';

/** The kinds whose body is a file of the vault folder: notes (UC-18), attachments (UC-23) and drawings (UC-26). */
export const VAULT_FILE_KINDS: ReadonlySet<string> = new Set(['note', ATTACHMENT_KIND, DRAWING_KIND]);

/**
 * The kinds whose merge base keeps only its name (the System Requirements Document's §4.15: the merge base is for
 * notes): a file merges by keeping both versions (UC-16 AF-01), never by its bytes, so a second copy of them, perhaps
 * of many megabytes, would only weigh on the database.
 */
export const NAME_ONLY_BASE_KINDS: ReadonlySet<string> = new Set([ATTACHMENT_KIND, DRAWING_KIND]);

/**
 * The kind of a folder the User made (UC-20): an item named by the folder's path, with no body, so that an empty folder
 * exists on every device. Folders that only hold files are no items: they exist while a file is in them.
 */
export const FOLDER_KIND = 'folder';

/** Where an item stands, without its body: its kind, its name and whether it is in the Trash. */
export interface ItemSummary {
  itemId: string;
  kind: string;
  name: string;
  trashedAt: Date | null;
}

/** A folder of the vault that is an item: one the User made, which stays while empty (UC-20). */
export interface FolderItem {
  itemId: string;
  path: string;
}

/** A file of the vault folder that is an item, as the index last recorded it (UC-17). */
export interface IndexEntry {
  path: string;
  itemId: string;
  /** When it was last written or seen, as the vault folder reported it, in milliseconds. */
  modifiedAt: number;
  /** Its size then, in bytes; null when not recorded (an entry from before UC-17). */
  size: number | null;
  /** The hex BLAKE2b-256 of its bytes (`contentHash`). */
  hash: string;
}

/** The prefix of a file being renamed only in case, which goes through a name of its own first. */
const TEMPORARY_PREFIX = '.mosaic-tmp-';

type Row = typeof syncItem.$inferSelect;

function stateOf(row: Row): LocalItemState {
  return {
    itemId: row.itemId,
    kind: row.kind,
    name: row.name,
    revision: row.revision,
    pending: row.pending === 1,
    rejection: row.rejection as DownloadRejection | null,
    failure: row.failure as UploadFailure | null,
  };
}

function baseOf(row: Row): LocalItem['base'] {
  if (row.baseName === null || row.baseBody === null) {
    return null;
  }
  const base = {
    name: row.baseName,
    body: fromBase64(row.baseBody),
    ...(NAME_ONLY_BASE_KINDS.has(row.kind) ? { bodyHash: row.baseHash } : {}),
  };
  return row.baseTrashedAt === null ? base : { ...base, trashedAt: new Date(row.baseTrashedAt) };
}

function fromRow(row: Row, body: Uint8Array): LocalItem {
  return {
    itemId: row.itemId,
    kind: row.kind,
    contentKeyId: row.contentKeyId,
    name: row.name,
    body,
    trashedAt: row.trashedAt === null ? null : new Date(row.trashedAt),
    revision: row.revision,
    base: baseOf(row),
    pending: row.pending === 1,
    ...(row.overruledDeletion === 1 ? { overruledDeletion: true } : {}),
    ...(row.deleting === 1 ? { deleting: true } : {}),
    changedAt: new Date(row.changedAt),
    ...(row.revisedAt === null ? {} : { revisedAt: new Date(row.revisedAt) }),
    rejection: row.rejection as DownloadRejection | null,
    failure: row.failure as UploadFailure | null,
  };
}

/**
 * The item's row; `filed` when its body is a file, of the vault folder or of the Trash area, rather than in the row.
 * `baseHash` is the hash of a drawing's or a file's merge base body.
 */
function toRow(item: LocalItem, filed: boolean, baseHash: string | null): Row {
  return {
    itemId: item.itemId,
    kind: item.kind,
    contentKeyId: item.contentKeyId,
    name: item.name,
    body: filed ? null : toBase64(item.body),
    trashedAt: item.trashedAt === null ? null : item.trashedAt.getTime(),
    revision: item.revision,
    baseName: item.base?.name ?? null,
    baseBody: item.base === null ? null : NAME_ONLY_BASE_KINDS.has(item.kind) ? '' : toBase64(item.base.body),
    baseTrashedAt: item.base?.trashedAt?.getTime() ?? null,
    baseHash,
    pending: item.pending ? 1 : 0,
    overruledDeletion: item.overruledDeletion === true ? 1 : 0,
    deleting: item.deleting === true ? 1 : 0,
    changedAt: item.changedAt.getTime(),
    revisedAt: item.revisedAt?.getTime() ?? null,
    rejection: item.rejection,
    failure: item.failure,
  };
}

/**
 * The hex BLAKE2b-256 of a file's bytes, which the index keeps to find changes other apps make (UC-17), and a drawing's
 * or a file's merge base keeps to tell a change of its body (UC-52).
 */
export async function contentHash(content: Uint8Array): Promise<string> {
  const sodium = await loadSodium();
  // Copied into this realm's Uint8Array: libsodium refuses another realm's, which a web view's or a test DOM's may be.
  return toHex(sodium.crypto_generichash(32, Uint8Array.from(content), null));
}

/**
 * The hash a drawing's or a file's merge base keeps of its body: the one it was read with, else its body's; null for
 * other kinds and items never synced.
 */
async function baseHashOf(item: LocalItem): Promise<string | null> {
  if (item.base === null || !NAME_ONLY_BASE_KINDS.has(item.kind)) {
    return null;
  }
  return item.base.bodyHash === undefined ? contentHash(item.base.body) : item.base.bodyHash;
}

/** The bytes of the file at `path` in `store`; null when there is none. */
async function readOrNull(store: VaultStore, path: string): Promise<Uint8Array | null> {
  try {
    return await store.read(path);
  } catch (error) {
    if (error instanceof VaultFileNotFoundError) {
      return null;
    }
    throw error;
  }
}

/** `path` with ` <n>` before its extension: `Notes/Idea.md` → `Notes/Idea 2.md`. */
function numbered(path: string, n: number): string {
  const slash = path.lastIndexOf('/');
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `${path.slice(0, slash + 1)}${stem} ${String(n)}${extension}`;
}

function folderOf(path: string): string | undefined {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? undefined : path.slice(0, slash);
}

/** The paths of the files directly in `folder` (the root when undefined) among `entries` of it. */
function namesIn(folder: string | undefined, paths: readonly string[]): string[] {
  const prefix = folder === undefined ? '' : `${folder}/`;
  return paths.filter((path) => !path.slice(prefix.length).includes('/'));
}

export interface RecordStoreSyncItemsOptions {
  /** The vault folder, where notes' bodies are files (UC-18). */
  vault: VaultStore;
  /**
   * The device's Trash area (UC-50): a folder of the app's own, outside the vault folder, where the file of a note, a
   * drawing or an attachment in the Trash is kept under its item's identifier, so that other apps and the note index
   * never see it, and restoring it (UC-51) finds its last content. Without one, such a file's body is kept in the
   * database instead.
   */
  trash?: VaultStore;
  /**
   * What clearing does with the notes' files: keeps them (the installed apps and the CLI, whose vault folder is the
   * User's, FR-DV-04), or deletes them (the browser, whose copy of the vault goes with the session).
   */
  onClear?: 'keep-files' | 'delete-files';
  clock?: Clock;
}

/**
 * The sync records in the device's SQLite (Technology Stack Document §4), with notes' bodies as files of the vault folder
 * (UC-18, the System Requirements Document's §4.15): an item's state, merge base and, for other kinds, its body stay in
 * SQLite; a note's body is the Markdown file at its name, a path in the vault, indexed in `vault_file`. A note, a drawing
 * or an attachment in the Trash leaves the vault folder for the device's Trash area (UC-50), a folder of the app's own
 * where its file is kept under its item's identifier, its record keeping its name (where it was) and when it was put
 * there; one whose name the vault folder cannot hold stays in the database, so nothing sync holds is lost.
 *
 * The vault folder holds one file per path, compared without case (FR-NO-17): when another device's note arrives at a
 * path a note of this device holds, the one with the greater identifier takes the next free numbered name and the
 * rename waits to upload, so every device settles on the same names; a file there that is no item's, from another app,
 * is taken when it holds the same content and moved aside to a numbered name otherwise.
 *
 * The first use moves the bodies of notes an earlier version kept in SQLite to their files, and those of files in the Trash
 * to the Trash area; it also finishes a trashing a stop left part way and removes what the Trash area holds for no item
 * in the Trash.
 */
export class RecordStoreSyncItems implements SyncItems {
  private readonly vault: VaultStore;
  private readonly trash: VaultStore | undefined;
  private readonly clock: Clock;
  private settling: Promise<void> | undefined;

  constructor(
    private readonly store: RecordStore,
    private readonly options: RecordStoreSyncItemsOptions,
  ) {
    this.vault = options.vault;
    this.trash = options.trash;
    this.clock = options.clock ?? systemClock;
  }

  async get(itemId: string): Promise<LocalItem | null> {
    await this.settled();
    const row = await this.row(itemId);
    return row === undefined ? null : this.itemOf(row);
  }

  async all(): Promise<LocalItem[]> {
    await this.settled();
    const rows = await this.store.db.select().from(syncItem).orderBy(asc(syncItem.changedAt), asc(syncItem.itemId));
    return Promise.all(rows.map((row) => this.itemOf(row)));
  }

  async states(): Promise<LocalItemState[]> {
    await this.settled();
    const rows = await this.store.db.select().from(syncItem).orderBy(asc(syncItem.changedAt), asc(syncItem.itemId));
    return rows.map(stateOf);
  }

  /**
   * The waiting changes, but for a file whose bytes are gone (another app removed it) and whose merge base keeps none:
   * it waits, rather than upload an empty file over every device's copy.
   */
  async pending(): Promise<LocalItem[]> {
    await this.settled();
    const rows = await this.store.db
      .select()
      .from(syncItem)
      .where(eq(syncItem.pending, 1))
      .orderBy(asc(syncItem.changedAt), asc(syncItem.itemId));
    const read = await Promise.all(rows.map((row) => this.read(row)));
    return read
      .filter(({ item, missing }) => !(missing && NAME_ONLY_BASE_KINDS.has(item.kind)))
      .map(({ item }) => item);
  }

  async countPending(): Promise<number> {
    return (await this.states()).filter((state) => state.pending).length;
  }

  async put(item: LocalItem): Promise<void> {
    await this.settled();
    await this.store1(item);
  }

  /**
   * Removes the item deleted permanently (UC-52): its file leaves the vault folder and the index, the folders it emptied
   * going too, or the Trash area; then its record goes. A stop part way leaves the record, and the next removal ends it.
   */
  async remove(itemId: string): Promise<void> {
    await this.settled();
    const row = await this.row(itemId);
    if (row === undefined) {
      return;
    }
    const index = await this.indexed(itemId);
    if (index !== undefined) {
      await this.unplace(itemId);
      await this.pruneAfter(index.path);
    }
    await this.trash?.delete(itemId);
    await this.store.db.delete(syncItem).where(eq(syncItem.itemId, itemId));
    if (row.kind === FOLDER_KIND && row.trashedAt === null && isVaultPath(row.name)) {
      await this.prune(row.name);
    }
  }

  /** The item whose file is at `path`, compared without case; null when no item's is. */
  async itemAt(path: string): Promise<string | null> {
    await this.settled();
    const rows = await this.store.db.select().from(vaultFile);
    return rows.find((row) => sameEntryName(row.path, path))?.itemId ?? null;
  }

  /** The items of `kind`, in the Trash or out of it, bodies and all, the earliest changed first: a kind of record. */
  async ofKind(kind: string): Promise<LocalItem[]> {
    await this.settled();
    const rows = await this.store.db
      .select()
      .from(syncItem)
      .where(eq(syncItem.kind, kind))
      .orderBy(asc(syncItem.changedAt), asc(syncItem.itemId));
    return Promise.all(rows.map((row) => this.itemOf(row)));
  }

  /** Where the item `itemId` stands, its file left unread; null when this device holds no such item. */
  async summary(itemId: string): Promise<ItemSummary | null> {
    await this.settled();
    const row = (
      await this.store.db
        .select({ itemId: syncItem.itemId, kind: syncItem.kind, name: syncItem.name, trashedAt: syncItem.trashedAt })
        .from(syncItem)
        .where(eq(syncItem.itemId, itemId))
        .limit(1)
    )[0];
    return row === undefined ? null : { ...row, trashedAt: row.trashedAt === null ? null : new Date(row.trashedAt) };
  }

  /**
   * Every item in the Trash, its file left unread: what the Trash lists (UC-51 step 1, FR-TR-02), the latest deleted
   * first, then by name. An item waiting to be deleted permanently (UC-52) is no longer listed.
   */
  async trashed(): Promise<ItemSummary[]> {
    await this.settled();
    const rows = await this.store.db
      .select({ itemId: syncItem.itemId, kind: syncItem.kind, name: syncItem.name, trashedAt: syncItem.trashedAt })
      .from(syncItem)
      .where(and(isNotNull(syncItem.trashedAt), eq(syncItem.deleting, 0)))
      .orderBy(desc(syncItem.trashedAt), asc(syncItem.name), asc(syncItem.itemId));
    return rows.map((row) => ({ ...row, trashedAt: new Date(row.trashedAt ?? 0) }));
  }

  /** Every file of the vault folder that is an item, by its path: the index, read once (UC-20). */
  async files(): Promise<{ path: string; itemId: string }[]> {
    await this.settled();
    return this.store.db.select({ path: vaultFile.path, itemId: vaultFile.itemId }).from(vaultFile);
  }

  /**
   * The vault folder's files that are items, each with when it last changed (UC-38): the change time its revisions
   * carry, the same on every device, or, for one whose revision carried none, when it last changed on this device.
   */
  async fileChanges(): Promise<{ path: string; itemId: string; changedAt: Date }[]> {
    await this.settled();
    const rows = await this.store.db
      .select({
        path: vaultFile.path,
        itemId: vaultFile.itemId,
        changedAt: syncItem.changedAt,
        revisedAt: syncItem.revisedAt,
      })
      .from(vaultFile)
      .innerJoin(syncItem, eq(syncItem.itemId, vaultFile.itemId));
    return rows.map(({ path, itemId, changedAt, revisedAt }) => ({
      path,
      itemId,
      changedAt: new Date(revisedAt ?? changedAt),
    }));
  }

  /**
   * The index as a scan compares it with the vault folder (UC-17): each file that is an item, with the size, change time
   * and hash it was last written or seen with.
   */
  async indexEntries(): Promise<IndexEntry[]> {
    await this.settled();
    const rows = await this.store.db.select().from(vaultFile);
    return rows.map((row) => ({
      path: row.path,
      itemId: row.itemId,
      modifiedAt: row.modifiedAt,
      size: row.size,
      hash: row.hash,
    }));
  }

  /**
   * The notes, drawings and attachments out of the Trash that no file of the index holds (UC-17 AF-01): kept in the
   * database, since their file could not be placed, or with an index lost; a file found at their name is theirs.
   */
  async unplaced(): Promise<ItemSummary[]> {
    await this.settled();
    const placed = new Set(
      (await this.store.db.select({ itemId: vaultFile.itemId }).from(vaultFile)).map((row) => row.itemId),
    );
    const rows = await this.store.db
      .select({ itemId: syncItem.itemId, kind: syncItem.kind, name: syncItem.name, trashedAt: syncItem.trashedAt })
      .from(syncItem)
      .where(inArray(syncItem.kind, [...VAULT_FILE_KINDS]));
    return rows
      .filter((row) => row.trashedAt === null && !placed.has(row.itemId))
      .map(({ itemId, kind, name }) => ({ itemId, kind, name, trashedAt: null }));
  }

  /**
   * Records that the item's file is at `path` with these size, change time and hash, as a scan found it (UC-17): a file
   * whose bytes are unchanged (only touched), or one whose change is about to be saved, which then writes nothing.
   */
  async recordSeen(
    itemId: string,
    path: string,
    seen: { size: number; modifiedAt: Date },
    hash: string,
  ): Promise<void> {
    await this.settled();
    await this.store.db.delete(vaultFile).where(eq(vaultFile.itemId, itemId));
    await this.store.db
      .insert(vaultFile)
      .values({ path, itemId, modifiedAt: seen.modifiedAt.getTime(), size: seen.size, hash });
  }

  /** The folders that are items, out of the Trash, by path (UC-20). */
  async folders(): Promise<FolderItem[]> {
    await this.settled();
    return this.folderItems();
  }

  private async folderItems(): Promise<FolderItem[]> {
    const rows = await this.store.db
      .select({ itemId: syncItem.itemId, path: syncItem.name, trashedAt: syncItem.trashedAt })
      .from(syncItem)
      .where(eq(syncItem.kind, FOLDER_KIND));
    return rows
      .filter((row) => row.trashedAt === null)
      .map(({ itemId, path }) => ({ itemId, path }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  async cursor(): Promise<string | null> {
    const rows = await this.store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, CURSOR_KEY))
      .limit(1);
    return rows[0]?.value ?? null;
  }

  async saveCursor(cursor: string): Promise<void> {
    await this.store.db
      .insert(appSetting)
      .values({ key: CURSOR_KEY, value: cursor })
      .onConflictDoUpdate({ target: appSetting.key, set: { value: cursor } });
  }

  async clearCursor(): Promise<void> {
    await this.store.db.delete(appSetting).where(eq(appSetting.key, CURSOR_KEY));
  }

  async clear(): Promise<void> {
    if (this.options.onClear === 'delete-files') {
      for (const { path } of await this.store.db.select().from(vaultFile)) {
        await this.vault.delete(path);
      }
    }
    // The Trash area is the app's own, never the User's folder: it goes with the records that name its files.
    for (const { path } of (await this.trash?.list()) ?? []) {
      await this.trash?.delete(path);
    }
    await this.store.db.delete(vaultFile);
    await this.store.db.delete(syncItem);
    await this.store.db.delete(appSetting).where(eq(appSetting.key, CURSOR_KEY));
  }

  /**
   * Moves, once, the bodies of notes an earlier version kept in SQLite to their files, and those of files in the Trash to
   * the Trash area; finishes a trashing stopped before the file left the vault folder; and removes the Trash area's
   * files no item in the Trash holds (a restoring stopped before it removed its copy).
   */
  private settled(): Promise<void> {
    this.settling ??= (async () => {
      const rows = await this.store.db
        .select()
        .from(syncItem)
        .where(and(inArray(syncItem.kind, [...VAULT_FILE_KINDS]), isNotNull(syncItem.body)));
      for (const row of rows) {
        const item = await this.itemOf(row);
        if (this.belongsInVault(item) || this.inTrashArea(item)) {
          await this.store1(item);
        }
      }
      await this.settleTrash();
    })().catch((error: unknown) => {
      this.settling = undefined;
      throw error;
    });
    return this.settling;
  }

  /** The Trash area's half of settling: trashings finished, and files no item in the Trash holds removed. */
  private async settleTrash(): Promise<void> {
    const trash = this.trash;
    if (trash === undefined) {
      return;
    }
    const trashed = (
      await this.store.db
        .select()
        .from(syncItem)
        .where(and(inArray(syncItem.kind, [...VAULT_FILE_KINDS]), isNotNull(syncItem.trashedAt)))
    ).filter((row) => row.body === null);
    for (const row of trashed) {
      if ((await this.indexed(row.itemId)) !== undefined) {
        await this.store1(await this.itemOf(row));
      }
    }
    const held = new Set(trashed.map((row) => row.itemId));
    for (const { path } of await trash.list()) {
      if (!held.has(path)) {
        await trash.delete(path);
      }
    }
  }

  private async row(itemId: string): Promise<Row | undefined> {
    return (await this.store.db.select().from(syncItem).where(eq(syncItem.itemId, itemId)).limit(1))[0];
  }

  private async indexed(itemId: string) {
    return (await this.store.db.select().from(vaultFile).where(eq(vaultFile.itemId, itemId)).limit(1))[0];
  }

  /** The item of a row, its body read from its file when it is one; a file gone missing reads as the merge base. */
  private async itemOf(row: Row): Promise<LocalItem> {
    return (await this.read(row)).item;
  }

  /** The item of a row, and whether its file is gone. */
  private async read(row: Row): Promise<{ item: LocalItem; missing: boolean }> {
    if (row.body !== null) {
      return { item: fromRow(row, fromBase64(row.body)), missing: false };
    }
    if (this.trash !== undefined && row.trashedAt !== null && VAULT_FILE_KINDS.has(row.kind)) {
      const kept = await readOrNull(this.trash, row.itemId);
      if (kept !== null) {
        return { item: fromRow(row, kept), missing: false };
      }
    }
    const index = await this.indexed(row.itemId);
    // A rename stopped after the file moved and before the index followed finds it at the item's name.
    const paths = index === undefined ? [] : index.path === row.name ? [index.path] : [index.path, row.name];
    for (const path of paths) {
      const read = await readOrNull(this.vault, path);
      if (read !== null) {
        return { item: fromRow(row, read), missing: false };
      }
    }
    // Another app removed the file; picking that up as a deletion is UC-17's.
    return { item: fromRow(row, row.baseBody === null ? new Uint8Array() : fromBase64(row.baseBody)), missing: true };
  }

  private belongsInVault(item: LocalItem): boolean {
    return VAULT_FILE_KINDS.has(item.kind) && item.trashedAt === null && isVaultPath(item.name);
  }

  /** Whether the item's body is a file of the Trash area: a note's, a drawing's or an attachment's, in the Trash. */
  private inTrashArea(item: Pick<LocalItem, 'kind' | 'trashedAt'>): boolean {
    return this.trash !== undefined && VAULT_FILE_KINDS.has(item.kind) && item.trashedAt !== null;
  }

  /**
   * Keeps `item`: its body in its file when it belongs in the vault folder and the folder can hold it, in the Trash area
   * when it is a file in the Trash, else in SQLite.
   */
  private async store1(item: LocalItem): Promise<void> {
    if (item.kind === FOLDER_KIND) {
      await this.storeFolder(item);
      return;
    }
    if (this.trash !== undefined && this.inTrashArea(item)) {
      await this.toTrash(this.trash, item);
      return;
    }
    const wasTrashed =
      this.trash !== undefined && VAULT_FILE_KINDS.has(item.kind) ? await this.inTrashNow(item) : false;
    await this.storeOut(item);
    if (wasTrashed) {
      // Out of the Trash (UC-51): its copy there goes once the item is kept elsewhere.
      await this.trash?.delete(item.itemId);
    }
  }

  /** Whether the item's record says its body is a file of the Trash area now. */
  private async inTrashNow(item: LocalItem): Promise<boolean> {
    const row = await this.row(item.itemId);
    return row?.body === null && row.trashedAt !== null;
  }

  private async storeOut(item: LocalItem): Promise<void> {
    if (this.belongsInVault(item)) {
      try {
        const placed = await this.place(item);
        await this.saveRow(placed, true);
        return;
      } catch (error) {
        if (!(error instanceof VaultPathTakenError)) {
          throw error;
        }
      }
    }
    await this.unplace(item.itemId);
    await this.saveRow(item, false);
  }

  /**
   * Puts a file in the Trash area (UC-50 step 2): its bytes are written there under its item first, then its record says
   * so, then it leaves the vault folder and the index, and the folders it emptied go; a stop at any point leaves it where
   * the record says, and the next first use finishes it. Bytes already there are not written again.
   */
  private async toTrash(trash: VaultStore, item: LocalItem): Promise<void> {
    const kept = await trash.stat(item.itemId);
    if (kept?.size !== item.body.length || !sameBytes(await trash.read(item.itemId), item.body)) {
      await trash.write(item.itemId, item.body);
    }
    await this.saveRow(item, true);
    const index = await this.indexed(item.itemId);
    if (index !== undefined) {
      await this.unplace(item.itemId);
      await this.pruneAfter(index.path);
    }
  }

  /** Keeps a folder item, making its folder when it is out of the Trash, and removing its old one when emptied. */
  private async storeFolder(item: LocalItem): Promise<void> {
    const previous = await this.row(item.itemId);
    await this.saveRow(item, false);
    if (item.trashedAt !== null && isVaultPath(item.name)) {
      // In the Trash (UC-50 AF-01): its folder goes once nothing is in it.
      await this.prune(item.name);
    }
    if (item.trashedAt === null && isVaultPath(item.name)) {
      try {
        await this.vault.makeFolder(item.name);
      } catch (error) {
        // A file stands where the folder goes: the folder is still listed, and made once the file is gone.
        if (!(error instanceof VaultPathTakenError)) {
          throw error;
        }
      }
    }
    if (previous !== undefined && previous.name !== item.name && isVaultPath(previous.name)) {
      await this.prune(previous.name);
    }
  }

  /**
   * Removes `folder` and the folders holding it, the deepest first, while they hold no file and are no folder item's:
   * after a file or a folder moved out of them, so a folder lives on disk as it does in the file tree.
   */
  private async prune(folder: string): Promise<void> {
    const kept = (await this.folderItems()).map((each) => each.path);
    for (const path of [...parentFolders(folder), folder].reverse()) {
      if (kept.some((each) => sameEntryName(each, path)) || !(await this.vault.removeFolder(path))) {
        return;
      }
    }
  }

  private async saveRow(item: LocalItem, inVault: boolean): Promise<void> {
    const row = toRow(item, inVault, await baseHashOf(item));
    await this.store.db.insert(syncItem).values(row).onConflictDoUpdate({ target: syncItem.itemId, set: row });
  }

  /** Removes the item's file and its entry in the index, when it has them. */
  private async unplace(itemId: string): Promise<void> {
    const index = await this.indexed(itemId);
    if (index !== undefined) {
      await this.vault.delete(index.path);
      await this.store.db.delete(vaultFile).where(eq(vaultFile.itemId, itemId));
    }
  }

  /**
   * Writes the item's file at its name, making room there first; answers the item as kept, renamed if it yielded. A
   * rename (UC-20) moves the file rather than writing it again: the record takes the new name first, so a stop at any
   * point leaves the file where the record or the index says, and the next put finishes the move.
   */
  private async place(item: LocalItem): Promise<LocalItem> {
    let index = await this.indexed(item.itemId);
    const hash = await contentHash(item.body);
    if (index?.path === item.name && index.hash === hash && (await this.vault.stat(index.path)) !== null) {
      return item;
    }
    if (index !== undefined && index.path !== item.name && (await this.adopted(index.path, item.name))) {
      index = await this.reindex(item.itemId, item.name);
    }
    const placed = index?.path === item.name ? item : await this.makeRoom(item, index?.path ?? null);
    if (index !== undefined && index.path !== placed.name && (await this.vault.stat(index.path)) !== null) {
      await this.renameFile(placed, index.path);
      index = await this.indexed(item.itemId);
    }
    const current = index?.path === placed.name ? await this.statHash(index.path) : null;
    if (current !== hash) {
      await this.vault.write(placed.name, placed.body);
    }
    if (index !== undefined && index.path !== placed.name) {
      await this.vault.delete(index.path);
      await this.pruneAfter(index.path);
    }
    await this.index(placed.itemId, placed.name, hash);
    return placed;
  }

  /** Whether the file at `to` is the item's own, moved there by a rename that stopped before the index followed. */
  private async adopted(from: string, to: string): Promise<boolean> {
    if ((await this.vault.stat(from)) !== null || (await this.vault.stat(to)) === null) {
      return false;
    }
    return (await this.store.db.select().from(vaultFile).where(eq(vaultFile.path, to)).limit(1)).length === 0;
  }

  /** Points the item's index entry at `path`, hashing the file there. */
  private async reindex(itemId: string, path: string) {
    await this.index(itemId, path, await contentHash(await this.vault.read(path)));
    return this.indexed(itemId);
  }

  /** The hash of the file at `path`, when the index says it is unchanged there; null when it is gone. */
  private async statHash(path: string): Promise<string | null> {
    const index = (await this.store.db.select().from(vaultFile).where(eq(vaultFile.path, path)).limit(1))[0];
    return index !== undefined && (await this.vault.stat(path)) !== null ? index.hash : null;
  }

  /** Moves the item's file from `from` to its new name, the record and the index following (UC-20). */
  private async renameFile(item: LocalItem, from: string): Promise<void> {
    const row = await this.row(item.itemId);
    if (row !== undefined) {
      await this.store.db
        .update(syncItem)
        .set({
          name: item.name,
          ...(item.pending ? { pending: 1, changedAt: item.changedAt.getTime() } : {}),
        })
        .where(eq(syncItem.itemId, item.itemId));
    }
    if (sameEntryName(from, item.name)) {
      // Only the case changes: on a disk that ignores case, the new name is the old file, so it goes by another first.
      const folder = folderOf(from);
      const name = `${TEMPORARY_PREFIX}${toHex(globalThis.crypto.getRandomValues(new Uint8Array(8)))}`;
      const temporary = folder === undefined ? name : `${folder}/${name}`;
      await this.vault.move(from, temporary);
      await this.vault.move(temporary, item.name);
    } else {
      await this.vault.move(from, item.name);
    }
    const index = await this.indexed(item.itemId);
    await this.index(item.itemId, item.name, index?.hash ?? (await contentHash(await this.vault.read(item.name))));
    await this.pruneAfter(from);
  }

  /** Removes the folders a file left at `path` emptied. */
  private async pruneAfter(path: string): Promise<void> {
    const folder = folderOf(path);
    if (folder !== undefined) {
      await this.prune(folder);
    }
  }

  private async index(itemId: string, path: string, hash: string): Promise<void> {
    const entry = await this.vault.stat(path);
    const modifiedAt = entry?.modifiedAt.getTime() ?? this.clock.now().getTime();
    await this.store.db.delete(vaultFile).where(eq(vaultFile.itemId, itemId));
    await this.store.db.insert(vaultFile).values({ path, itemId, modifiedAt, hash, size: entry?.size ?? null });
  }

  /**
   * Frees the item's path of whatever else stands there, compared without case: another item's file (the greater
   * identifier yields) or a file no item holds (taken when it holds the same bytes, else moved aside).
   */
  private async makeRoom(item: LocalItem, ownPath: string | null): Promise<LocalItem> {
    const folder = folderOf(item.name);
    const paths = namesIn(
      folder,
      (await this.vault.list(folder)).map((entry) => entry.path),
    );
    const occupied = paths.find((path) => path !== ownPath && sameEntryName(path, item.name));
    if (occupied === undefined) {
      return item;
    }
    const taken = [...paths, item.name];
    const owner = (await this.store.db.select().from(vaultFile).where(eq(vaultFile.path, occupied)).limit(1))[0];
    if (owner === undefined) {
      if (sameBytes(await this.vault.read(occupied), item.body)) {
        await this.vault.delete(occupied);
      } else {
        await this.vault.move(occupied, this.freePath(occupied, taken));
      }
      return item;
    }
    if (item.itemId.toLowerCase() > owner.itemId.toLowerCase()) {
      const name = this.freePath(item.name, taken);
      return { ...item, name, pending: true, changedAt: this.clock.now() };
    }
    await this.yieldPath(owner.itemId, occupied, this.freePath(occupied, taken));
    return item;
  }

  /** Moves another item's file to `to`, renaming the item so the rename uploads. */
  private async yieldPath(itemId: string, from: string, to: string): Promise<void> {
    await this.vault.move(from, to);
    const index = await this.indexed(itemId);
    await this.index(itemId, to, index?.hash ?? (await contentHash(await this.vault.read(to))));
    await this.store.db
      .update(syncItem)
      .set({ name: to, pending: 1, changedAt: this.clock.now().getTime() })
      .where(eq(syncItem.itemId, itemId));
  }

  /** The first of `path 1`, `path 2`… that is none of `taken`, compared without case. */
  private freePath(path: string, taken: readonly string[]): string {
    for (let n = 1; ; n += 1) {
      const candidate = numbered(path, n);
      if (!taken.some((other) => sameEntryName(other, candidate))) {
        return candidate;
      }
    }
  }
}
