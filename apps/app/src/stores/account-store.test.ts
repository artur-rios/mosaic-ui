import {
  AgentDeviceRefusedError,
  NotSignedInError,
  RemoteUnavailableError,
  type AccountDetails,
  type AccountReading,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createAccountStore } from './account-store';

const details: AccountDetails = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  createdAt: '2026-12-01T09:30:00+00:00',
  plan: null,
  storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
};

const reading: AccountReading = { details, fetchedAt: '2026-12-04T12:00:00.000Z', current: true };

describe('createAccountStore', () => {
  it('given a new store, when read, then nothing is loaded yet', () => {
    // Act
    const store = createAccountStore({ account: () => ({ load: () => Promise.resolve(reading) }) });

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });

  it('given the server answers, when the account is loaded, then it shows the details (UC-07 step 2)', async () => {
    // Arrange
    const store = createAccountStore({ account: () => ({ load: () => Promise.resolve(reading) }) });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'loaded', reading });
  });

  it('given details kept while offline, when loaded, then it shows them as they came (AF-01)', async () => {
    // Arrange
    const kept = { ...reading, current: false };
    const store = createAccountStore({ account: () => ({ load: () => Promise.resolve(kept) }) });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'loaded', reading: kept });
  });

  it.each([
    [new RemoteUnavailableError(), 'remote-unavailable'],
    [new AgentDeviceRefusedError(), 'agent-device-refused'],
    [new NotSignedInError(), 'not-signed-in'],
    [new Error('boom'), 'unexpected'],
  ])('given the account cannot be loaded (%s), when loaded, then it says why by code', async (error, code) => {
    // Arrange
    const store = createAccountStore({ account: () => ({ load: () => Promise.reject(error) }) });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', code });
  });

  it('given no server, when loaded, then it fails as no server without asking', async () => {
    // Arrange
    const store = createAccountStore({ account: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', code: 'no-server' });
  });

  it('given a refused address, when loaded, then it fails with the reason', async () => {
    // Arrange
    const store = createAccountStore({
      account: () => {
        throw new RemoteUnavailableError();
      },
    });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', code: 'remote-unavailable' });
  });

  it('given details shown, when the device signs out, then they are forgotten', async () => {
    // Arrange
    const store = createAccountStore({ account: () => ({ load: () => Promise.resolve(reading) }) });
    await store.getState().load();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });

  it('given a load still running when the device signs out, when it ends, then its details are not shown', async () => {
    // Arrange
    let answer: (value: AccountReading) => void = () => undefined;
    const load = vi.fn(() => new Promise<AccountReading>((resolve) => (answer = resolve)));
    const store = createAccountStore({ account: () => ({ load }) });
    const loading = store.getState().load();

    // Act
    store.getState().forget();
    answer(reading);
    await loading;

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
  });
});
