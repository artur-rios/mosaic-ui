import { describe, expect, it } from 'vitest';

import { createWhereKeptStore } from './where-kept-store';

describe('where-kept store (UC-54 AF-04)', () => {
  it('given an installed app, when loaded, then holds the answer and the vault folder', async () => {
    // Arrange
    const store = createWhereKeptStore({
      keeping: { kind: 'device' },
      platform: 'desktop',
      vaultFolder: () => Promise.resolve('/home/ada/Notes'),
    });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ keeping: { kind: 'device' }, vaultFolder: '/home/ada/Notes' });
  });

  it('given the web version, when loaded, then there is no vault folder to show', async () => {
    // Arrange
    const store = createWhereKeptStore({ keeping: { kind: 'device' }, platform: 'web', vaultFolder: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().vaultFolder).toBeNull();
  });

  it('given a vault folder that cannot be read, when loaded, then none is shown', async () => {
    // Arrange
    const store = createWhereKeptStore({
      keeping: null,
      platform: 'android',
      vaultFolder: () => Promise.reject(new Error('gone')),
    });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().vaultFolder).toBeNull();
  });
});
