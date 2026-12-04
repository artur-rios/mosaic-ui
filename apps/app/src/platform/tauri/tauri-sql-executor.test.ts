import { createRecordStore } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { openTauriSqlExecutor, TAURI_DATABASE } from './tauri-sql-executor';
import { fakeSqlCommands } from './testing/fake-tauri';

describe('TauriSqlExecutor', () => {
  it("given the SQL plugin's database, when opened and migrated, then it holds every migration", async () => {
    // Arrange
    const { invoke, loaded } = fakeSqlCommands();

    // Act
    const store = createRecordStore(await openTauriSqlExecutor(invoke));
    const report = await store.migrate();

    // Assert
    expect(loaded).toEqual([TAURI_DATABASE]);
    expect(report.applied).toBeGreaterThan(0);
    expect(await store.schemaVersion()).toBe(report.applied);
  });

  it('given bytes, large integers and nulls, when stored and read, then they come back as they were', async () => {
    // Arrange
    const executor = await openTauriSqlExecutor(fakeSqlCommands().invoke);
    await executor.run('CREATE TABLE t (b BLOB, i INTEGER, n TEXT)', []);

    // Act
    await executor.run('INSERT INTO t VALUES (?, ?, ?)', [new Uint8Array([1, 2, 3]), 9007199254740993n, null]);
    const row = await executor.get('SELECT b, i, n FROM t', []);
    const rows = await executor.all('SELECT i FROM t', []);
    const values = await executor.values('SELECT n FROM t', []);

    // Assert
    expect(row).toEqual([new Uint8Array([1, 2, 3]), 9007199254740993n, null]);
    expect(rows).toEqual([[9007199254740993n]]);
    expect(values).toEqual([[null]]);
  });

  it('given no row, when one is asked for, then answers undefined', async () => {
    // Arrange
    const executor = await openTauriSqlExecutor(fakeSqlCommands().invoke);

    // Act
    const row = await executor.get('SELECT 1 WHERE 0', []);

    // Assert
    expect(row).toBeUndefined();
  });

  it('given a batch with a failing query, when run, then fails and keeps none of it', async () => {
    // Arrange
    const executor = await openTauriSqlExecutor(fakeSqlCommands().invoke);
    await executor.run('CREATE TABLE t (a)', []);

    // Act
    const act = executor.batch([
      { sql: 'INSERT INTO t VALUES (1)', params: [], method: 'run' },
      { sql: 'INSERT INTO missing VALUES (1)', params: [], method: 'run' },
    ]);

    // Assert
    await expect(act).rejects.toThrow(/missing/u);
    expect(await executor.get('SELECT count(*) FROM t', [])).toEqual([0]);
  });

  it('given a failing statement, when run, then fails with the message the command gave', async () => {
    // Arrange
    const executor = await openTauriSqlExecutor(fakeSqlCommands().invoke);

    // Act
    const act = executor.all('SELEC 1', []);

    // Assert
    await expect(act).rejects.toThrow(/syntax error/u);
  });
});
