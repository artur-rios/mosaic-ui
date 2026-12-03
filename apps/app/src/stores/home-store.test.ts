import { RemoteUnavailableError, SchemaTooNewError } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { createHomeStore } from './home-store';

const URL = 'https://mosaic-api.example.com';
const openRecordStore = () => Promise.resolve({ schemaVersion: () => Promise.resolve(1) });

describe('home store', () => {
  it('given no configured server, when created and checked, then says so and asks nothing', async () => {
    // Arrange
    const store = createHomeStore({ serverUrl: null, aboutServer: null, openRecordStore });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'not-configured' });
  });

  it('given a configured server, when created, then is checking it', () => {
    // Act
    const store = createHomeStore({
      serverUrl: URL,
      aboutServer: () => Promise.resolve({ version: '1.0.0' }),
      openRecordStore,
    });

    // Assert
    expect(store.getState().server).toEqual({ state: 'checking', url: URL });
  });

  it('given a server that answers, when checked, then reports it reachable with its version', async () => {
    // Arrange
    const store = createHomeStore({
      serverUrl: URL,
      aboutServer: () => Promise.resolve({ version: '1.2.3' }),
      openRecordStore,
    });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'reachable', url: URL, version: '1.2.3' });
  });

  it('given a server that cannot be reached, when checked, then reports it unreachable with the reason', async () => {
    // Arrange
    const store = createHomeStore({
      serverUrl: URL,
      aboutServer: () => Promise.reject(new RemoteUnavailableError()),
      openRecordStore,
    });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'unreachable', url: URL, code: 'remote-unavailable' });
  });

  it("given a failure that is not Mosaic's, when checked, then reports it unreachable as unexpected", async () => {
    // Arrange
    const store = createHomeStore({
      serverUrl: URL,
      aboutServer: () => Promise.reject(new Error('boom')),
      openRecordStore,
    });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'unreachable', url: URL, code: 'unexpected' });
  });

  it('given a reachable server, when checked again, then shows it checking until it answers', async () => {
    // Arrange
    let answer: (about: { version: string }) => void = () => undefined;
    const store = createHomeStore({
      serverUrl: URL,
      aboutServer: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      openRecordStore,
    });

    // Act
    const check = store.getState().checkServer();
    const during = store.getState().server;
    answer({ version: '2.0.0' });
    await check;

    // Assert
    expect(during).toEqual({ state: 'checking', url: URL });
    expect(store.getState().server).toEqual({ state: 'reachable', url: URL, version: '2.0.0' });
  });
});

describe('home store, local data', () => {
  it('given a database that opens, when opened, then reports it ready with its schema version', async () => {
    // Arrange
    const store = createHomeStore({
      serverUrl: null,
      aboutServer: null,
      openRecordStore: () => Promise.resolve({ schemaVersion: () => Promise.resolve(3) }),
    });

    // Act
    const during = store.getState().localData;
    await store.getState().openLocalData();

    // Assert
    expect(during).toEqual({ state: 'opening' });
    expect(store.getState().localData).toEqual({ state: 'ready', schemaVersion: 3 });
  });

  it('given a database that cannot be opened, when opened, then reports it failed with the reason', async () => {
    // Arrange
    const store = createHomeStore({
      serverUrl: null,
      aboutServer: null,
      openRecordStore: () => Promise.reject(new SchemaTooNewError()),
    });

    // Act
    await store.getState().openLocalData();

    // Assert
    expect(store.getState().localData).toEqual({ state: 'failed', code: 'schema-too-new' });
  });

  it('given a failure that is not Mosaic’s, when opened, then reports it failed as unexpected', async () => {
    // Arrange
    const store = createHomeStore({
      serverUrl: null,
      aboutServer: null,
      openRecordStore: () => Promise.reject(new Error('quota')),
    });

    // Act
    await store.getState().openLocalData();

    // Assert
    expect(store.getState().localData).toEqual({ state: 'failed', code: 'unexpected' });
  });
});
