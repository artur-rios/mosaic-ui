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
      microsoftClientId: null,
    });
  });
});
