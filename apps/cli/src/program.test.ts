import { NotAvailableYetError } from '@mosaic/core';
import { describe, expect, it } from 'vitest';

import { DataFolderUnusableError } from './platform/errors';
import { run } from './program';
import { createFakeServices } from './testing';
import type { Services } from './services';

async function mosaic(argv: string[], services: Services = createFakeServices()) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = await run(argv, {
    services,
    streams: { stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) },
  });
  return { exitCode, stdout: stdout.join(''), stderr: stderr.join('') };
}

describe('mosaic', () => {
  it.each([['--version'], ['-V']])('given %s, when run, then prints the version and exits 0', async (flag) => {
    // Act
    const result = await mosaic([flag]);

    // Assert
    expect(result).toEqual({ exitCode: 0, stdout: '0.1.0\n', stderr: '' });
  });

  it('given --help, when run, then prints the usage with every command and the global options', async () => {
    // Act
    const result = await mosaic(['--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic [options] [command]');
    expect(result.stdout).toContain('--json');
    expect(result.stdout).toContain('about');
    expect(result.stderr).toBe('');
  });

  it("given a command's --help, when run, then prints its usage with the global options", async () => {
    // Act
    const result = await mosaic(['about', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic about [options]');
    expect(result.stdout).toContain('--json');
  });

  it('given about --json, when run, then prints its report as JSON on stdout and exits 0', async () => {
    // Act
    const result = await mosaic(['about', '--json']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toEqual({
      version: '0.1.0',
      dataDir: '/home/user/.local/share/mosaic-cli',
      schemaVersion: 1,
      migrationsApplied: 1,
      server: 'https://mosaic-api.example.net',
      keychain: 'unavailable',
      secureStorage: 'none',
    });
  });

  it('given --json before the command, when run, then answers in JSON too', async () => {
    // Act
    const result = await mosaic(['--json', 'about']);

    // Assert
    expect(JSON.parse(result.stdout)).toMatchObject({ version: '0.1.0' });
  });

  it('given about, when run, then prints its report as text', async () => {
    // Act
    const result = await mosaic(['about']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout.split('\n')[0]).toBe('mosaic 0.1.0');
  });

  it('given a warning in JSON mode, when run, then it goes to stderr as JSON and stdout keeps the result alone', async () => {
    // Arrange
    const services = createFakeServices({
      chooseSecureStorage: (warn) => {
        warn('key-file', 'A key file is weaker than a keychain.');
        return Promise.resolve({ keychain: 'unavailable', backend: 'key-file', storage: null });
      },
    });

    // Act
    const result = await mosaic(['about', '--json'], services);

    // Assert
    expect(JSON.parse(result.stdout)).toMatchObject({ secureStorage: 'key-file' });
    expect(JSON.parse(result.stderr)).toEqual({
      warning: { code: 'key-file', message: 'A key file is weaker than a keychain.' },
    });
  });

  it('given a failing command in JSON mode, when run, then prints the error JSON on stderr and its exit status', async () => {
    // Arrange
    const services = createFakeServices({
      openDataFolder: () => Promise.reject(new DataFolderUnusableError('/data')),
    });

    // Act
    const result = await mosaic(['about', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(4);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'data-folder-unusable', message: 'The data folder /data cannot be used.' },
    });
  });

  it('given a failing command in text mode, when run, then prints the error on stderr', async () => {
    // Arrange
    const services = createFakeServices({
      openDataFolder: () => Promise.reject(new NotAvailableYetError('Something', 'UC-70')),
    });

    // Act
    const result = await mosaic(['about'], services);

    // Assert
    expect(result).toEqual({
      exitCode: 3,
      stdout: '',
      stderr: 'error: Something is not available yet: it comes with UC-70.\n',
    });
  });

  it('given an unexpected failure, when run, then reports it without its details', async () => {
    // Arrange
    const services = createFakeServices({ openDataFolder: () => Promise.reject(new Error('secret detail')) });

    // Act
    const result = await mosaic(['about', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'internal', message: 'An unexpected error stopped the command.' },
    });
  });

  it.each([
    [['nope', '--json'], "unknown command 'nope'"],
    [['about', '--json', '--bogus'], "unknown option '--bogus'"],
    [['about', 'extra', '--json'], "too many arguments for 'about'. Expected 0 arguments but got 1: extra."],
  ])('given the wrong command line %o in JSON mode, when run, then fails as a usage error', async (argv, message) => {
    // Act
    const result = await mosaic(argv);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({ error: { code: 'usage', message } });
  });

  it('given the wrong command line in text mode, when run, then prints the problem and exits 2', async () => {
    // Act
    const result = await mosaic(['nope']);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("error: unknown command 'nope'");
  });

  it('given no command, when run, then prints the usage on stderr and exits 2', async () => {
    // Act
    const result = await mosaic([]);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage: mosaic');
  });

  it('given no command in JSON mode, when run, then fails as a usage error naming --help', async () => {
    // Act
    const result = await mosaic(['--json']);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'usage', message: 'A command is needed: see mosaic --help.' },
    });
  });
});
