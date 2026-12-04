// The web version's database (FR-SY-18): SQLite in WebAssembly, in a worker, on the Origin Private File System
// through the "opfs-sahpool" VFS, which needs no cross-origin isolation headers. Requests from the page
// (web-sql-executor.ts) wait until the database is open and are answered one at a time by the engine; when it
// cannot be opened (a browser without OPFS, another tab holding it), each request is answered with that failure.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

import {
  createSqliteEngine,
  sqliteFailure,
  type SqlRequest,
  type SqlResponse,
  type SqliteDatabase,
} from './sqlite-engine';

const scope = self as unknown as {
  postMessage(response: SqlResponse): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<SqlRequest>) => void): void;
};

const engine = (async () => {
  const sqlite3 = await sqlite3InitModule();
  const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'mosaic-sahpool', directory: '.mosaic-sqlite' });
  const database = new pool.OpfsSAHPoolDb('/mosaic.db');
  database.exec('PRAGMA foreign_keys = ON');
  return createSqliteEngine(database as unknown as SqliteDatabase);
})();

scope.addEventListener('message', ({ data }) => {
  void engine.then(
    (opened) => {
      scope.postMessage(opened.handle(data));
    },
    (error: unknown) => {
      scope.postMessage(sqliteFailure(data.id, error));
    },
  );
});
