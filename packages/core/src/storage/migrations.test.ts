import { describe, expect, it } from 'vitest';

import { bundledMigrations, readMigrations } from './migrations';

describe('bundledMigrations', () => {
  it('given drizzle-kit output, when bundled, then holds each migration of the journal in order', () => {
    // Act
    const [first] = bundledMigrations;

    // Assert
    expect(bundledMigrations.length).toBeGreaterThanOrEqual(1);
    expect(first?.tag).toBe('0000_app_setting');
    expect(first?.sql).toContain('CREATE TABLE `app_setting`');
    const times = bundledMigrations.map((migration) => migration.createdAt);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe('readMigrations', () => {
  it('given a journal and its files, when read, then splits each file at its statement breakpoints', () => {
    // Arrange
    const journal = {
      entries: [
        { idx: 0, when: 100, tag: '0000_first' },
        { idx: 1, when: 200, tag: '0001_second' },
      ],
    };
    const files = {
      './migrations/0000_first.sql': 'CREATE TABLE a (x);\n--> statement-breakpoint\nCREATE TABLE b (y);',
      './migrations/0001_second.sql': 'CREATE TABLE c (z);',
    };

    // Act
    const migrations = readMigrations(journal, files);

    // Assert
    expect(migrations).toEqual([
      {
        tag: '0000_first',
        createdAt: 100,
        sql: files['./migrations/0000_first.sql'],
        statements: ['CREATE TABLE a (x);\n', '\nCREATE TABLE b (y);'],
      },
      { tag: '0001_second', createdAt: 200, sql: 'CREATE TABLE c (z);', statements: ['CREATE TABLE c (z);'] },
    ]);
  });

  it('given a journal entry without its file, when read, then fails naming the migration', () => {
    // Arrange
    const journal = { entries: [{ idx: 0, when: 100, tag: '0000_lost' }] };

    // Act
    const act = () => readMigrations(journal, {});

    // Assert
    expect(act).toThrow(expect.objectContaining({ code: 'migration-missing' }) as Error);
    expect(act).toThrow('The migration 0000_lost is missing from the build.');
  });
});
