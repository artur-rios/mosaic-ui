import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { migrate as drizzleMigrate } from 'drizzle-orm/sqlite-proxy/migrator';
import { afterEach, describe, expect, it } from 'vitest';

import { openNodeSqlite, type NodeSqlite } from '../node/node-sqlite-executor';
import { bundledMigrations } from './migrations';
import { createRecordStore } from './record-store';
import { appSetting, noteLink, noteLinkFile } from './schema';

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

describe('createRecordStore', () => {
  it('given a new database, when migrated, then applies the bundled migrations once', async () => {
    // Arrange
    const store = createRecordStore(memory().executor);

    // Act
    const first = await store.migrate();
    const second = await store.migrate();

    // Assert
    expect(first).toEqual({ applied: bundledMigrations.length, schemaVersion: bundledMigrations.length });
    expect(second).toEqual({ applied: 0, schemaVersion: bundledMigrations.length });
  });

  it('given a new and a migrated database, when asked for the schema version, then answers 0 and then the count', async () => {
    // Arrange
    const store = createRecordStore(memory().executor);

    // Act
    const before = await store.schemaVersion();
    await store.migrate();
    const after = await store.schemaVersion();

    // Assert
    expect(before).toBe(0);
    expect(after).toBe(bundledMigrations.length);
  });

  it('given a migrated database, when settings are written and read through Drizzle, then answers them', async () => {
    // Arrange
    const store = createRecordStore(memory().executor);
    await store.migrate();

    // Act
    await store.db.insert(appSetting).values([
      { key: 'remote.kind', value: 'server' },
      { key: 'theme', value: 'dark' },
    ]);
    await store.db.update(appSetting).set({ value: 'light' }).where(eq(appSetting.key, 'theme'));
    const all = await store.db.select().from(appSetting).orderBy(appSetting.key);
    const theme = await store.db
      .select({ value: appSetting.value })
      .from(appSetting)
      .where(eq(appSetting.key, 'theme'))
      .get();

    // Assert
    expect(all).toEqual([
      { key: 'remote.kind', value: 'server' },
      { key: 'theme', value: 'light' },
    ]);
    expect(theme).toEqual({ value: 'light' });
  });

  it('given no matching row, when one row is asked for through Drizzle, then answers undefined', async () => {
    // Arrange
    const store = createRecordStore(memory().executor);
    await store.migrate();

    // Act
    const missing = await store.db.select().from(appSetting).where(eq(appSetting.key, 'missing')).get();
    const [batched] = await store.db.batch([
      store.db.query.appSetting.findFirst({ where: eq(appSetting.key, 'missing') }),
    ]);

    // Assert
    expect(missing).toBeUndefined();
    expect(batched).toBeUndefined();
  });

  it('given queries batched through Drizzle, when one fails, then none is kept', async () => {
    // Arrange
    const store = createRecordStore(memory().executor);
    await store.migrate();

    // Act
    const act = store.db.batch([
      store.db.insert(appSetting).values({ key: 'theme', value: 'dark' }),
      store.db.insert(appSetting).values({ key: 'theme', value: 'again' }),
    ]);

    // Assert
    await expect(act).rejects.toThrow();
    expect(await store.db.select().from(appSetting)).toEqual([]);
  });

  it("given a database migrated by the record store, when Drizzle's own migrator reads it, then finds nothing to apply", async () => {
    // Arrange
    const sqlite = memory();
    const store = createRecordStore(sqlite.executor);
    await store.migrate();
    const pending: string[] = [];

    // Act
    await drizzleMigrate(
      store.db,
      (queries) => {
        pending.push(...queries);
        return Promise.resolve();
      },
      { migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)) },
    );

    // Assert
    expect(pending).toEqual([]);
  });

  it("given a database migrated by Drizzle's own migrator, when the record store migrates it, then applies nothing", async () => {
    // Arrange
    const sqlite = memory();
    const store = createRecordStore(sqlite.executor);
    await drizzleMigrate(
      store.db,
      async (queries) => {
        await sqlite.executor.batch(queries.map((sql) => ({ sql, params: [], method: 'run' as const })));
      },
      { migrationsFolder: fileURLToPath(new URL('./migrations', import.meta.url)) },
    );

    // Act
    const report = await store.migrate();

    // Assert
    expect(report).toEqual({ applied: 0, schemaVersion: bundledMigrations.length });
  });

  it('given a link index kept before the search index, when migrated, then it forgets what it read, so every note is read again for its tags and text (UC-22)', async () => {
    // Arrange
    const sqlite = memory();
    const before = bundledMigrations.filter((migration) => migration.tag < '0004');
    await createRecordStore(sqlite.executor, before).migrate();
    await sqlite.executor.run('INSERT INTO note_link_file (path, size, modified_at) VALUES (?, ?, ?)', ['a.md', 1, 2]);
    await sqlite.executor.run(
      'INSERT INTO note_link (from_path, position, to_target, embed, target_name) VALUES (?, ?, ?, ?, ?)',
      ['a.md', 0, 'b', 0, 'b'],
    );
    const store = createRecordStore(sqlite.executor);

    // Act
    const report = await store.migrate();

    // Assert
    expect(report.applied).toBe(bundledMigrations.length - before.length);
    expect(await store.db.select().from(noteLinkFile)).toEqual([]);
    expect(await store.db.select().from(noteLink)).toEqual([]);
  });
});
