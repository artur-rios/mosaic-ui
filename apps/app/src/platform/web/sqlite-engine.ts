import type { SqlQuery, SqlResult, SqlRow } from '@mosaic/core';

// The web version's SQLite runs in a worker (OPFS's synchronous file handles exist only there). The page sends it
// requests and the worker answers them through this engine, which runs each one on SQLite in WebAssembly: the
// protocol both sides share, and everything the worker does apart from opening the database.

export type SqlRequest =
  { id: number; kind: 'query'; query: SqlQuery } | { id: number; kind: 'batch'; queries: readonly SqlQuery[] };

export interface SqlFailure {
  name: string;
  message: string;
}

export type SqlResponse =
  { id: number; ok: true; result: SqlResult | SqlResult[] } | { id: number; ok: false; error: SqlFailure };

/** The part of SQLite in WebAssembly's `oo1.DB` the engine uses. */
export interface SqliteDatabase {
  exec(options: { sql: string; bind?: readonly unknown[]; rowMode: 'array'; returnValue: 'resultRows' }): SqlRow[];
  savepoint<T>(callback: () => T): T;
}

export interface SqliteEngine {
  handle(request: SqlRequest): SqlResponse;
}

/** A request's failure, as plain data a worker can post back. */
export function sqliteFailure(id: number, error: unknown): SqlResponse {
  return error instanceof Error
    ? { id, ok: false, error: { name: error.name, message: error.message } }
    : { id, ok: false, error: { name: 'Error', message: String(error) } };
}

export function createSqliteEngine(database: SqliteDatabase): SqliteEngine {
  const execute = ({ sql, params, method }: SqlQuery): SqlResult => {
    const rows = database.exec({
      sql,
      bind: params.length === 0 ? undefined : params,
      rowMode: 'array',
      returnValue: 'resultRows',
    });
    switch (method) {
      case 'run':
        return undefined;
      case 'get':
        return rows[0];
      case 'all':
      case 'values':
        return rows;
    }
  };

  return {
    handle(request) {
      try {
        const result =
          request.kind === 'query'
            ? execute(request.query)
            : // A savepoint is a transaction of its own outside one, and nests inside one: all or none is kept.
              database.savepoint(() => request.queries.map(execute));
        return { id: request.id, ok: true, result };
      } catch (error) {
        return sqliteFailure(request.id, error);
      }
    },
  };
}
