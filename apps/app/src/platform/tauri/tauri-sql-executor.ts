import type { SqlExecutor, SqlQuery, SqlResult, SqlRow } from '@mosaic/core';

import type { Invoke } from './invoke';
import { decodeResult, encodeParam, type WireResult } from './sql-wire';

/** The device's database, as the Tauri SQL plugin names it: mosaic.db in the app's config folder. */
export const TAURI_DATABASE = 'sqlite:mosaic.db';

/** An error the SQL commands answered: SQLite's message, which never quotes a parameter. */
export class TauriSqlError extends Error {
  override readonly name = 'TauriSqlError';
}

/**
 * The installed apps' SqlExecutor. The Tauri SQL plugin opens the database and keeps its connection pool; Mosaic's
 * own commands (`sql_execute`, `sql_batch`, in src-tauri) run the queries on that pool, because the plugin's own
 * answer rows as objects keyed by column (Drizzle needs arrays), binds every number as a real and bytes as JSON,
 * and cannot run a batch in one transaction: `sql_batch` runs it on one connection, all or nothing.
 */
export class TauriSqlExecutor implements SqlExecutor {
  constructor(
    private readonly invoke: Invoke,
    private readonly db: string = TAURI_DATABASE,
  ) {}

  async run(sql: string, params: readonly unknown[]): Promise<void> {
    await this.execute({ sql, params, method: 'run' });
  }

  async all(sql: string, params: readonly unknown[]): Promise<SqlRow[]> {
    return (await this.execute({ sql, params, method: 'all' })) as SqlRow[];
  }

  async get(sql: string, params: readonly unknown[]): Promise<SqlRow | undefined> {
    return await this.execute({ sql, params, method: 'get' });
  }

  async values(sql: string, params: readonly unknown[]): Promise<SqlRow[]> {
    return (await this.execute({ sql, params, method: 'values' })) as SqlRow[];
  }

  async batch(queries: readonly SqlQuery[]): Promise<SqlResult[]> {
    const results = (await this.call('sql_batch', { db: this.db, queries: queries.map(wire) })) as WireResult[];
    return results.map(decodeResult);
  }

  private async execute(query: SqlQuery): Promise<SqlResult> {
    return decodeResult((await this.call('sql_execute', { db: this.db, query: wire(query) })) as WireResult);
  }

  private async call(command: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.invoke(command, args);
    } catch (error) {
      throw new TauriSqlError(String(error));
    }
  }
}

function wire({ sql, params, method }: SqlQuery) {
  return { sql, params: params.map(encodeParam), method };
}

/** Loads the device's database through the SQL plugin (`Database.load`), then answers its executor. */
export async function openTauriSqlExecutor(invoke: Invoke): Promise<TauriSqlExecutor> {
  await invoke('plugin:sql|load', { db: TAURI_DATABASE });
  return new TauriSqlExecutor(invoke);
}
