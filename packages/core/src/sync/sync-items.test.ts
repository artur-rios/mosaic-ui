import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { RecordStore } from '../storage/record-store';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySyncItems } from '../testing/memory-sync-items';
import { RecordStoreSyncItems, type LocalItem, type SyncItems } from './sync-items';

const ITEM: LocalItem = {
  itemId: '0b6f8c55-4a3e-4f0e-9a51-6f3c2b1d7e90',
  kind: 'note',
  contentKeyId: 'a1111111-0000-4000-8000-000000000000',
  name: 'Groceries',
  body: new Uint8Array([1, 2, 3]),
  trashedAt: null,
  revision: null,
  base: null,
  pending: true,
  changedAt: new Date('2026-12-05T10:00:00.000Z'),
  rejection: null,
  failure: null,
};

describe.each<[string, (store: RecordStore) => SyncItems]>([
  ['RecordStoreSyncItems', (store) => new RecordStoreSyncItems(store)],
  ['MemorySyncItems', () => new MemorySyncItems()],
])('%s', (_name, make) => {
  let store: RecordStore;
  let close: () => void;

  beforeEach(async () => {
    ({ store, close } = await createMemoryRecordStore());
  });

  afterEach(() => {
    close();
  });

  it('given an item, when put and read back, then every field comes back', async () => {
    const items = make(store);
    const synced: LocalItem = {
      ...ITEM,
      trashedAt: new Date('2026-12-05T11:00:00.000Z'),
      revision: '7',
      base: { name: 'Old', body: new Uint8Array([9]) },
      pending: false,
      rejection: 'bad-signature',
      failure: 'item-too-large',
    };

    await items.put(synced);

    expect(await items.get(ITEM.itemId)).toEqual(synced);
    expect(await items.get('another')).toBeNull();
  });

  it('given items, when one is put again, then it replaces the first and the list holds each once by change', async () => {
    const items = make(store);
    const later = {
      ...ITEM,
      itemId: 'b2222222-0000-4000-8000-000000000000',
      changedAt: new Date('2026-12-05T12:00:00Z'),
    };
    await items.put(later);
    await items.put(ITEM);
    await items.put({ ...ITEM, name: 'Renamed', pending: false });

    expect((await items.all()).map((item) => [item.itemId, item.name])).toEqual([
      [ITEM.itemId, 'Renamed'],
      [later.itemId, 'Groceries'],
    ]);
    expect((await items.pending()).map((item) => item.itemId)).toEqual([later.itemId]);
    expect(await items.countPending()).toBe(1);
  });

  it('given a cursor, when kept and read, then it comes back; and clearing forgets items and cursor', async () => {
    const items = make(store);
    expect(await items.cursor()).toBeNull();

    await items.saveCursor('42');
    await items.put(ITEM);

    expect(await items.cursor()).toBe('42');
    await items.clear();
    expect(await items.cursor()).toBeNull();
    expect(await items.all()).toEqual([]);
  });
});
