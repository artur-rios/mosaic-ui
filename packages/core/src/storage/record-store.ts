import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { bundledMigrations, type BundledMigration } from './migrations';
import { applyMigrations, readSchemaVersion, type MigrationReport } from './migrator';
import * as schema from './schema';
import type { SqlExecutor, SqlRow } from './sql-executor';

export type MosaicDatabase = SqliteRemoteDatabase<typeof schema>;

/**
 * The device's records (Technology Stack Document §4, §5): Drizzle over the platform's SQLite. Features query
 * `db`; the app and the CLI call `migrate` once at start, before anything else touches it (IR-13).
 */
export interface RecordStore {
  readonly db: MosaicDatabase;
  /** Applies the migrations the database does not hold yet. */
  migrate(): Promise<MigrationReport>;
  /** How many migrations the database holds. */
  schemaVersion(): Promise<number>;
}

/**
 * A record store over a platform's SQL executor, through Drizzle's `sqlite-proxy` driver: the one place Drizzle
 * meets SQLite, so each platform supplies only the executor.
 */
export function createRecordStore(
  executor: SqlExecutor,
  migrations: readonly BundledMigration[] = bundledMigrations,
): RecordStore {
  const db = drizzle(
    async (sql, params, method) => {
      switch (method) {
        case 'run':
          await executor.run(sql, params);
          return { rows: [] };
        case 'get': {
          // Drizzle reads `rows` as the row itself here, and no row as undefined.
          const row: unknown = await executor.get(sql, params);
          return { rows: row as SqlRow };
        }
        case 'all':
          return { rows: await executor.all(sql, params) };
        case 'values':
          return { rows: await executor.values(sql, params) };
      }
    },
    async (queries) => {
      const results = await executor.batch(queries);
      return results.map((result) => ({ rows: result as SqlRow[] }));
    },
    { schema },
  );

  return {
    db,
    migrate: () => applyMigrations(executor, migrations),
    schemaVersion: () => readSchemaVersion(executor),
  };
}
