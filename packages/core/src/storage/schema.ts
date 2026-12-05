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
 * The vault's items as this device holds them for sync (UC-15): each item's kind, name and body in the clear (the
 * device's own copy, like the vault folder's files), its content key, the remote revision it is based on, the version
 * both sides last had (the merge base, FR-SY-04), and whether a change waits to upload (AF-02). Never a key.
 */
export const syncItem = sqliteTable('sync_item', {
  itemId: text('item_id').primaryKey(),
  kind: text('kind').notNull(),
  contentKeyId: text('content_key_id').notNull(),
  name: text('name').notNull(),
  /** The body, in base64: the same text on every platform's SQLite. */
  body: text('body').notNull(),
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
