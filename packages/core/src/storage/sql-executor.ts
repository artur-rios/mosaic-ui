// What a platform supplies for the record store: a way to run SQL against its SQLite (node:sqlite in the CLI, the
// Tauri SQL plugin in the installed apps, SQLite in WebAssembly on the web). Drizzle reaches it through its
// `sqlite-proxy` driver (./record-store.ts), so the same schema, queries and migrations run on every platform.
//
// Rows are arrays of column values in the order the query selects them, as Drizzle's proxy driver expects.

export type SqlValue = string | number | bigint | Uint8Array | null;
export type SqlRow = unknown[];
export type SqlMethod = 'run' | 'all' | 'get' | 'values';

export interface SqlQuery {
  sql: string;
  params: readonly unknown[];
  method: SqlMethod;
}

/** A query's result, as its method answers it: nothing for run, a row or undefined for get, rows otherwise. */
export type SqlResult = SqlRow[] | SqlRow | undefined;

export interface SqlExecutor {
  /** Runs a statement that answers no rows. */
  run(sql: string, params: readonly unknown[]): Promise<void>;
  all(sql: string, params: readonly unknown[]): Promise<SqlRow[]>;
  /** The first row, or undefined when there is none. */
  get(sql: string, params: readonly unknown[]): Promise<SqlRow | undefined>;
  values(sql: string, params: readonly unknown[]): Promise<SqlRow[]>;
  /**
   * Runs every query in one transaction (a savepoint inside one already open), answering each one's result: all
   * of them are kept, or none. Migrations go through here, so a platform whose connections are pooled must still
   * run a batch on one connection.
   */
  batch(queries: readonly SqlQuery[]): Promise<SqlResult[]>;
}
