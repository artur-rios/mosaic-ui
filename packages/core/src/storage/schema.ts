// The device's database (Technology Stack Document §4): defined here with Drizzle, turned into migrations by
// drizzle-kit (`npm run db:generate --workspace @mosaic/core`), applied at start on every platform.
//
// The entities (projects, work items, the vault index...) arrive with their use cases.
import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
   * (`vault_file`), or, in the Trash, its file in the device's Trash area (UC-50): a note's, a drawing's or an
   * attachment's, unless its name is not a path the vault folder can hold or the device has no Trash area.
   */
  body: text('body'),
  /** When it was put in the Trash, in milliseconds; null outside it. */
  trashedAt: integer('trashed_at'),
  /** The remote's revision this copy is based on; null for an item never uploaded. */
  revision: text('revision'),
  /** The name and body of the version both sides last had; null for an item never synced. */
  baseName: text('base_name'),
  baseBody: text('base_body'),
  /**
   * When the version both sides last had was put in the Trash, in milliseconds; null when it was not (or for an item
   * never synced): a merge takes the Trash time from the side that changed it (UC-50).
   */
  baseTrashedAt: integer('base_trashed_at'),
  /**
   * For a drawing or a file, whose merge base keeps only its name: the hex BLAKE2b-256 of the body both sides last had,
   * so a change of its body here is told from the body it was synced with, in the Trash or out of it (UC-52, FR-SY-27).
   * Null for other kinds, an item never synced, or a base kept before the hash was (migration 0008).
   */
  baseHash: text('base_hash'),
  /**
   * 1 while the change waiting to upload brought the item back out of another device's Trash, its change winning over
   * the deletion (FR-SY-27): its upload says so, and the devices holding it in their Trash say who changed it.
   */
  overruledDeletion: integer('overruled_deletion').notNull().default(0),
  /**
   * 1 while the item waits to be deleted permanently (UC-52 AF-01): it is out of the Trash's list, and the deletion is
   * sent once its Trash change is uploaded; the record, and its file in the Trash area, go once the remote has deleted it.
   */
  deleting: integer('deleting').notNull().default(0),
  /** 1 while a change waits to upload. */
  pending: integer('pending').notNull().default(0),
  /** When it last changed on this device, in milliseconds: when it was saved here, or a download applied. */
  changedAt: integer('changed_at').notNull(),
  /**
   * When its content or name last changed, on whichever device changed it, in milliseconds (UC-38): what its revisions
   * carry, encrypted, so it is the same on every device. Null when unknown: a revision written before it travelled.
   */
  revisedAt: integer('revised_at'),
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
  /** When this device last wrote the file, or last found it changed, as the vault folder reports it, in milliseconds. */
  modifiedAt: integer('modified_at').notNull(),
  hash: text('hash').notNull(),
  /**
   * Its size in bytes, as the vault folder reported it with `modifiedAt` (UC-17): a file of the same size and change time
   * is not read again. Null for an entry kept before the size was (migration 0012), which is hashed once.
   */
  size: integer('size'),
});

/**
 * The vault folder's files the last scan could not read (UC-17 AF-02), by path, with why: skipped, listed in the sync
 * state, and read again at the next scan, which removes the row once the file is read.
 */
export const unreadableFile = sqliteTable('unreadable_file', {
  path: text('path').primaryKey(),
  /** `permission` (the system refused it) or `unknown`. */
  reason: text('reason').notNull(),
  /** When a scan first failed to read it, in milliseconds. */
  failedAt: integer('failed_at').notNull(),
});

/**
 * The links and embeds of the vault's notes (the System Requirements Document's §4.15 NoteLink, UC-21): one row per link,
 * by the note it is in and where it starts, with its target as written and the file it leads to, resolved as Obsidian
 * resolves it (null while no file does, so a note created later finds its backlinks). `target_name` is the name a file
 * must have to change where the link leads: the rows to resolve again when such a file comes, goes or moves.
 */
export const noteLink = sqliteTable(
  'note_link',
  {
    fromPath: text('from_path').notNull(),
    /** Where the link starts in the note's text: orders the links of a note. */
    position: integer('position').notNull(),
    /** The path it is written with, `%XX` decoded in a Markdown link; `''` for one into the note itself. */
    toTarget: text('to_target').notNull(),
    /** `#Heading` or `#^block`, as written; null for the whole file. */
    subpath: text('subpath'),
    /** 1 for an embed (`![[…]]`, `![…](…)`). */
    embed: integer('embed').notNull(),
    targetName: text('target_name').notNull(),
    /** The vault path of the file it leads to; null while it leads nowhere. */
    toPath: text('to_path'),
  },
  (table) => [
    primaryKey({ columns: [table.fromPath, table.position] }),
    index('note_link_to_path').on(table.toPath),
    index('note_link_target_name').on(table.targetName),
  ],
);

