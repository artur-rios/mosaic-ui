import { InvalidServerAddressError, ServerClient, ServerRemote } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createAppServices, type AppServices } from '../platform/services';
import { memoryPlatform } from '../platform/testing/memory-platform';
import { createAppContext } from './compose';

function services(overrides: Partial<AppServices> = {}): AppServices {
  const base = createAppServices({
    version: '0.1.0',
    buildConfig: { serverUrl: null, googleClientId: null, dropboxAppKey: null, microsoftClientId: null },
    platform: memoryPlatform(),
  });
  return { ...base, ...overrides };
}

const storage = { getItem: () => null, setItem: () => undefined };

describe('createAppContext', () => {
  it("given a server, when the home store checks it, then asks the server remote's about", async () => {
    // Arrange
    const remote = new ServerRemote(
      new ServerClient({
        baseUrl: 'https://api.example.com',
        fetch: () => Promise.resolve(new Response('{"version":"3.0.0"}')),
      }),
    );
    const context = createAppContext(services({ serverUrl: 'https://api.example.com', server: () => remote }), {
      storage,
      systemPrefersDark: false,
    });

    // Act
    await context.stores.home.getState().checkServer();

    // Assert
    expect(context.stores.home.getState().server).toEqual({
      state: 'reachable',
      url: 'https://api.example.com',
      version: '3.0.0',
    });
  });

  it('given a server address that is refused, when checked, then reports it unreachable with the reason', async () => {
    // Arrange
    const context = createAppContext(
      services({
        serverUrl: 'http://api.example.com',
        server: () => {
          throw new InvalidServerAddressError();
        },
      }),
      { storage, systemPrefersDark: false },
    );

    // Act
    await context.stores.home.getState().checkServer();

    // Assert
    expect(context.stores.home.getState().server).toEqual({
      state: 'unreachable',
      url: 'http://api.example.com',
      code: 'invalid-server-address',
    });
  });

  it('given no server and a dark system, when composed, then has the version, no server and the dark theme', () => {
    // Act
    const context = createAppContext(services(), { storage, systemPrefersDark: true });

    // Assert
    expect(context.version).toBe('0.1.0');
    expect(context.stores.home.getState().server).toEqual({ state: 'not-configured' });
    expect(context.stores.theme.getState().theme).toBe('dark');
  });

  it("given the platform's database, when composed, then opens and migrates it at start", async () => {
    // Arrange
    const recordStore = vi.fn(services().recordStore);

    // Act
    const context = createAppContext(services({ recordStore }), { storage, systemPrefersDark: false });

    // Assert
    expect(recordStore).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(context.stores.home.getState().localData).toMatchObject({ state: 'ready' });
    });
  });

  it('given an updater that finds a newer release, when composed, then the update store offers it', async () => {
    // Arrange
    const updater = { check: () => Promise.resolve({ version: '9.0.0', downloadAndInstall: () => Promise.resolve() }) };

    // Act
    const context = createAppContext(services({ updater }), { storage, systemPrefersDark: false });

    // Assert
    await vi.waitFor(() => {
      expect(context.stores.update.getState().status).toEqual({ state: 'available', version: '9.0.0' });
    });
  });
});
