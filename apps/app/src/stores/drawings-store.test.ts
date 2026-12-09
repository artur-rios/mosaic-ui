import { VaultLockedError, type VaultDrawing } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createDrawingsStore } from './drawings-store';
import { FakeProjectsSync } from './testing/projects';

// The vault's drawings, which the Today dashboard links to (UC-38, FR-TD-08): read when the list opens and after each
// sync.

const DRAWINGS: VaultDrawing[] = [
  { path: 'Home/Floor plan.excalidraw', itemId: 'd1' },
  { path: 'Sketch.excalidraw', itemId: 'd2' },
];

describe('drawings store (UC-38)', () => {
  it('given the vault, when loaded, then it holds the drawings', async () => {
    // Arrange
    const store = createDrawingsStore({ notes: () => ({ drawings: () => Promise.resolve(DRAWINGS) }), sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: true, drawings: DRAWINGS, loadProblem: null });
  });

  it.each([
    [new VaultLockedError(), 'locked'],
    [new Error('disk'), 'unavailable'],
  ])('given a reading that fails with %s, when loaded, then it says %s', async (error, kind) => {
    // Arrange
    const store = createDrawingsStore({ notes: () => ({ drawings: () => Promise.reject(error) }), sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ drawings: null, loadProblem: { kind } });
  });

  it('given no vault, when loaded, then there is nothing to read', async () => {
    // Arrange
    const store = createDrawingsStore({ notes: null, sync: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState()).toMatchObject({ available: false, drawings: null });
  });

  it('given a finished sync after the list was read, when it ends, then the drawings are read again', async () => {
    // Arrange
    const drawings = vi.fn(() => Promise.resolve(DRAWINGS));
    const sync = new FakeProjectsSync();
    const store = createDrawingsStore({ notes: () => ({ drawings }), sync });
    await store.getState().load();

    // Act
    sync.synced(new Date('2026-12-08T10:00:00.000Z'));
    await vi.waitFor(() => {
      expect(drawings).toHaveBeenCalledTimes(2);
    });

    // Assert
    expect(drawings).toHaveBeenCalledTimes(2);
  });

  it('given the device signed out, when forgotten, then nothing stays', async () => {
    // Arrange
    const store = createDrawingsStore({ notes: () => ({ drawings: () => Promise.resolve(DRAWINGS) }), sync: null });
    await store.getState().load();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState()).toMatchObject({ drawings: null, loadProblem: null });
  });
});
