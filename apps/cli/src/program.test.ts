import {
  CredentialsWrongError,
  GoogleEmailUnverifiedError,
  NotAvailableYetError,
  DeviceSessionStore,
  ResetLinkUnusableError,
  SessionEndedError,
  type DeviceSession,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { DataFolderUnusableError } from './platform/errors';
import { EXIT_CODES } from './output';
import { run } from './program';
import type { Terminal } from './platform/terminal';
import { createFakeServices } from './testing';
import type { Services, SignInAccounts } from './services';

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

const SESSION: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

function signInServices(
  signIn = () => Promise.resolve({ kind: 'signed-in' as const, session: SESSION, hasVault: false }),
) {
  const terminal: Terminal = {
    interactive: true,
    ask: () => Promise.reject(new Error('asked')),
    readStdin: () => Promise.resolve('an old password\n'),
  };
  return createFakeServices({
    terminal,
    accounts: () => ({
      signIn,
      verifyTwoFactor: () => Promise.reject(new Error()),
      resendTwoFactorCode: () => Promise.resolve(),
      signInWithGoogle: () => Promise.reject(new Error()),
    }),
    chooseSecureStorage: () =>
      Promise.resolve({ keychain: 'available', backend: 'keychain', storage: new MemorySecureStorage() }),
  });
}

describe('mosaic sign-in', () => {
  it('given sign-in --help, when run, then lists its options and --no-input', async () => {
    // Act
    const result = await mosaic(['sign-in', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of [
      '--email',
      '--password-stdin',
      '--code',
      '--recovery-code',
      '--google',
      '--invitation-code',
      '--no-input',
      '--json',
    ]) {
      expect(result.stdout).toContain(option);
    }
  });

  it('given sign-in --json with the password on standard input, when run, then prints the device and exits 0', async () => {
    // Act
    const result = await mosaic(
      ['sign-in', '--json', '--email', 'ada@example.com', '--password-stdin'],
      signInServices(),
    );

    // Assert
    expect(result).toEqual({
      exitCode: 0,
      stdout: `${JSON.stringify({ accountId: 'account', deviceId: 'device', hasVault: false })}\n`,
      stderr: '',
    });
  });

  it.each([
    [['--no-input', 'sign-in', '--json', '--password-stdin']],
    [['sign-in', '--json', '--password-stdin', '--no-input']],
  ])('given %o without an email, when run, then fails naming --email and exits 2 (FR-CL-10)', async (argv) => {
    // Act
    const result = await mosaic(argv, signInServices());

    // Assert
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'usage', message: 'The email is missing: pass --email.' },
    });
  });

  it('given wrong credentials, when signed in with --json, then prints the error and exits 8', async () => {
    // Arrange
    const services = signInServices(() => Promise.reject(new CredentialsWrongError()));

    // Act
    const result = await mosaic(['sign-in', '--json', '--email', 'ada@example.com', '--password-stdin'], services);

    // Assert
    expect(result.exitCode).toBe(8);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'credentials-wrong', message: 'The email or password is wrong.' },
    });
  });
});

describe('mosaic sign-in --google', () => {
  it('given --google with --no-input, when run, then fails saying a browser is needed and exits 2 (FR-CL-10)', async () => {
    // Act
    const result = await mosaic(['--no-input', 'sign-in', '--json', '--google'], {
      ...signInServices(),
      google: () => Promise.reject(new Error('Google was asked')),
    });

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'usage' } });
  });

  it('given --google and Google refusing an unverified email, when run, then fails with its code and exits 8', async () => {
    // Arrange
    const services = signInServices();

    // Act
    const result = await mosaic(['sign-in', '--json', '--google'], {
      ...services,
      google: (_nonce, show) => {
        show('https://accounts.google.com/o/oauth2/v2/auth?client_id=c');
        return Promise.resolve('google.id.token');
      },
      accounts: (): SignInAccounts => ({
        signIn: () => Promise.reject(new Error()),
        verifyTwoFactor: () => Promise.reject(new Error()),
        resendTwoFactorCode: () => Promise.resolve(),
        signInWithGoogle: () => Promise.reject(new GoogleEmailUnverifiedError()),
      }),
    });

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    const lines = result.stderr
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);
    expect(lines[0]).toMatchObject({ warning: { code: 'open-in-browser' } });
    expect(lines[1]).toMatchObject({ error: { code: 'google-email-unverified' } });
  });
});

