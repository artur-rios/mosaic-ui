// The device's database (Technology Stack Document §4): defined here with Drizzle, turned into migrations by
// drizzle-kit (`npm run db:generate --workspace @mosaic/core`), applied at start on every platform.
//
// The entities (projects, work items, the vault index...) arrive with their use cases.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The device's own settings, one value per key: never a secret (those are in secure storage). */
export const appSetting = sqliteTable('app_setting', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/**
 * The vault's items as this device holds them for sync (UC-15, the System Requirements Document's §4.15 SyncState):
 * each item's kind and name in the clear, its body unless it is a file of the vault folder (a note's, UC-18), its
 * content key, the remote revision it is based on, the version both sides last had (the merge base, FR-SY-04), and
 * whether a change waits to upload (AF-02). Never a key.
 */
export const syncItem = sqliteTable('sync_item', {
  itemId: text('item_id').primaryKey(),
  kind: text('kind').notNull(),
  contentKeyId: text('content_key_id').notNull(),
  name: text('name').notNull(),
  /**
   * The body, in base64: the same text on every platform's SQLite. Null while it is the item's file in the vault folder
   * (`vault_file`): a note's, unless the note is in the Trash or its name is not a path the vault folder can hold.
   */
  body: text('body'),
  /** When it was put in the Trash, in milliseconds; null outside it. */
  trashedAt: integer('trashed_at'),
  /** The remote's revision this copy is based on; null for an item never uploaded. */
  revision: text('revision'),
  /** The name and body of the version both sides last had; null for an item never synced. */
  baseName: text('base_name'),
  baseBody: text('base_body'),
  /** 1 while a change waits to upload. */
  pending: integer('pending').notNull().default(0),
  /** When it last changed on this device, in milliseconds. */
  changedAt: integer('changed_at').notNull(),
  /** Why the last revision downloaded for it was rejected (AF-08); null when none was. */
  rejection: text('rejection'),
  /** Why its upload is refused (AF-04, AF-05, AF-09, AF-10); null when it is not. */
  failure: text('failure'),
});

/**
 * The vault index (the System Requirements Document's §4.15 VaultFile): each file of the vault folder that is an item,
 * at its path relative to the vault (case kept), with when it was last written and the hex BLAKE2b-256 of what was
 * written, so that changes other apps make can be found (UC-17).
 */
export const vaultFile = sqliteTable('vault_file', {
  path: text('path').primaryKey(),
  itemId: text('item_id').notNull().unique(),
  /** When this device last wrote the file, as the vault folder reports it, in milliseconds. */
  modifiedAt: integer('modified_at').notNull(),
  hash: text('hash').notNull(),
});
