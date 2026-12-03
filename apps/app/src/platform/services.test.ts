import { InvalidServerAddressError, ServerRemote, type FetchLike } from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import { createAppServices } from './services';
import { memoryPlatform } from './testing/memory-platform';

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
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('web', { fetch }),
    });

    // Act
    const about = await services.server?.().about();

    // Assert
    expect(about).toEqual({ version: '0.9.0' });
    expect(fetch).toHaveBeenCalledWith('https://mosaic-api.example.com/api/about', expect.anything());
  });

  it('given a configured server, when its remote is asked for twice, then answers the same remote', () => {
    // Arrange
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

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
      platform: memoryPlatform('desktop'),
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
      platform: memoryPlatform('android'),
    });

    // Assert
    expect(services).toMatchObject({ version: '0.1.0', platform: 'android', serverUrl: null, server: null });
  });

  it("given the platform's database, when the record store is asked for, then it is migrated once and shared", async () => {
    // Arrange
    const platform = memoryPlatform();
    const openSqlExecutor = vi.spyOn(platform, 'openSqlExecutor');
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const [first, second] = await Promise.all([services.recordStore(), services.recordStore()]);

    // Assert
    expect(second).toBe(first);
    expect(await first.schemaVersion()).toBeGreaterThan(0);
    expect(openSqlExecutor).toHaveBeenCalledTimes(1);
  });

  it('given a database that failed to open, when asked for again, then tries again', async () => {
    // Arrange
    const platform = memoryPlatform();
    const working = platform.openSqlExecutor;
    platform.openSqlExecutor = vi
      .fn<typeof working>()
      .mockRejectedValueOnce(new Error('Another tab holds the database.'))
      .mockImplementation(working);
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const first = services.recordStore();
    await expect(first).rejects.toThrow('Another tab holds the database.');
    const second = await services.recordStore();

    // Assert
    expect(await second.schemaVersion()).toBeGreaterThan(0);
  });

  it("given the platform's stores, when asked for, then answers the platform's vault, secrets and notifier", async () => {
    // Arrange
    const platform = memoryPlatform();
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform });

    // Act
    const vault = await services.vaultStore();
    const secrets = await services.secureStorage();

    // Assert
    expect(await vault.list()).toEqual([]);
    expect(await secrets.get('vault-key')).toBeNull();
    expect(services.notifier).toBe(platform.notifier);
  });

  it('given a platform with an updater, when composed, then answers it, and none where there is no updater', () => {
    // Arrange
    const updater = { check: () => Promise.resolve(null) };

    // Act
    const desktop = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      platform: memoryPlatform('desktop', { updater }),
    });
    const web = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(desktop.updater).toBe(updater);
    expect(web.updater).toBeNull();
  });
});
