import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import type { SqlExecutor, SqlQuery, SqlResult, SqlRow } from '../storage/sql-executor';

export interface NodeSqlite {
  executor: SqlExecutor;
  close(): void;
}

/**
 * Opens a SQLite database through node:sqlite, built into Node.js (no native add-on for the CLI's single
 * executable to carry), with FTS5 for the vault index. `path` is a file, created when missing, or `:memory:`.
 */
export function openNodeSqlite(path: string): NodeSqlite {
  const database = new DatabaseSync(path);
  database.exec('PRAGMA foreign_keys = ON');
  if (path !== ':memory:') {
    database.exec('PRAGMA journal_mode = WAL');
  }
  return {
    executor: createNodeSqliteExecutor(database),
    close: () => {
      database.close();
    },
  };
}

function execute(database: DatabaseSync, { sql, params, method }: SqlQuery): SqlResult {
  const statement = database.prepare(sql);
  statement.setReturnArrays(true);
  const values = params as SQLInputValue[];
  switch (method) {
    case 'run':
      statement.run(...values);
      return undefined;
    case 'get':
      return statement.get(...values) as unknown as SqlRow | undefined;
    case 'all':
    case 'values':
      return statement.all(...values);
  }
}

let savepoints = 0;

export function createNodeSqliteExecutor(database: DatabaseSync): SqlExecutor {
  // node:sqlite is synchronous; each method settles its promise with what the statement did or threw.
  const settle = <T>(work: () => T): Promise<T> =>
    new Promise((resolve) => {
      resolve(work());
    });

  return {
    run: (sql, params) =>
      settle(() => {
        execute(database, { sql, params, method: 'run' });
      }),
    all: (sql, params) => settle(() => execute(database, { sql, params, method: 'all' }) as SqlRow[]),
    get: (sql, params) => settle(() => execute(database, { sql, params, method: 'get' })),
    values: (sql, params) => settle(() => execute(database, { sql, params, method: 'values' }) as SqlRow[]),
    batch: (queries) =>
      settle(() => {
        const nested = database.isTransaction;
        savepoints += 1;
        const savepoint = `mosaic_batch_${savepoints}`;
        database.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN');
        try {
          const results = queries.map((query) => execute(database, query));
          database.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
          return results;
        } catch (error) {
          database.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
          throw error;
        }
      }),
  };
}
