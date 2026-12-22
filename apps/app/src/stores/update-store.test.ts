import { describe, expect, it, vi } from 'vitest';

import { createUpdateStore, type AvailableUpdate } from './update-store';

function update(version = '1.2.0', install: () => Promise<void> = () => Promise.resolve()): AvailableUpdate {
  return { version, downloadAndInstall: vi.fn(install) };
}

describe('createUpdateStore', () => {
  it('given no updater on this platform, when checked, then stays idle', async () => {
    // Arrange
    const store = createUpdateStore(null);

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });

  it('given a newer signed release, when checked, then offers its version', async () => {
    // Arrange
    const store = createUpdateStore({ check: () => Promise.resolve(update('1.2.0')) });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'available', version: '1.2.0' });
  });

  it.each([
    ['no newer release', () => Promise.resolve(null)],
    ['a manifest that cannot be fetched or verified', () => Promise.reject(new Error('signature'))],
  ])('given %s, when checked, then stays idle', async (_case, check) => {
    // Arrange
    const store = createUpdateStore({ check });

    // Act
    await store.getState().check();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });

  it('given an update offered, when installed, then says a restart finishes it', async () => {
    // Arrange
    const available = update('1.2.0');
    const store = createUpdateStore({ check: () => Promise.resolve(available) });
    await store.getState().check();

    // Act
    const installing = store.getState().install();
    const during = store.getState().status;
    await installing;

    // Assert
    expect(during).toEqual({ state: 'installing', version: '1.2.0' });
    expect(available.downloadAndInstall).toHaveBeenCalledOnce();
    expect(store.getState().status).toEqual({ state: 'installed', version: '1.2.0' });
  });

  it('given an install that fails, when installed, then says so and can try again', async () => {
    // Arrange
    const store = createUpdateStore({
      check: () => Promise.resolve(update('1.2.0', () => Promise.reject(new Error('disk full')))),
    });
    await store.getState().check();

    // Act
    await store.getState().install();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', version: '1.2.0' });
  });

  it('given nothing offered, when installed, then does nothing', async () => {
    // Arrange
    const store = createUpdateStore({ check: () => Promise.resolve(null) });

    // Act
    await store.getState().install();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });
});
