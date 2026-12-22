import { describe, expect, it } from 'vitest';

import { createFakeServices } from '../testing';
import { about, formatAbout, type AboutReport } from './about';

describe('about', () => {
  it('given the services, when asked, then reports the version, data folder, schema, server and secure storage', async () => {
    // Arrange
    const services = createFakeServices();

    // Act
    const report = await about(services, () => undefined);

    // Assert
    expect(report).toEqual({
      version: '0.1.0',
      dataDir: '/home/user/.local/share/mosaic-cli',
      schemaVersion: 1,
      migrationsApplied: 1,
      server: 'https://mosaic-api.example.net',
      keychain: 'unavailable',
      secureStorage: 'none',
    });
  });

  it('given a key file in use, when asked, then passes its warning on', async () => {
    // Arrange
    const warnings: string[] = [];
    const services = createFakeServices({
      chooseSecureStorage: (warn) => {
        warn('key-file', 'A key file is weaker than a keychain.');
        return Promise.resolve({ keychain: 'unavailable', backend: 'key-file', storage: null });
      },
    });

    // Act
    const report = await about(services, (code) => warnings.push(code));

    // Assert
    expect(report.secureStorage).toBe('key-file');
    expect(warnings).toEqual(['key-file']);
  });
});

describe('formatAbout', () => {
  const report: AboutReport = {
    version: '0.1.0',
    dataDir: '/data',
    schemaVersion: 2,
    migrationsApplied: 0,
    server: null,
    keychain: 'available',
    secureStorage: 'keychain',
  };

  it('given a report, when formatted, then lists each fact on its own line', () => {
    // Act
    const text = formatAbout(report);

    // Assert
    expect(text).toBe(
      [
        'mosaic 0.1.0',
        'Data folder:    /data',
        'Schema version: 2',
        'Server:         none set',
        'Secure storage: the system keychain',
      ].join('\n'),
    );
  });

  it.each<[Partial<AboutReport>, string]>([
    [{ migrationsApplied: 1 }, 'Schema version: 2 (1 migration applied now)'],
    [{ migrationsApplied: 2 }, 'Schema version: 2 (2 migrations applied now)'],
    [{ server: 'https://mosaic-api.example.net' }, 'Server:         https://mosaic-api.example.net'],
    [{ secureStorage: 'key-file' }, 'Secure storage: a key file in the data folder'],
    [
      { secureStorage: 'none', keychain: 'unavailable' },
      'Secure storage: none (no system keychain; MOSAIC_CLI_KEY_FILE=1 opts in to a key file)',
    ],
    [
      { secureStorage: 'none', keychain: 'not-loaded' },
      "Secure storage: none (the keychain's add-on did not load; MOSAIC_CLI_KEY_FILE=1 opts in to a key file)",
    ],
  ])('given %o, when formatted, then says %s', (changes, line) => {
    // Act
    const text = formatAbout({ ...report, ...changes });

    // Assert
    expect(text.split('\n')).toContain(line);
  });
});
