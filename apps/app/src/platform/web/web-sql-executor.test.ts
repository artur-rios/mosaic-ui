// @vitest-environment node
import { createRecordStore, NoteIndex } from '@mosaic/core';
import { MemoryVaultStore } from '@mosaic/core/testing';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { beforeAll, describe, expect, it } from 'vitest';

import { BrowserStorageUnavailableError, DatabaseInAnotherTabError } from '../errors';
import { createSqliteEngine, type SqlRequest, type SqlResponse, type SqliteDatabase } from './sqlite-engine';
import { WebSqlExecutor, type SqlWorkerPort } from './web-sql-executor';

let openDatabase: () => SqliteDatabase;

beforeAll(async () => {
  const sqlite3 = await sqlite3InitModule();
  openDatabase = () => new sqlite3.oo1.DB(':memory:') as unknown as SqliteDatabase;
});

/** A worker stand-in: answers each request on a later turn, as a real worker does, through a real engine. */
function loopbackPort(answer?: (request: SqlRequest) => SqlResponse): SqlWorkerPort {
  const engine = createSqliteEngine(openDatabase());
  const listeners: ((event: MessageEvent<SqlResponse>) => void)[] = [];
  return {
    postMessage(request) {
      setTimeout(() => {
        const data = answer === undefined ? engine.handle(request) : answer(request);
        for (const listener of listeners) {
          listener(new MessageEvent('message', { data }));
        }
      }, 0);
    },
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
  };
}

describe('WebSqlExecutor', () => {
  it("given the worker's database, when the record store migrates it, then it holds every migration", async () => {
    // Arrange
    const store = createRecordStore(new WebSqlExecutor(loopbackPort()));

    // Act
    const report = await store.migrate();

    // Assert
    expect(report.applied).toBeGreaterThan(0);
    expect(await store.schemaVersion()).toBe(report.applied);
  });

  it("given the worker's database, when a note is indexed and searched, then its full-text search finds it without regard to case or accents (UC-22)", async () => {
    // Arrange
    const store = createRecordStore(new WebSqlExecutor(loopbackPort()));
    await store.migrate();
    const vault = new MemoryVaultStore();
    await vault.write('Café.md', new TextEncoder().encode('Über den Fluss. #Reise\n'));
    const index = new NoteIndex({ vault, store });

    // Act
    const found = await index.search('CAFE uber');
    const tags = await index.tags();

    // Assert
    expect(found.results.map((result) => result.path)).toEqual(['Café.md']);
    expect(found.results[0]?.context).toEqual({ text: 'Über den Fluss. #Reise', matches: [{ start: 0, end: 4 }] });
    expect(tags).toEqual([{ tag: 'reise', notes: 1 }]);
  });

  it('given queries sent together, when answered out of order, then each gets its own answer', async () => {
    // Arrange
    const executor = new WebSqlExecutor(loopbackPort());

    // Act
    const [one, two] = await Promise.all([executor.get('SELECT 1', []), executor.all('SELECT 2 UNION SELECT 3', [])]);

    // Assert
    expect(one).toEqual([1]);
    expect(two).toEqual([[2], [3]]);
  });

  it('given every method, when called, then answers what the method promises', async () => {
    // Arrange
    const executor = new WebSqlExecutor(loopbackPort());
    await executor.run('CREATE TABLE t (a)', []);
    await executor.run('INSERT INTO t VALUES (?)', ['x']);

    // Act
    const values = await executor.values('SELECT a FROM t', []);
    const batch = await executor.batch([
      { sql: 'INSERT INTO t VALUES (?)', params: ['y'], method: 'run' },
      { sql: 'SELECT count(*) FROM t', params: [], method: 'get' },
    ]);

    // Assert
    expect(values).toEqual([['x']]);
    expect(batch).toEqual([undefined, [2]]);
  });

  it('given a failing statement, when run, then fails with the error SQLite gave', async () => {
    // Arrange
    const executor = new WebSqlExecutor(loopbackPort());

    // Act
    const act = executor.run('INSERT INTO missing VALUES (1)', []);

    // Assert
    await expect(act).rejects.toThrow(/missing/u);
  });

  it('given a worker that cannot open the database, when migrated, then fails with its reason', async () => {
    // Arrange
    const port = loopbackPort((request) => ({
      id: request.id,
      ok: false,
      error: { name: 'InvalidStateError', message: 'The database file is damaged.' },
    }));
    const store = createRecordStore(new WebSqlExecutor(port));

    // Act
    const act = store.migrate();

    // Assert
    await expect(act).rejects.toThrow('The database file is damaged.');
  });

  it("given another tab holding the database's files, when migrated, then says Mosaic is open in another tab", async () => {
    // Arrange
    const port = loopbackPort((request) => ({
      id: request.id,
      ok: false,
      error: { name: 'NoModificationAllowedError', message: 'No modification allowed' },
    }));
    const store = createRecordStore(new WebSqlExecutor(port));

    // Act
    const act = store.migrate();

    // Assert
    await expect(act).rejects.toBeInstanceOf(DatabaseInAnotherTabError);
  });

  it('given a browser that refuses its private files (a private window), when migrated, then says the browser cannot keep files', async () => {
    // Arrange
    const port = loopbackPort((request) => ({
      id: request.id,
      ok: false,
      error: { name: 'SecurityError', message: 'Security error when calling GetDirectory' },
    }));
    const store = createRecordStore(new WebSqlExecutor(port));

    // Act
    const act = store.migrate();

    // Assert
    await expect(act).rejects.toBeInstanceOf(BrowserStorageUnavailableError);
  });

  it('given an answer to no request, when it arrives, then it is ignored', async () => {
    // Arrange
    let reply: ((event: MessageEvent<SqlResponse>) => void) | undefined;
    const executor = new WebSqlExecutor({
      postMessage: (request) => {
        setTimeout(() => {
          reply?.(new MessageEvent('message', { data: { id: 999, ok: true, result: undefined } }));
          reply?.(new MessageEvent('message', { data: { id: request.id, ok: true, result: [[7]] } }));
        }, 0);
      },
      addEventListener: (_type, listener) => {
        reply = listener;
      },
    });

    // Act
    const rows = await executor.all('SELECT 7', []);

    // Assert
    expect(rows).toEqual([[7]]);
  });
});
