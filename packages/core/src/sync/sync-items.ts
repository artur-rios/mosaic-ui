import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';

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

/** Why an item's upload is refused, which it keeps until it uploads (UC-15 AF-04, AF-05, AF-09, AF-10). */
export type UploadFailure =
  'quota-exceeded' | 'item-too-large' | 'subscription-required' | 'agent-refused' | 'key-unknown';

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
  /** The version both sides last had, the three-way merge's base; null for an item never synced. */
  base: { name: string; body: Uint8Array } | null;
  /** Whether a change waits to upload. */
  pending: boolean;
  changedAt: Date;
  rejection: DownloadRejection | null;
  failure: UploadFailure | null;
}

/** What sync's state needs of an item: everything but its body, which may be a file to read. */
export interface LocalItemState {
  itemId: string;
  kind: string;
  name: string;
  pending: boolean;
  rejection: DownloadRejection | null;
  failure: UploadFailure | null;
}

/** The device's sync records: its items and the change feed's cursor (UC-15 AF-02, AF-03). */
export interface SyncItems {
  get(itemId: string): Promise<LocalItem | null>;
  /** Every item, the earliest changed first. */
  all(): Promise<LocalItem[]>;
  /** Every item's state, without reading its body, the earliest changed first. */
  states(): Promise<LocalItemState[]>;
  /** The items whose change waits to upload, the earliest changed first. */
  pending(): Promise<LocalItem[]>;
  countPending(): Promise<number>;
  put(item: LocalItem): Promise<void>;
  /** The last change feed cursor applied; null before the first sync. */
  cursor(): Promise<string | null>;
  saveCursor(cursor: string): Promise<void>;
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
const NAME_ONLY_BASE_KINDS: ReadonlySet<string> = new Set([ATTACHMENT_KIND, DRAWING_KIND]);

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

/** The prefix of a file being renamed only in case, which goes through a name of its own first. */
const TEMPORARY_PREFIX = '.mosaic-tmp-';

type Row = typeof syncItem.$inferSelect;

function stateOf(row: Row): LocalItemState {
  return {
    itemId: row.itemId,
    kind: row.kind,
    name: row.name,
    pending: row.pending === 1,
    rejection: row.rejection as DownloadRejection | null,
    failure: row.failure as UploadFailure | null,
  };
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
    base:
      row.baseName === null || row.baseBody === null ? null : { name: row.baseName, body: fromBase64(row.baseBody) },
    pending: row.pending === 1,
    changedAt: new Date(row.changedAt),
    rejection: row.rejection as DownloadRejection | null,
    failure: row.failure as UploadFailure | null,
  };
}

function toRow(item: LocalItem, inVault: boolean): Row {
  return {
    itemId: item.itemId,
    kind: item.kind,
    contentKeyId: item.contentKeyId,
    name: item.name,
    body: inVault ? null : toBase64(item.body),
    trashedAt: item.trashedAt === null ? null : item.trashedAt.getTime(),
    revision: item.revision,
    baseName: item.base?.name ?? null,
    baseBody: item.base === null ? null : NAME_ONLY_BASE_KINDS.has(item.kind) ? '' : toBase64(item.base.body),
    pending: item.pending ? 1 : 0,
    changedAt: item.changedAt.getTime(),
    rejection: item.rejection,
    failure: item.failure,
  };
}

/** The hex BLAKE2b-256 of a file's bytes, which the index keeps to find changes other apps make (UC-17). */
async function fileHash(content: Uint8Array): Promise<string> {
  const sodium = await loadSodium();
  // Copied into this realm's Uint8Array: libsodium refuses another realm's, which a web view's or a test DOM's may be.
  return toHex(sodium.crypto_generichash(32, Uint8Array.from(content), null));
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
   * What clearing does with the notes' files: keeps them (the installed apps and the CLI, whose vault folder is the
   * User's, FR-DV-04), or deletes them (the browser, whose copy of the vault goes with the session).
   */
  onClear?: 'keep-files' | 'delete-files';
  clock?: Clock;
}

