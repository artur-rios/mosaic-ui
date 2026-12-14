import { DropboxPortTakenError } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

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

  it('given a vault in Dropbox connected here, when Dropbox is disconnected, then this device forgets it, says so, and sync is told (AF-04)', async () => {
    // Arrange
    let connected = true;
    const changed = vi.fn();
    const store = createWhereKeptStore({
      keeping: { kind: 'dropbox' },
      platform: 'web',
      vaultFolder: null,
      dropbox: {
        connected: () => Promise.resolve(connected),
        disconnect: () => {
          connected = false;
          return Promise.resolve(true);
        },
        connect: null,
      },
      onDropboxChanged: changed,
    });
    await store.getState().load();

    // Act
    await store.getState().disconnectDropbox();

    // Assert
    expect(store.getState().dropboxConnected).toBe(false);
    expect(store.getState().dropboxMessage).toContain('Dropbox is disconnected');
    expect(changed).toHaveBeenCalledOnce();
  });

  it('given Dropbox unreachable, when disconnected, then the access is forgotten here and the account is pointed to', async () => {
    // Arrange
    const store = createWhereKeptStore({
      keeping: { kind: 'dropbox' },
      platform: 'desktop',
      vaultFolder: null,
      dropbox: {
        connected: () => Promise.resolve(true),
        disconnect: () => Promise.reject(new Error('offline')),
        connect: null,
      },
    });

    // Act
    await store.getState().disconnectDropbox();

    // Assert
    expect(store.getState().dropboxConnected).toBe(false);
    expect(store.getState().dropboxMessage).toContain('could not be reached');
  });

  it.each([
    [() => Promise.resolve(), true, 'Dropbox is connected: syncing goes on.'],
    [() => Promise.reject(new DropboxPortTakenError()), false, new DropboxPortTakenError().message],
    [() => Promise.reject(new Error('boom')), false, 'Dropbox could not be connected: try again.'],
  ])(
    'given Dropbox disconnected, when connected again, then it says how it went (AF-03, AF-04)',
    async (connect, connected, said) => {
      // Arrange
      const changed = vi.fn();
      const store = createWhereKeptStore({
        keeping: { kind: 'dropbox' },
        platform: 'desktop',
        vaultFolder: null,
        dropbox: { connected: () => Promise.resolve(false), disconnect: () => Promise.resolve(true), connect },
        onDropboxChanged: changed,
      });
      await store.getState().load();

      // Act
      await store.getState().connectDropbox();

      // Assert
      expect(store.getState().dropboxConnected).toBe(connected);
      expect(store.getState().dropboxMessage).toBe(said);
      expect(changed).toHaveBeenCalledTimes(connected ? 1 : 0);
    },
  );

  it('given no Dropbox, when connected or disconnected, then nothing happens', async () => {
    // Arrange
    const store = createWhereKeptStore({ keeping: { kind: 'device' }, platform: 'web', vaultFolder: null });

    // Act
    await store.getState().connectDropbox();
    await store.getState().disconnectDropbox();

    // Assert
    expect(store.getState().dropboxConnected).toBeNull();
  });
});
