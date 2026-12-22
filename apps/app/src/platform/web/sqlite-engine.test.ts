// @vitest-environment node
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { beforeAll, describe, expect, it } from 'vitest';

import { createSqliteEngine, type SqliteDatabase } from './sqlite-engine';

let open: () => SqliteDatabase;

beforeAll(async () => {
  const sqlite3 = await sqlite3InitModule();
  open = () => new sqlite3.oo1.DB(':memory:') as unknown as SqliteDatabase;
});

function engineWithTable() {
  const engine = createSqliteEngine(open());
  engine.handle({
    id: 0,
    kind: 'query',
    query: { sql: 'CREATE TABLE note (id INTEGER PRIMARY KEY, title TEXT, body BLOB)', params: [], method: 'run' },
  });
  return engine;
}

describe('SQLite engine', () => {
  it('given rows, when queried for all, then answers them as arrays in the selected order', () => {
    // Arrange
    const engine = engineWithTable();
    engine.handle({
      id: 1,
      kind: 'query',
      query: {
        sql: 'INSERT INTO note (title, body) VALUES (?, ?)',
        params: ['One', new Uint8Array([1, 2])],
        method: 'run',
      },
    });

    // Act
    const response = engine.handle({
      id: 2,
      kind: 'query',
      query: { sql: 'SELECT body, title, id FROM note', params: [], method: 'all' },
    });

    // Assert
    expect(response).toEqual({ id: 2, ok: true, result: [[new Uint8Array([1, 2]), 'One', 1]] });
  });

  it('given no row, when queried for one, then answers undefined', () => {
    // Arrange
    const engine = engineWithTable();

    // Act
    const response = engine.handle({
      id: 3,
      kind: 'query',
      query: { sql: 'SELECT id FROM note WHERE id = ?', params: [42], method: 'get' },
    });

    // Assert
    expect(response).toEqual({ id: 3, ok: true, result: undefined });
  });

  it('given a row, when queried for one or for values, then answers its first row or every row', () => {
    // Arrange
    const engine = engineWithTable();
    engine.handle({
      id: 1,
      kind: 'query',
      query: { sql: "INSERT INTO note (title) VALUES ('a'), ('b')", params: [], method: 'run' },
    });

    // Act
    const one = engine.handle({
      id: 2,
      kind: 'query',
      query: { sql: 'SELECT title FROM note ORDER BY id', params: [], method: 'get' },
    });
    const values = engine.handle({
      id: 3,
      kind: 'query',
      query: { sql: 'SELECT title FROM note ORDER BY id', params: [], method: 'values' },
    });

    // Assert
    expect(one).toEqual({ id: 2, ok: true, result: ['a'] });
    expect(values).toEqual({ id: 3, ok: true, result: [['a'], ['b']] });
  });

  it('given a batch, when one query fails, then none is kept and the failure is answered', () => {
    // Arrange
    const engine = engineWithTable();

    // Act
    const response = engine.handle({
      id: 4,
      kind: 'batch',
      queries: [
        { sql: "INSERT INTO note (title) VALUES ('kept?')", params: [], method: 'run' },
        { sql: 'INSERT INTO missing VALUES (1)', params: [], method: 'run' },
      ],
    });
    const rows = engine.handle({
      id: 5,
      kind: 'query',
      query: { sql: 'SELECT count(*) FROM note', params: [], method: 'get' },
    });

    // Assert
    expect(response).toMatchObject({
      id: 4,
      ok: false,
      error: { message: expect.stringContaining('missing') as unknown },
    });
    expect(rows).toEqual({ id: 5, ok: true, result: [0] });
  });

  it('given a batch, when every query succeeds, then answers each result and keeps them all', () => {
    // Arrange
    const engine = engineWithTable();

    // Act
    const response = engine.handle({
      id: 6,
      kind: 'batch',
      queries: [
        { sql: "INSERT INTO note (title) VALUES ('x')", params: [], method: 'run' },
        { sql: 'SELECT title FROM note', params: [], method: 'all' },
      ],
    });

    // Assert
    expect(response).toEqual({ id: 6, ok: true, result: [undefined, [['x']]] });
  });

  it('given an invalid statement, when queried, then answers the failure with its name', () => {
    // Arrange
    const engine = engineWithTable();

    // Act
    const response = engine.handle({ id: 7, kind: 'query', query: { sql: 'SELEC 1', params: [], method: 'all' } });

    // Assert
    expect(response).toMatchObject({ id: 7, ok: false, error: { name: expect.any(String) as unknown } });
  });
});

describe('sqliteFailure', () => {
  it('given something thrown that is not an Error, when answered, then names it unexpected', async () => {
    // Arrange
    const { sqliteFailure } = await import('./sqlite-engine');

    // Act
    const response = sqliteFailure(8, 'a string');

    // Assert
    expect(response).toEqual({ id: 8, ok: false, error: { name: 'Error', message: 'a string' } });
  });
});