/**
 * The sync records in the device's SQLite (Technology Stack Document §4), with notes' bodies as files of the vault folder
 * (UC-18, the System Requirements Document's §4.15): an item's state, merge base and, for other kinds, its body stay in
 * SQLite; a note's body is the Markdown file at its name, a path in the vault, indexed in `vault_file`. A note in the
 * Trash leaves the vault folder for the database (the app's Trash area), and so does one whose name the vault folder
 * cannot hold, so nothing sync holds is lost.
 *
 * The vault folder holds one file per path, compared without case (FR-NO-17): when another device's note arrives at a
 * path a note of this device holds, the one with the greater identifier takes the next free numbered name and the
 * rename waits to upload, so every device settles on the same names; a file there that is no item's, from another app,
 * is taken when it holds the same content and moved aside to a numbered name otherwise.
 *
 * The first use moves the bodies of notes an earlier version kept in SQLite to their files.
 */
export class RecordStoreSyncItems implements SyncItems {
  private readonly vault: VaultStore;
  private readonly clock: Clock;
  private settling: Promise<void> | undefined;

  constructor(
    private readonly store: RecordStore,
    private readonly options: RecordStoreSyncItemsOptions,
  ) {
    this.vault = options.vault;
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

  /** Every file of the vault folder that is an item, by its path: the index, read once (UC-20). */
  async files(): Promise<{ path: string; itemId: string }[]> {
    await this.settled();
    return this.store.db.select({ path: vaultFile.path, itemId: vaultFile.itemId }).from(vaultFile);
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

  async clear(): Promise<void> {
    if (this.options.onClear === 'delete-files') {
      for (const { path } of await this.store.db.select().from(vaultFile)) {
        await this.vault.delete(path);
      }
    }
    await this.store.db.delete(vaultFile);
    await this.store.db.delete(syncItem);
    await this.store.db.delete(appSetting).where(eq(appSetting.key, CURSOR_KEY));
  }

  /** Moves, once, the bodies of notes an earlier version kept in SQLite to their files. */
  private settled(): Promise<void> {
    this.settling ??= (async () => {
      const rows = await this.store.db
        .select()
        .from(syncItem)
        .where(and(inArray(syncItem.kind, [...VAULT_FILE_KINDS]), isNotNull(syncItem.body)));
      for (const row of rows) {
        const item = await this.itemOf(row);
        if (this.belongsInVault(item)) {
          await this.store1(item);
        }
      }
    })().catch((error: unknown) => {
      this.settling = undefined;
      throw error;
    });
    return this.settling;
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
    const index = await this.indexed(row.itemId);
    // A rename stopped after the file moved and before the index followed finds it at the item's name.
    const paths = index === undefined ? [] : index.path === row.name ? [index.path] : [index.path, row.name];
    for (const path of paths) {
      try {
        return { item: fromRow(row, await this.vault.read(path)), missing: false };
      } catch (error) {
        if (!(error instanceof VaultFileNotFoundError)) {
          throw error;
        }
      }
    }
    // Another app removed the file; picking that up as a deletion is UC-17's.
    return { item: fromRow(row, row.baseBody === null ? new Uint8Array() : fromBase64(row.baseBody)), missing: true };
  }

  private belongsInVault(item: LocalItem): boolean {
    return VAULT_FILE_KINDS.has(item.kind) && item.trashedAt === null && isVaultPath(item.name);
  }

  /** Keeps `item`: its body in its file when it belongs in the vault folder and the folder can hold it, else in SQLite. */
  private async store1(item: LocalItem): Promise<void> {
    if (item.kind === FOLDER_KIND) {
      await this.storeFolder(item);
      return;
    }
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

  /** Keeps a folder item, making its folder when it is out of the Trash, and removing its old one when emptied. */
  private async storeFolder(item: LocalItem): Promise<void> {
    const previous = await this.row(item.itemId);
    await this.saveRow(item, false);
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
    const row = toRow(item, inVault);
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
    const hash = await fileHash(item.body);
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
    await this.index(itemId, path, await fileHash(await this.vault.read(path)));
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
    await this.index(item.itemId, item.name, index?.hash ?? (await fileHash(await this.vault.read(item.name))));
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
    const modifiedAt = (await this.vault.stat(path))?.modifiedAt.getTime() ?? this.clock.now().getTime();
    await this.store.db.delete(vaultFile).where(eq(vaultFile.itemId, itemId));
    await this.store.db.insert(vaultFile).values({ path, itemId, modifiedAt, hash });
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
    await this.index(itemId, to, index?.hash ?? (await fileHash(await this.vault.read(to))));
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
