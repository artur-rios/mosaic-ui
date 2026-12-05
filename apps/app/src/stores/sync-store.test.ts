import type { SyncReport, SyncState } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createSyncStore, type SyncSource } from './sync-store';

const SYNCED: SyncState = { status: 'synced', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };

class FakeSync implements SyncSource {
  state: SyncState = { ...SYNCED, status: 'idle' };
  private readonly listeners = new Set<(state: SyncState) => void>();
  readonly sync = vi.fn(() => {
    this.set(SYNCED);
    return Promise.resolve({ state: SYNCED } as SyncReport);
  });

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  set(state: SyncState) {
    this.state = state;
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}

describe('createSyncStore', () => {
  it('given sync, when its state changes, then the store follows it', () => {
    // Arrange
    const sync = new FakeSync();
    const store = createSyncStore(sync);

    // Act
    sync.set({ ...SYNCED, status: 'offline', pending: 2 });

    // Assert
    expect(store.getState()).toMatchObject({ available: true, state: { status: 'offline', pending: 2 } });
  });

  it('given sync, when synced now, then it syncs and a failure does not escape', async () => {
    // Arrange
    const sync = new FakeSync();
    const store = createSyncStore(sync);

    // Act
    await store.getState().syncNow();
    sync.sync.mockRejectedValueOnce(new Error('offline'));
    await store.getState().syncNow();

    // Assert
    expect(sync.sync).toHaveBeenCalledTimes(2);
    expect(store.getState().state.status).toBe('synced');
  });

  it('given no sync, when composed, then it is not available and syncing now does nothing', async () => {
    // Act
    const store = createSyncStore(null);
    await store.getState().syncNow();

    // Assert
    expect(store.getState()).toMatchObject({ available: false, state: { status: 'idle' } });
  });
});
