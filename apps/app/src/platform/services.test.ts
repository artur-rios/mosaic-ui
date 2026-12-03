import { InvalidServerAddressError, ServerRemote, type FetchLike } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import { createAppServices } from './services';

const BUILD: BuildConfig = {
  serverUrl: 'https://mosaic-api.example.com',
  googleClientId: null,
  dropboxAppKey: null,
  microsoftClientId: null,
};

describe('createAppServices', () => {
  it('given a configured server, when its remote is used, then requests go through the platform fetch', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{"version":"0.9.0"}', { status: 200 })));
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: { kind: 'web', fetch } });

    // Act
    const about = await services.server?.().about();

    // Assert
    expect(about).toEqual({ version: '0.9.0' });
    expect(fetch).toHaveBeenCalledWith('https://mosaic-api.example.com/api/about', expect.anything());
  });

  it('given a configured server, when its remote is asked for twice, then answers the same remote', () => {
    // Arrange
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: { kind: 'web' } });

    // Act
    const first = services.server?.();
    const second = services.server?.();

    // Assert
    expect(first).toBeInstanceOf(ServerRemote);
    expect(second).toBe(first);
  });

  it('given a server address that is not HTTPS, when its remote is asked for, then fails naming the address', () => {
    // Arrange
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: 'http://mosaic-api.example.com' },
      platform: { kind: 'desktop' },
    });

    // Act
    const act = () => services.server?.();

    // Assert
    expect(act).toThrow(InvalidServerAddressError);
  });

  it('given no configured server, when composed, then has no server and keeps the version and platform', () => {
    // Act
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: { ...BUILD, serverUrl: null },
      platform: { kind: 'android' },
    });

    // Assert
    expect(services).toMatchObject({ version: '0.1.0', platform: 'android', serverUrl: null, server: null });
  });
});
