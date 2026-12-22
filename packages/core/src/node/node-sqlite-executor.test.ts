import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { openNodeSqlite, type NodeSqlite } from './node-sqlite-executor';

const opened: NodeSqlite[] = [];
const folders: string[] = [];

function open(path = ':memory:'): NodeSqlite {
  const sqlite = openNodeSqlite(path);
  opened.push(sqlite);
  return sqlite;
}

afterEach(async () => {
  for (const sqlite of opened.splice(0)) {
    sqlite.close();
  }
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true });
  }
});

describe('the node:sqlite executor', () => {
  it('given a table, when rows are written and read, then answers them as arrays of values', async () => {
    // Arrange
    const { executor } = open();
    await executor.run('CREATE TABLE note (id TEXT PRIMARY KEY, size INTEGER, body BLOB)', []);

    // Act
    await executor.run('INSERT INTO note VALUES (?, ?, ?)', ['a', 1, new Uint8Array([7])]);
    await executor.run('INSERT INTO note VALUES (?, ?, ?)', ['b', 2, null]);
    const all = await executor.all('SELECT id, size FROM note ORDER BY id', []);
    const values = await executor.values('SELECT size FROM note ORDER BY id', []);
    const one = await executor.get('SELECT id, body FROM note WHERE id = ?', ['a']);
    const none = await executor.get('SELECT id FROM note WHERE id = ?', ['z']);

    // Assert
    expect(all).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
    expect(values).toEqual([[1], [2]]);
    expect(one?.[0]).toBe('a');
    expect(new Uint8Array(one?.[1] as Uint8Array)).toEqual(new Uint8Array([7]));
    expect(none).toBeUndefined();
  });

  it('given queries, when batched, then answers each as its own method would', async () => {
    // Arrange
    const { executor } = open();
    await executor.run('CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)', []);

    // Act
    const results = await executor.batch([
      { sql: 'INSERT INTO setting VALUES (?, ?)', params: ['theme', 'dark'], method: 'run' },
      { sql: 'SELECT key, value FROM setting', params: [], method: 'all' },
      { sql: 'SELECT value FROM setting WHERE key = ?', params: ['theme'], method: 'get' },
      { sql: 'SELECT value FROM setting WHERE key = ?', params: ['none'], method: 'get' },
      { sql: 'SELECT key FROM setting', params: [], method: 'values' },
    ]);

    // Assert
    expect(results).toEqual([undefined, [['theme', 'dark']], ['dark'], undefined, [['theme']]]);
  });

  it('given a batch with a failing query, when run, then nothing of it is kept', async () => {
    // Arrange
    const { executor } = open();
    await executor.run('CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)', []);

    // Act
    const act = executor.batch([
      { sql: 'INSERT INTO setting VALUES (?, ?)', params: ['theme', 'dark'], method: 'run' },
      { sql: 'INSERT INTO setting VALUES (?, ?)', params: ['theme', 'light'], method: 'run' },
    ]);

    // Assert
    await expect(act).rejects.toThrow();
    expect(await executor.all('SELECT * FROM setting', [])).toEqual([]);
  });

  it('given an open transaction, when a batch fails inside it, then only the batch is undone', async () => {
    // Arrange
    const { executor } = open();
    await executor.run('CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)', []);
    await executor.run('BEGIN', []);
    await executor.run('INSERT INTO setting VALUES (?, ?)', ['kept', 'yes']);

    // Act
    const act = executor.batch([
      { sql: 'INSERT INTO setting VALUES (?, ?)', params: ['undone', 'yes'], method: 'run' },
      { sql: 'INSERT INTO setting VALUES (?, ?)', params: ['undone', 'again'], method: 'run' },
    ]);
    await expect(act).rejects.toThrow();
    await executor.run('COMMIT', []);

    // Assert
    expect(await executor.all('SELECT key FROM setting', [])).toEqual([['kept']]);
  });

  it('given an open transaction, when a batch succeeds inside it, then the transaction commits it', async () => {
    // Arrange
    const { executor } = open();
    await executor.run('CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT)', []);
    await executor.run('BEGIN', []);

    // Act
    await executor.batch([{ sql: 'INSERT INTO setting VALUES (?, ?)', params: ['a', '1'], method: 'run' }]);
    await executor.run('COMMIT', []);

    // Assert
    expect(await executor.all('SELECT key FROM setting', [])).toEqual([['a']]);
  });

  it('given the SQLite build, when a full-text table is made, then FTS5 is available', async () => {
    // Arrange
    const { executor } = open();

    // Act
    await executor.run('CREATE VIRTUAL TABLE search USING fts5(path, body)', []);
    await executor.run('INSERT INTO search VALUES (?, ?)', ['note.md', 'the quick brown fox']);
    const found = await executor.all('SELECT path FROM search WHERE search MATCH ?', ['brown']);

    // Assert
    expect(found).toEqual([['note.md']]);
  });

  it('given a database file, when reopened, then keeps its rows and enforces foreign keys', async () => {
    // Arrange
    const folder = await mkdtemp(join(tmpdir(), 'mosaic-sqlite-'));
    folders.push(folder);
    const path = join(folder, 'mosaic.db');
    const first = openNodeSqlite(path);
    await first.executor.run('CREATE TABLE parent (id INTEGER PRIMARY KEY)', []);
    await first.executor.run('CREATE TABLE child (parent INTEGER REFERENCES parent(id))', []);
    await first.executor.run('INSERT INTO parent VALUES (1)', []);
    first.close();

    // Act
    const second = open(path);
    const parents = await second.executor.all('SELECT id FROM parent', []);
    const orphan = second.executor.run('INSERT INTO child VALUES (2)', []);

    // Assert
    expect(parents).toEqual([[1]]);
    await expect(orphan).rejects.toThrow();
  });

  it('given invalid SQL, when run, then rejects', async () => {
    // Arrange
    const { executor } = open();

    // Act
    const act = executor.all('SELECT FROM nowhere', []);

    // Assert
    await expect(act).rejects.toThrow();
  });
});