function passwordResetServices(resetPassword = () => Promise.resolve(), stdin = 'a brand new password\n') {
  const terminal: Terminal = {
    interactive: false,
    ask: () => Promise.reject(new Error('asked')),
    readStdin: () => Promise.resolve(stdin),
  };
  return createFakeServices({
    terminal,
    passwordReset: () => ({ requestPasswordReset: () => Promise.resolve(), resetPassword }),
  });
}

describe('mosaic forgot-password and reset-password (UC-04)', () => {
  it('given --help, when run, then lists both commands', async () => {
    // Act
    const result = await mosaic(['--help']);

    // Assert
    expect(result.stdout).toContain('forgot-password');
    expect(result.stdout).toContain('reset-password');
  });

  it.each([
    ['forgot-password', ['--email']],
    ['reset-password', ['--token', '--password-stdin']],
  ])('given %s --help, when run, then lists its options and --no-input', async (command, options) => {
    // Act
    const result = await mosaic([command, '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of [...options, '--no-input', '--json']) {
      expect(result.stdout).toContain(option);
    }
  });

  it('given forgot-password --json, when run, then prints that the request was made and exits 0', async () => {
    // Act
    const result = await mosaic(['forgot-password', '--json', '--email', 'ada@example.com'], passwordResetServices());

    // Assert
    expect(result).toEqual({ exitCode: 0, stdout: `${JSON.stringify({ requested: true })}\n`, stderr: '' });
  });

  it('given forgot-password without --json, when run, then says a link may be on its way', async () => {
    // Act
    const result = await mosaic(['forgot-password', '--email', 'ada@example.com'], passwordResetServices());

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('a link to reset its password is on its way');
  });

  it('given reset-password --json with the password on standard input, when run, then prints the change and exits 0', async () => {
    // Act
    const result = await mosaic(
      ['reset-password', '--json', '--no-input', '--token', 'reset-token', '--password-stdin'],
      passwordResetServices(),
    );

    // Assert
    expect(result).toEqual({
      exitCode: 0,
      stdout: `${JSON.stringify({ passwordChanged: true, vaultPassphraseChanged: false })}\n`,
      stderr: '',
    });
  });

  it('given reset-password without --json, when run, then says the vault passphrase did not change', async () => {
    // Act
    const result = await mosaic(
      ['reset-password', '--token', 'reset-token', '--password-stdin'],
      passwordResetServices(),
    );

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Your vault passphrase has not');
  });

  it('given a link that no longer works, when reset-password runs with --json, then prints the error and exits 8', async () => {
    // Act
    const result = await mosaic(
      ['reset-password', '--json', '--token', 'used-token', '--password-stdin'],
      passwordResetServices(() => Promise.reject(new ResetLinkUnusableError())),
    );

    // Assert
    expect(result.exitCode).toBe(8);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'reset-link-unusable', message: 'This link no longer works. Ask for a new one.' },
    });
  });

  it('given reset-password --no-input without --token, when run, then fails naming --token and exits 2', async () => {
    // Act
    const result = await mosaic(
      ['--no-input', 'reset-password', '--json', '--password-stdin'],
      passwordResetServices(),
    );

    // Assert
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'usage' } });
  });
});

describe('mosaic session renew (UC-05)', () => {
  const stored: DeviceSession = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2026-12-04T12:15:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
  };

  async function sessionServices(renew: () => Promise<DeviceSession>): Promise<Services> {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(stored);
    return createFakeServices({
      sessions: () => ({ renewSession: renew }),
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
  }

  it('given session renew --help, when run, then describes it with --json', async () => {
    // Act
    const result = await mosaic(['session', 'renew', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('renew the device session now');
    expect(result.stdout).toContain('--json');
  });

  it('given session renew --json, when run, then prints the expiries without a token and exits 0', async () => {
    // Arrange
    const services = await sessionServices(() =>
      Promise.resolve({ ...stored, accessToken: 'access-2', renewalToken: 'renewal-2' }),
    );

    // Act
    const result = await mosaic(['session', 'renew', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      accountId: 'account',
      deviceId: 'device',
      accessTokenExpiresAt: '2026-12-04T12:15:00Z',
      renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
    });
    expect(result.stdout).not.toContain('access-2');
    expect(result.stdout).not.toContain('renewal-2');
  });

  it('given an ended session, when session renew runs with --json, then says to sign in again and exits 7 (AF-01)', async () => {
    // Arrange
    const services = await sessionServices(() => Promise.reject(new SessionEndedError()));

    // Act
    const result = await mosaic(['session', 'renew', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.signInNeeded);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'session-ended', message: "This device's session has ended. Sign in again." },
    });
  });
});
