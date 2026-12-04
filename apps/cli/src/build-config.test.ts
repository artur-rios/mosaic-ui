import { describe, expect, it } from 'vitest';

import { readBuildConfig } from './build-config';

describe('readBuildConfig', () => {
  it('given VITE_MOSAIC_API_URL at build time, when read, then is the default server', () => {
    // Act
    const config = readBuildConfig({ VITE_MOSAIC_API_URL: 'https://mosaic-api.example.net' });

    // Assert
    expect(config).toEqual({ serverUrl: 'https://mosaic-api.example.net' });
  });

  it.each([{}, { VITE_MOSAIC_API_URL: '' }, { VITE_MOSAIC_API_URL: '   ' }])(
    'given no server at build time (%o), when read, then has no default server',
    (env) => {
      // Act
      const config = readBuildConfig(env);

      // Assert
      expect(config).toEqual({ serverUrl: null });
    },
  );
});
