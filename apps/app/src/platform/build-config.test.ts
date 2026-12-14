import { describe, expect, it } from 'vitest';

import { readBuildConfig } from './build-config';

describe('readBuildConfig', () => {
  it('given every value, when read, then answers each one trimmed', () => {
    // Arrange
    const env = {
      VITE_MOSAIC_API_URL: ' https://mosaic-api.example.com ',
      VITE_GOOGLE_CLIENT_ID: 'google-client',
      VITE_GOOGLE_DESKTOP_CLIENT_ID: ' google-desktop-client ',
      VITE_GOOGLE_DESKTOP_CLIENT_SECRET: 'google-desktop-secret',
      VITE_DROPBOX_APP_KEY: 'dropbox-key',
      VITE_DROPBOX_TEST_API_URL: 'http://127.0.0.1:4180',
      VITE_MICROSOFT_CLIENT_ID: 'microsoft-client',
    };

    // Act
    const config = readBuildConfig(env);

    // Assert
    expect(config).toEqual({
      serverUrl: 'https://mosaic-api.example.com',
      googleClientId: 'google-client',
      googleDesktopClientId: 'google-desktop-client',
      googleDesktopClientSecret: 'google-desktop-secret',
      dropboxAppKey: 'dropbox-key',
      dropboxTestApiUrl: 'http://127.0.0.1:4180',
      microsoftClientId: 'microsoft-client',
    });
  });

  it('given missing or blank values, when read, then answers null for each', () => {
    // Arrange
    const env = { VITE_MOSAIC_API_URL: '  ', VITE_GOOGLE_CLIENT_ID: '' };

    // Act
    const config = readBuildConfig(env);

    // Assert
    expect(config).toEqual({
      serverUrl: null,
      googleClientId: null,
      googleDesktopClientId: null,
      googleDesktopClientSecret: null,
      dropboxAppKey: null,
      dropboxTestApiUrl: null,
      microsoftClientId: null,
    });
  });

  it('given a test Dropbox address that is not on this computer, when read, then it is ignored and Dropbox itself is reached', () => {
    // Arrange
    const env = { VITE_DROPBOX_APP_KEY: 'dropbox-key', VITE_DROPBOX_TEST_API_URL: 'https://dropbox.example.com' };

    // Act
    const config = readBuildConfig(env);

    // Assert
    expect(config.dropboxTestApiUrl).toBeNull();
  });
});
