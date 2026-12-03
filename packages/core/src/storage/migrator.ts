import { MigrationFailedError, SchemaTooNewError } from './errors';
import type { BundledMigration } from './migrations';
import type { SqlExecutor, SqlQuery } from './sql-executor';

// Applies the bundled migrations, as `drizzle-orm/sqlite-proxy/migrator` does: the same table, the same record of
// each migration (the SHA-256 of its file and its journal time), the same rule (apply every migration newer than
// the last one recorded). Drizzle's migrator cannot be used itself: it reads the migrations from a folder through
// node:fs, which the web version lacks and the single executable does not carry. Because the records match, a
// database migrated here is one Drizzle's migrator would find up to date, and the other way round.
//
// Every pending migration runs in one batch, so they are all kept or none is.

export const MIGRATIONS_TABLE = '__drizzle_migrations';

export interface MigrationReport {
  /** How many migrations this call applied. */
  applied: number;
  /** How many migrations the database holds now. */
  schemaVersion: number;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** How many migrations the database holds (0 for a new one). */
export async function readSchemaVersion(executor: SqlExecutor): Promise<number> {
  const table = await executor.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [MIGRATIONS_TABLE]);
  if (table === undefined) {
    return 0;
  }
  const row = await executor.get(`SELECT count(*) FROM "${MIGRATIONS_TABLE}"`, []);
  return Number(row?.[0] ?? 0);
}

export async function applyMigrations(
  executor: SqlExecutor,
  migrations: readonly BundledMigration[],
): Promise<MigrationReport> {
  await executor.run(
    `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
    [],
  );
  const last = await executor.get(
    `SELECT id, hash, created_at FROM "${MIGRATIONS_TABLE}" ORDER BY created_at DESC LIMIT 1`,
    [],
  );
  const lastCreatedAt = last === undefined ? undefined : Number(last[2]);
  const newest = Math.max(0, ...migrations.map((migration) => migration.createdAt));
  if (lastCreatedAt !== undefined && lastCreatedAt > newest) {
    throw new SchemaTooNewError();
  }

  const pending = migrations.filter((migration) => lastCreatedAt === undefined || lastCreatedAt < migration.createdAt);
  if (pending.length > 0) {
    const queries: SqlQuery[] = [];
    for (const migration of pending) {
      for (const statement of migration.statements) {
        queries.push({ sql: statement, params: [], method: 'run' });
      }
      queries.push({
        sql: `INSERT INTO "${MIGRATIONS_TABLE}" ("hash", "created_at") VALUES (?, ?)`,
        params: [await sha256(migration.sql), migration.createdAt],
        method: 'run',
      });
    }
    try {
      await executor.batch(queries);
    } catch (error) {
      throw new MigrationFailedError({ cause: error });
    }
  }

  return { applied: pending.length, schemaVersion: await readSchemaVersion(executor) };
}
