import { asc, eq } from 'drizzle-orm';

import { fromBase64, toBase64 } from '../encoding';
import type { RecordStore } from '../storage/record-store';
import { appSetting, syncItem } from '../storage/schema';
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

/** The device's sync records: its items and the change feed's cursor (UC-15 AF-02, AF-03). */
export interface SyncItems {
  get(itemId: string): Promise<LocalItem | null>;
  /** Every item, the earliest changed first. */
  all(): Promise<LocalItem[]>;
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

type Row = typeof syncItem.$inferSelect;

function fromRow(row: Row): LocalItem {
  return {
    itemId: row.itemId,
    kind: row.kind,
    contentKeyId: row.contentKeyId,
    name: row.name,
    body: fromBase64(row.body),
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

function toRow(item: LocalItem): Row {
  return {
    itemId: item.itemId,
    kind: item.kind,
    contentKeyId: item.contentKeyId,
    name: item.name,
    body: toBase64(item.body),
    trashedAt: item.trashedAt === null ? null : item.trashedAt.getTime(),
    revision: item.revision,
    baseName: item.base?.name ?? null,
    baseBody: item.base === null ? null : toBase64(item.base.body),
    pending: item.pending ? 1 : 0,
    changedAt: item.changedAt.getTime(),
    rejection: item.rejection,
    failure: item.failure,
  };
}

/** The sync records in the device's SQLite (Technology Stack Document §4). */
export class RecordStoreSyncItems implements SyncItems {
  constructor(private readonly store: RecordStore) {}

  async get(itemId: string): Promise<LocalItem | null> {
    const rows = await this.store.db.select().from(syncItem).where(eq(syncItem.itemId, itemId)).limit(1);
    const row = rows[0];
    return row === undefined ? null : fromRow(row);
  }

  async all(): Promise<LocalItem[]> {
    const rows = await this.store.db.select().from(syncItem).orderBy(asc(syncItem.changedAt), asc(syncItem.itemId));
    return rows.map(fromRow);
  }

  async pending(): Promise<LocalItem[]> {
    const rows = await this.store.db
      .select()
      .from(syncItem)
      .where(eq(syncItem.pending, 1))
      .orderBy(asc(syncItem.changedAt), asc(syncItem.itemId));
    return rows.map(fromRow);
  }

  async countPending(): Promise<number> {
    return (await this.pending()).length;
  }

  async put(item: LocalItem): Promise<void> {
    const row = toRow(item);
    await this.store.db.insert(syncItem).values(row).onConflictDoUpdate({ target: syncItem.itemId, set: row });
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
    await this.store.db.delete(syncItem);
    await this.store.db.delete(appSetting).where(eq(appSetting.key, CURSOR_KEY));
  }
}
