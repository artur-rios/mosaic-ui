import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { openNodeSqlite, type NodeSqlite } from '../node/node-sqlite-executor';
import { MigrationFailedError, SchemaTooNewError } from './errors';
import type { BundledMigration } from './migrations';
import { applyMigrations, MIGRATIONS_TABLE } from './migrator';

const opened: NodeSqlite[] = [];

function memory(): NodeSqlite {
  const sqlite = openNodeSqlite(':memory:');
  opened.push(sqlite);
  return sqlite;
}

afterEach(() => {
  for (const sqlite of opened.splice(0)) {
    sqlite.close();
  }
});

function migration(tag: string, createdAt: number, ...statements: string[]): BundledMigration {
  const sql = statements.join('--> statement-breakpoint');
  return { tag, createdAt, sql, statements };
}

const first = migration('0000_first', 1000, 'CREATE TABLE a (x TEXT);', 'CREATE TABLE b (y TEXT);');
const second = migration('0001_second', 2000, 'CREATE TABLE c (z TEXT);');

describe('applyMigrations', () => {
  it('given a new database, when migrated, then applies every migration and records each', async () => {
    // Arrange
    const { executor } = memory();

    // Act
    const report = await applyMigrations(executor, [first, second]);

    // Assert
    expect(report).toEqual({ applied: 2, schemaVersion: 2 });
    const tables = await executor.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name", []);
    expect(tables.map(([name]) => name)).toEqual(expect.arrayContaining(['a', 'b', 'c', MIGRATIONS_TABLE]));
  });

  it('given a migrated database, when migrated again, then applies nothing', async () => {
    // Arrange
    const { executor } = memory();
    await applyMigrations(executor, [first, second]);

    // Act
    const report = await applyMigrations(executor, [first, second]);

    // Assert
    expect(report).toEqual({ applied: 0, schemaVersion: 2 });
  });

  it('given a database behind the build, when migrated, then applies only the newer migrations', async () => {
    // Arrange
    const { executor } = memory();
    await applyMigrations(executor, [first]);

    // Act
    const report = await applyMigrations(executor, [first, second]);

    // Assert
    expect(report).toEqual({ applied: 1, schemaVersion: 2 });
  });

  it("given a migration, when applied, then records it as drizzle's migrator does", async () => {
    // Arrange
    const { executor } = memory();

    // Act
    await applyMigrations(executor, [first]);

    // Assert
    const rows = await executor.all(`SELECT hash, created_at FROM ${MIGRATIONS_TABLE}`, []);
    expect(rows).toEqual([[createHash('sha256').update(first.sql).digest('hex'), 1000]]);
  });

  it('given a failing migration, when migrated, then applies none of the batch and fails without the SQL', async () => {
    // Arrange
    const { executor } = memory();
    const broken = migration('0001_broken', 2000, 'CREATE TABLE d (secret_column TEXT);', 'NOT SQL AT ALL;');

    // Act
    const act = applyMigrations(executor, [first, broken]);

    // Assert
    await expect(act).rejects.toThrow(MigrationFailedError);
    await expect(act).rejects.toThrow('The database could not be brought up to date.');
    await expect(act).rejects.not.toThrow(/secret_column|NOT SQL/u);
    const tables = await executor.all("SELECT name FROM sqlite_master WHERE type = 'table'", []);
    expect(tables.map(([name]) => name)).not.toContain('a');
  });

  it('given a database made by a newer build, when migrated, then refuses it', async () => {
    // Arrange
    const { executor } = memory();
    await applyMigrations(executor, [first, second]);

    // Act
    const act = applyMigrations(executor, [first]);

    // Assert
    await expect(act).rejects.toThrow(SchemaTooNewError);
  });
});
