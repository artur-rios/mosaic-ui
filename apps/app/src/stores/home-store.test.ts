import { RemoteUnavailableError } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { createHomeStore } from './home-store';

const URL = 'https://mosaic-api.example.com';

describe('home store', () => {
  it('given no configured server, when created and checked, then says so and asks nothing', async () => {
    // Arrange
    const store = createHomeStore({ serverUrl: null, aboutServer: null });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'not-configured' });
  });

  it('given a configured server, when created, then is checking it', () => {
    // Act
    const store = createHomeStore({ serverUrl: URL, aboutServer: () => Promise.resolve({ version: '1.0.0' }) });

    // Assert
    expect(store.getState().server).toEqual({ state: 'checking', url: URL });
  });

  it('given a server that answers, when checked, then reports it reachable with its version', async () => {
    // Arrange
    const store = createHomeStore({ serverUrl: URL, aboutServer: () => Promise.resolve({ version: '1.2.3' }) });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'reachable', url: URL, version: '1.2.3' });
  });

  it('given a server that cannot be reached, when checked, then reports it unreachable with the reason', async () => {
    // Arrange
    const store = createHomeStore({ serverUrl: URL, aboutServer: () => Promise.reject(new RemoteUnavailableError()) });

    // Act
    await store.getState().checkServer();

    // Assert
    expect(store.getState().server).toEqual({ state: 'unreachable', url: URL, code: 'remote-unavailable' });
  });

  it("given a failure that is not Mosaic's, when checked, then reports it unreachable as unexpected", async () => {
    // Arrange
    const store = createHomeStore({ serverUrl: URL, aboutServer: () => Promise.reject(new Error('boom')) });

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