/**
 * The vault's files as the link index last read them (UC-21): their size and change time, so that a file changed since,
 * by this device or another app, is read again, and one added or gone changes where links lead.
 */
export const noteLinkFile = sqliteTable('note_link_file', {
  path: text('path').primaryKey(),
  size: integer('size').notNull(),
  modifiedAt: integer('modified_at').notNull(),
});

/**
 * The tags of the vault's notes (the System Requirements Document's §4.15 NoteTag, FR-NO-13): one row per tag of a note,
 * the tag as its key (`tagKey`: without `#`, lowercased in NFC), so the notes with a tag are found ignoring case.
 */
export const noteTag = sqliteTable(
  'note_tag',
  {
    path: text('path').notNull(),
    tag: text('tag').notNull(),
  },
  (table) => [primaryKey({ columns: [table.path, table.tag] }), index('note_tag_tag').on(table.tag)],
);

/**
 * The text of the vault's notes, as the search index reads it (FR-NO-14): its name without `.md`, its folder and its
 * Markdown. The search index itself, `note_search`, is an SQLite FTS5 table over these rows (`content=note_text`), which
 * triggers keep in step; Drizzle does not describe it, so its migration is written by hand (0004_note_search.sql).
 */
export const noteText = sqliteTable('note_text', {
  /** The row's identifier, the search index's rowid. */
  id: integer('id').primaryKey(),
  path: text('path').notNull().unique(),
  title: text('title').notNull(),
  /** The note's folder, `''` at the vault's top: a search finds the notes of a folder by its name. */
  folder: text('folder').notNull(),
  body: text('body').notNull(),
});

/**
 * The projects' content keys made on this device and not yet stored on the remote (UC-28): each wrapped by the vault key,
 * as `PUT /api/keys/{id}` takes it, so a project created offline (NFR-14) syncs once the device is back, its key first.
 * A wrapped key is no secret; the key itself stays in secure storage. Sync removes a row once the remote holds its key.
 */
export const contentKeyUpload = sqliteTable('content_key_upload', {
  keyId: text('key_id').primaryKey(),
  /** `Project`: only a project's key is made on its own. */
  kind: text('kind').notNull(),
  /** The wrapped key, in base64, as the items' bodies are kept. */
  wrappedKey: text('wrapped_key').notNull(),
  /** When it was made, in milliseconds: the keys are stored in that order. */
  createdAt: integer('created_at').notNull(),
});

/**
 * The subscribed calendars' feeds as this device last fetched them (UC-43, the System Requirements Document's §4.13
 * SubscribedEvent): a device-local cache, never synced, one row per subscription. The feed is kept as its iCalendar
 * text, parsed when the calendar is read, so its events are read for each range, never stored one by one; after a
 * failed refresh it stays, marked possibly out of date with the time of the last good refresh (AF-05). Signing out
 * clears it; a subscription gone from the vault takes its row with it at the next refresh.
 */
export const calendarFeed = sqliteTable('calendar_feed', {
  subscriptionId: text('subscription_id').primaryKey(),
  /** The feed's text as last fetched; null while no fetch on this device has succeeded. */
  feed: text('feed'),
  /** When it was last fetched, in milliseconds; null while never. */
  refreshedAt: integer('refreshed_at'),
  /** When the last refresh failed, in milliseconds; null when the last one succeeded. */
  failedAt: integer('failed_at'),
  /** Why it failed: the error's code; null when the last one succeeded. */
  failure: text('failure'),
});

/**
 * The items a move of the vault to another remote uploaded there so far (UC-55 step 3, AF-02): each with its revision
 * on the new remote and the hash of what was uploaded, so an interrupted move resumes at the next start without sending
 * an item again, and the final pass sends again only what changed since. The move takes the rows with it when it ends
 * or is cancelled. No key and no content is in it.
 */
export const moveUpload = sqliteTable('move_upload', {
  itemId: text('item_id').primaryKey(),
  /** The item's revision on the new remote. */
  revision: text('revision').notNull(),
  /** The hex SHA-256 of what was uploaded: its kind, name, body, content key, Trash time and change time. */
  hash: text('hash').notNull(),
});
