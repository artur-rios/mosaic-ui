import { describe, expect, it } from 'vitest';

import { readBuildConfig } from './build-config';

describe('readBuildConfig', () => {
  it('given VITE_MOSAIC_API_URL at build time, when read, then is the default server', () => {
    // Act
    const config = readBuildConfig({ VITE_MOSAIC_API_URL: 'https://mosaic-api.example.net' });

    // Assert
    expect(config).toEqual({
      serverUrl: 'https://mosaic-api.example.net',
      googleClient: null,
      dropboxAppKey: null,
      dropboxTestApiUrl: null,
    });
  });

  it.each([{}, { VITE_MOSAIC_API_URL: '' }, { VITE_MOSAIC_API_URL: '   ' }])(
    'given no server at build time (%o), when read, then has no default server',
    (env) => {
      // Act
      const config = readBuildConfig(env);

      // Assert
      expect(config).toEqual({ serverUrl: null, googleClient: null, dropboxAppKey: null, dropboxTestApiUrl: null });
    },
  );

  it("given Google's desktop client and its secret at build time, when read, then signs in to Google with them", () => {
    // Act
    const config = readBuildConfig({
      VITE_GOOGLE_DESKTOP_CLIENT_ID: ' desktop-client ',
      VITE_GOOGLE_DESKTOP_CLIENT_SECRET: 'desktop-secret',
    });

    // Assert
    expect(config.googleClient).toEqual({ clientId: 'desktop-client', clientSecret: 'desktop-secret' });
  });

  it.each([{ VITE_GOOGLE_DESKTOP_CLIENT_ID: 'desktop-client' }, { VITE_GOOGLE_DESKTOP_CLIENT_SECRET: 'secret' }])(
    'given only half of the desktop client (%o), when read, then there is no Google client',
    (env) => {
      // Act
      const config = readBuildConfig(env);

      // Assert
      expect(config.googleClient).toBeNull();
    },
  );

  it("given Dropbox's app key and a test build's fake at build time, when read, then connects Dropbox with them (UC-57)", () => {
    // Act
    const config = readBuildConfig({
      VITE_DROPBOX_APP_KEY: ' dropbox-key ',
      VITE_DROPBOX_TEST_API_URL: 'http://127.0.0.1:4180',
    });

    // Assert
    expect(config.dropboxAppKey).toBe('dropbox-key');
    expect(config.dropboxTestApiUrl).toBe('http://127.0.0.1:4180');
  });

  it('given a test Dropbox address off this computer, when read, then it is ignored', () => {
    // Act
    const config = readBuildConfig({ VITE_DROPBOX_TEST_API_URL: 'http://dropbox.example.com' });

    // Assert
    expect(config.dropboxTestApiUrl).toBeNull();
  });
});
