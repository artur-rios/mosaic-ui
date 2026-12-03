import { describe, expect, it } from 'vitest';

import { resolveDataDir } from './data-dir';

describe('resolveDataDir', () => {
  it('given MOSAIC_CLI_DATA_DIR, when resolved, then answers it on any platform', () => {
    // Act
    const dataDir = resolveDataDir({
      env: { MOSAIC_CLI_DATA_DIR: '/tmp/mosaic-test', XDG_DATA_HOME: '/xdg', APPDATA: 'C:\\AppData' },
      platform: 'win32',
      homedir: '/home/user',
    });

    // Assert
    expect(dataDir).toBe('/tmp/mosaic-test');
  });

  it('given Linux with XDG_DATA_HOME, when resolved, then answers the mosaic-cli folder in it', () => {
    // Act
    const dataDir = resolveDataDir({ env: { XDG_DATA_HOME: '/data' }, platform: 'linux', homedir: '/home/user' });

    // Assert
    expect(dataDir).toBe('/data/mosaic-cli');
  });

  it.each([
    ['unset', {}],
    ['empty', { XDG_DATA_HOME: '' }],
    ['relative, which the XDG specification says to ignore', { XDG_DATA_HOME: 'relative/data' }],
  ])('given Linux with XDG_DATA_HOME %s, when resolved, then answers ~/.local/share/mosaic-cli', (_case, env) => {
    // Act
    const dataDir = resolveDataDir({ env, platform: 'linux', homedir: '/home/user' });

    // Assert
    expect(dataDir).toBe('/home/user/.local/share/mosaic-cli');
  });

  it('given Windows, when resolved, then answers the mosaic-cli folder in %APPDATA%', () => {
    // Act
    const dataDir = resolveDataDir({
      env: { APPDATA: 'C:\\Users\\user\\AppData\\Roaming' },
      platform: 'win32',
      homedir: 'C:\\Users\\user',
    });

    // Assert
    expect(dataDir).toBe('C:\\Users\\user\\AppData\\Roaming\\mosaic-cli');
  });

  it('given Windows without %APPDATA%, when resolved, then answers the roaming folder in the home folder', () => {
    // Act
    const dataDir = resolveDataDir({ env: {}, platform: 'win32', homedir: 'C:\\Users\\user' });

    // Assert
    expect(dataDir).toBe('C:\\Users\\user\\AppData\\Roaming\\mosaic-cli');
  });

  it('given an empty MOSAIC_CLI_DATA_DIR, when resolved, then ignores it', () => {
    // Act
    const dataDir = resolveDataDir({ env: { MOSAIC_CLI_DATA_DIR: '' }, platform: 'linux', homedir: '/home/user' });

    // Assert
    expect(dataDir).toBe('/home/user/.local/share/mosaic-cli');
  });
});
