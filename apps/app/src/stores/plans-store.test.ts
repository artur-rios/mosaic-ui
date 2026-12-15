import { RemoteTimeoutError, RemoteUnavailableError, type ServerOffer } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { createPlansStore } from './plans-store';

const offer: ServerOffer = {
  paymentsEnabled: false,
  usdBeforeTax: true,
  plans: [],
  limits: { quotaBytes: null, itemBytes: null },
};

describe('createPlansStore', () => {
  it('given a new store, when read, then nothing is loaded yet', () => {
    // Act
    const store = createPlansStore({ offer: () => ({ read: () => Promise.resolve(offer) }) });

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });

  it("given the server answers, when the plans are loaded, then they show the server's offer (UC-71 step 3, AF-01)", async () => {
    // Arrange
    const store = createPlansStore({ offer: () => ({ read: () => Promise.resolve(offer) }) });

    // Act
    const loading = store.getState().load();
    const during = store.getState().status;
    await loading;

    // Assert
    expect(during).toEqual({ state: 'loading' });
    expect(store.getState().status).toEqual({ state: 'loaded', offer });
  });

  it.each([
    [new RemoteUnavailableError(), 'remote-unavailable'],
    [new RemoteTimeoutError(), 'remote-timeout'],
    [new Error('boom'), 'unexpected'],
  ])('given the plans cannot be read (%s), when loaded, then it says why by code (AF-02)', async (error, code) => {
    // Arrange
    const store = createPlansStore({ offer: () => ({ read: () => Promise.reject(error) }) });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', code });
  });

  it('given no server, when loaded, then it fails as no server without asking', async () => {
    // Arrange
    const store = createPlansStore({ offer: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', code: 'no-server' });
  });

  it('given a slow load and a newer one, when the slow one ends last, then the newer one is what shows', async () => {
    // Arrange
    let finishSlow: (value: ServerOffer) => void = () => undefined;
    const answers = [
      new Promise<ServerOffer>((resolve) => {
        finishSlow = resolve;
      }),
      Promise.resolve({ ...offer, paymentsEnabled: true, limits: null }),
    ];
    const store = createPlansStore({ offer: () => ({ read: () => answers.shift() ?? Promise.resolve(offer) }) });

    // Act
    const slow = store.getState().load();
    await store.getState().load();
    finishSlow(offer);
    await slow;

    // Assert
    expect(store.getState().status).toEqual({
      state: 'loaded',
      offer: { ...offer, paymentsEnabled: true, limits: null },
    });
  });
});
