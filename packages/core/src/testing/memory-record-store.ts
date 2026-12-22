import { openNodeSqlite } from '../node/node-sqlite-executor';
import { createRecordStore, type RecordStore } from '../storage/record-store';

/**
 * A migrated record store over SQLite in memory: the record store's fake (Technology Stack Document §4: the
 * app's tests run against SQLite in memory). Call `close` when the test is done.
 */
export async function createMemoryRecordStore(): Promise<{ store: RecordStore; close: () => void }> {
  const sqlite = openNodeSqlite(':memory:');
  const store = createRecordStore(sqlite.executor);
  await store.migrate();
  return {
    store,
    close: () => {
      sqlite.close();
    },
  };
}
