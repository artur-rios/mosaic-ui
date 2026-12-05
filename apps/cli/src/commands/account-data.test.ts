import { RecordStoreSyncItems, type RecordStore } from '@mosaic/core';
import { createMemoryRecordStore, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { createFakeServices } from '../testing';
import { forgetAccount } from './account-data';

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function servicesOver(): Promise<{ store: RecordStore; services: ReturnType<typeof createFakeServices> }> {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const services = createFakeServices({
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 2 },
        close: () => undefined,
      }),
  });
  return { store, services };
}

describe('forgetAccount', () => {
  it('given sync records in the data folder, when the account is forgotten, then they go with it', async () => {
    // Arrange
    const { store, services } = await servicesOver();
    const items = new RecordStoreSyncItems(store, { vault: new MemoryVaultStore() });
    await items.put({
      itemId: 'item',
      kind: 'note',
      contentKeyId: 'key',
      name: 'n',
      body: new Uint8Array([1]),
      trashedAt: null,
      revision: '3',
      base: null,
      pending: true,
      changedAt: new Date('2026-12-05T10:00:00Z'),
      rejection: null,
      failure: null,
    });
    await items.saveCursor('3');

    // Act
    await forgetAccount(services);

    // Assert
    expect(await items.all()).toEqual([]);
    expect(await items.cursor()).toBeNull();
  });

  it('given a data folder that cannot be opened, when the account is forgotten, then nothing fails', async () => {
    const services = createFakeServices({ openDataFolder: () => Promise.reject(new Error('unusable')) });

    await expect(forgetAccount(services)).resolves.toBeUndefined();
  });
});
