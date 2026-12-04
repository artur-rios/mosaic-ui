import { describe, expect, it } from 'vitest';

import { appSetting } from '../storage/schema';
import { createMemoryRecordStore } from './memory-record-store';

describe('createMemoryRecordStore', () => {
  it('given a test, when it asks for a record store, then gets a migrated one in memory', async () => {
    // Arrange
    const { store, close } = await createMemoryRecordStore();

    // Act
    await store.db.insert(appSetting).values({ key: 'theme', value: 'dark' });
    const settings = await store.db.select().from(appSetting);
    close();

    // Assert
    expect(settings).toEqual([{ key: 'theme', value: 'dark' }]);
  });
});
