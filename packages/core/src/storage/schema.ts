// The device's database (Technology Stack Document §4): defined here with Drizzle, turned into migrations by
// drizzle-kit (`npm run db:generate --workspace @mosaic/core`), applied at start on every platform.
//
// The foundation holds one table, so that a real migration exists and is applied everywhere; the entities
// (projects, work items, the vault index, sync state...) arrive with their use cases.
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** The device's own settings, one value per key: never a secret (those are in secure storage). */
export const appSetting = sqliteTable('app_setting', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
