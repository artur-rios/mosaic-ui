import {
  AccountEmailUnknownError,
  AgentDeviceRefusedError,
  CalendarFeedError,
  CredentialsWrongError,
  GoogleEmailUnverifiedError,
  MovedVaultRecord,
  MoveRecords,
  NotAvailableYetError,
  DeviceSessionStore,
  ReauthenticationFailedError,
  RemoteUnavailableError,
  ResetLinkUnusableError,
  SERVER_MESSAGES,
  SessionEndedError,
  SubscriptionExistsError,
  VaultKeyStore,
  type AccountDetails,
  type AccountDevice,
  type CloseAccountResult,
  type DeviceSession,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemoryRemote,
  MemorySecureStorage,
  MemoryVaultStore,
  unlockedVault,
  FakeDropbox,
} from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { makeInbox } from './commands/project';
import type { TaskReport, TasksReport } from './commands/task';
import { DataFolderUnusableError } from './platform/errors';
import { EXIT_CODES } from './output';
import { COMMAND_DOCS } from './command-docs';
import { Output } from './output';
import { createProgram, run } from './program';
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
    [['frobnicate', '--json'], "unknown command 'frobnicate'"],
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
    const result = await mosaic(['frobnicate']);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("error: unknown command 'frobnicate'");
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

describe('mosaic sign-out (UC-06)', () => {
  const stored: DeviceSession = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };

  async function signOutServices(options: { pending?: number; endSession?: () => Promise<void> } = {}) {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(stored);
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      signedIn: () => ({
        signOut: options.endSession ?? (() => Promise.resolve()),
        account: () => Promise.reject(new Error('Not expected.')),
        closeAccount: () => Promise.reject(new Error('Not expected.')),
      }),
      pendingUploads: { count: () => Promise.resolve(options.pending ?? 0) },
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
    return { services, storage };
  }

  it('given sign-out --help, when run, then describes it with --yes and --json', async () => {
    // Act
    const result = await mosaic(['sign-out', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('sign this CLI out');
    expect(result.stdout).toContain('--yes');
    expect(result.stdout).toContain('--json');
  });

  it('given a signed-in CLI, when sign-out runs with --json, then prints that the session ended, holds no token and exits 0', async () => {
    // Arrange
    const { services, storage } = await signOutServices();

    // Act
    const result = await mosaic(['sign-out', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ signedOut: true, serverSession: 'ended' });
    expect(result.stdout + result.stderr).not.toContain('access-1');
    expect(await new DeviceSessionStore(storage).load()).toBeNull();
  });

  it('given the server unreachable, when sign-out runs, then it signs out and says the session is left to expire (AF-02)', async () => {
    // Arrange
    const { services } = await signOutServices({ endSession: () => Promise.reject(new RemoteUnavailableError()) });

    // Act
    const result = await mosaic(['sign-out'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('The server could not be reached');
  });

  it('given changes waiting, when sign-out runs with --json --no-input, then fails naming --yes, exits 2 and signs nothing out (FR-CL-10, AF-01)', async () => {
    // Arrange
    const { services, storage } = await signOutServices({ pending: 2 });

    // Act
    const result = await mosaic(['sign-out', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'usage', message: '2 changes have not been uploaded yet. Pass --yes to sign out anyway.' },
    });
    expect(result.stdout).toBe('');
    expect(await new DeviceSessionStore(storage).load()).toEqual(stored);
  });

  it('given changes waiting, when sign-out runs with --yes --json --no-input, then it signs out', async () => {
    // Arrange
    const { services } = await signOutServices({ pending: 2 });

    // Act
    const result = await mosaic(['sign-out', '--yes', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ signedOut: true, serverSession: 'ended' });
  });

  it('given changes waiting at a terminal, when the person says no, then nothing is signed out and it exits 1 (AF-01)', async () => {
    // Arrange
    const { services, storage } = await signOutServices({ pending: 1 });
    const terminal: Terminal = {
      interactive: true,
      ask: () => Promise.resolve('n'),
      readStdin: () => Promise.resolve(''),
    };

    // Act
    const result = await mosaic(['sign-out', '--json'], { ...services, terminal });

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.failure);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'sign-out-cancelled', message: 'Nothing was signed out.' },
    });
    expect(await new DeviceSessionStore(storage).load()).toEqual(stored);
  });
});

describe('mosaic subscribe and mosaic subscription (UC-72)', () => {
  const stored: DeviceSession = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const checkout = {
    transactionId: 'txn_01hv8wptq8987qeep44cyrewp9',
    checkoutUrl: 'https://mosaic.example.com/checkout?_ptxn=txn_01hv8wptq8987qeep44cyrewp9',
  };
  const portalLinks = {
    overview: 'https://customer-portal.paddle.com/cpl_01j7zbyqs3vah3aafp4jf62qaw?action=overview&token=pga_x',
    cancel: 'https://customer-portal.paddle.com/cpl_01j7zbyqs3vah3aafp4jf62qaw?action=cancel_subscription&token=pga_x',
    updatePaymentMethod: null,
  };

  async function billingServices(startCheckout: () => Promise<typeof checkout>, interactive = true) {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(stored);
    const opened: string[] = [];
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      billing: () => ({
        startCheckout,
        read: () => Promise.resolve({ paymentsEnabled: true, subscription: null, firstPaidAt: null }),
        previewChange: () => Promise.reject(new Error('Not asked.')),
        changePlan: () => Promise.reject(new Error('Not asked.')),
        keepPlan: () => Promise.reject(new Error('Not asked.')),
        openPortal: () => Promise.resolve(portalLinks),
      }),
      openUrl: (url) => {
        opened.push(url);
        return Promise.resolve(true);
      },
      terminal: {
        interactive,
        ask: () => Promise.reject(new Error('Asked.')),
        readStdin: () => Promise.resolve(''),
      },
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
    return { services, opened };
  }

  it('given subscribe --help, when run, then describes it with its JSON shape, its refusals and examples', async () => {
    // Act
    const result = await mosaic(['subscribe', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('"checkoutUrl"');
    expect(result.stdout).toContain('subscription-exists');
    expect(result.stdout).toContain('mosaic subscribe sync-plus --period yearly');
  });

  it('given a plan and --json, when subscribe runs at a terminal, then prints the checkout and opens no browser', async () => {
    // Arrange
    const { services, opened } = await billingServices(() => Promise.resolve(checkout));

    // Act
    const result = await mosaic(['subscribe', 'sync-plus', '--period', 'yearly', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      server: 'https://mosaic-api.example.net',
      plan: 'SyncPlus',
      period: 'Yearly',
      ...checkout,
      browserOpened: false,
    });
    expect(opened).toEqual([]);
  });

  it.each<[string[], boolean, string[]]>([
    [[], true, [checkout.checkoutUrl]],
    [['--no-browser'], true, []],
    [[], false, []],
  ])(
    'given %j at a terminal %s, when subscribe runs, then the browser opens only at a terminal',
    async (flags, interactive, expected) => {
      // Arrange
      const { services, opened } = await billingServices(() => Promise.resolve(checkout), interactive);

      // Act
      const result = await mosaic(['subscribe', 'sync', '--period', 'monthly', ...flags], services);

      // Assert
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(checkout.checkoutUrl);
      expect(opened).toEqual(expected);
    },
  );

  it('given no period, when subscribe runs, then it is a usage error', async () => {
    // Act
    const result = await mosaic(['subscribe', 'sync', '--json']);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
  });

  it('given a live plan, when subscribe runs, then it refuses naming why and exits 8 (AF-04)', async () => {
    // Arrange
    const { services } = await billingServices(() => Promise.reject(new SubscriptionExistsError()));

    // Act
    const result = await mosaic(['subscribe', 'sync', '--period', 'monthly', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'subscription-exists' } });
  });

  it('given no plan, when subscription runs with --json, then prints that there is none', async () => {
    // Arrange
    const { services } = await billingServices(() => Promise.resolve(checkout));

    // Act
    const result = await mosaic(['subscription', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      server: 'https://mosaic-api.example.net',
      paymentsEnabled: true,
      subscription: null,
      firstPaidAt: null,
    });
  });

  it('given subscription portal --help, when run, then describes it with its JSON shape, its refusals and examples (UC-74)', async () => {
    // Act
    const result = await mosaic(['subscription', 'portal', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('"updatePaymentMethod"');
    expect(result.stdout).toContain('no-paid-subscription');
    expect(result.stdout).toContain('portal-unavailable');
    expect(result.stdout).toContain('mosaic subscription portal --cancel');
  });

  it('given --cancel and --json, when subscription portal runs, then prints the links with cancelling first and opens no browser', async () => {
    // Arrange
    const { services, opened } = await billingServices(() => Promise.resolve(checkout));

    // Act
    const result = await mosaic(['subscription', 'portal', '--cancel', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      server: 'https://mosaic-api.example.net',
      ...portalLinks,
      opened: 'cancel',
      browserOpened: false,
      refundUntil: null,
    });
    expect(opened).toEqual([]);
  });

  it.each<[string[], boolean, string[]]>([
    [[], true, [portalLinks.overview]],
    [['--cancel'], true, [portalLinks.cancel]],
    [['--no-browser'], true, []],
    [[], false, []],
  ])(
    'given %j at a terminal %s, when subscription portal runs, then the browser opens only at a terminal',
    async (flags, interactive, expected) => {
      // Arrange
      const { services, opened } = await billingServices(() => Promise.resolve(checkout), interactive);

      // Act
      const result = await mosaic(['subscription', 'portal', ...flags], services);

      // Assert
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(portalLinks.overview);
      expect(opened).toEqual(expected);
    },
  );

  it('given --payment-method that Paddle gave no link to, when subscription portal runs, then the overview is given with a warning', async () => {
    // Arrange
    const { services } = await billingServices(() => Promise.resolve(checkout));

    // Act
    const result = await mosaic(['subscription', 'portal', '--payment-method', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ opened: 'overview' });
    expect(result.stderr).toContain('portal-link-missing');
  });

  it('given --cancel and --payment-method, when subscription portal runs, then it is a usage error', async () => {
    // Arrange
    const { services } = await billingServices(() => Promise.resolve(checkout));

    // Act
    const result = await mosaic(['subscription', 'portal', '--cancel', '--payment-method', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
  });
});

describe('mosaic account (UC-07)', () => {
  const stored: DeviceSession = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };
  const details: AccountDetails = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    createdAt: '2026-12-01T09:30:00+00:00',
    plan: null,
    storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
  };

  async function accountServices(read: () => Promise<AccountDetails>) {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(stored);
    return createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      signedIn: () => ({
        signOut: () => Promise.reject(new Error('Not expected.')),
        account: read,
        closeAccount: () => Promise.reject(new Error('Not expected.')),
      }),
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
  }

  it('given plans --help, when run, then describes it with its JSON shape and examples (UC-71)', async () => {
    // Act
    const result = await mosaic(['plans', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('show the plans of the server');
    expect(result.stdout).toContain('"paymentsEnabled"');
    expect(result.stdout).toContain('mosaic plans --json');
  });

  it('given a server without payments, when plans runs with --json, then prints its limits and exits 0 (UC-71 AF-01)', async () => {
    // Arrange
    const offer = {
      paymentsEnabled: false,
      usdBeforeTax: true,
      plans: [],
      limits: { quotaBytes: null, itemBytes: 1024 },
    };
    const services = createFakeServices({ serverOffer: () => ({ read: () => Promise.resolve(offer) }) });

    // Act
    const result = await mosaic(['plans', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ server: 'https://mosaic-api.example.net', ...offer });
    expect(result.stderr).toBe('');
  });

  it('given the server unreachable, when plans runs with --json, then the plans cannot be shown now and it exits 6 (UC-71 AF-02)', async () => {
    // Arrange
    const services = createFakeServices({
      serverOffer: () => ({ read: () => Promise.reject(new RemoteUnavailableError()) }),
    });

    // Act
    const result = await mosaic(['plans', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteUnreachable);
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'remote-unavailable',
        message: 'The plans cannot be shown now: the server at https://mosaic-api.example.net cannot be reached.',
      },
    });
    expect(result.stdout).toBe('');
  });

  it('given account --help, when run, then describes it with --json', async () => {
    // Act
    const result = await mosaic(['account', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("show the account's name, email");
    expect(result.stdout).toContain('--json');
  });

  it('given a signed-in CLI, when account runs with --json, then prints the details, holds no token and exits 0', async () => {
    // Arrange
    const services = await accountServices(() => Promise.resolve(details));

    // Act
    const result = await mosaic(['account', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ...details, current: true });
    expect(result.stdout + result.stderr).not.toContain('access-1');
    expect(result.stderr).toBe('');
  });

  it('given a signed-in CLI, when account runs, then prints the details as text', async () => {
    // Arrange
    const services = await accountServices(() => Promise.resolve(details));

    // Act
    const result = await mosaic(['account'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Name:     Ada Lovelace');
    expect(result.stdout).toContain('Storage:  0 B stored, no limit');
  });

  it('given an agent device, when account runs with --json, then fails as refused and exits 8', async () => {
    // Arrange
    const services = await accountServices(() => Promise.reject(new AgentDeviceRefusedError()));

    // Act
    const result = await mosaic(['account', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'agent-device-refused', message: 'An agent device cannot read the account. Use a full device.' },
    });
    expect(result.stdout).toBe('');
  });

  it('given the server unreachable and nothing kept, when account runs, then exits 6', async () => {
    // Arrange
    const services = await accountServices(() => Promise.reject(new RemoteUnavailableError()));

    // Act
    const result = await mosaic(['account', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteUnreachable);
  });
});

describe('mosaic account close (UC-08)', () => {
  const stored: DeviceSession = {
    accountId: 'account',
    deviceId: 'device',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };

  async function closeServices(close: () => Promise<CloseAccountResult>, stdin = 'correct horse battery\n') {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(stored);
    const terminal: Terminal = {
      interactive: false,
      ask: () => Promise.reject(new Error('Not expected.')),
      readStdin: () => Promise.resolve(stdin),
    };
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      signedIn: () => ({
        signOut: () => Promise.reject(new Error('Not expected.')),
        account: () => Promise.reject(new Error('Not expected.')),
        closeAccount: close,
      }),
      terminal,
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
    return { services, storage };
  }

  it('given account close --help, when run, then describes it with its options', async () => {
    // Act
    const result = await mosaic(['account', 'close', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('close the account');
    for (const option of ['--yes', '--password-stdin', '--code', '--recovery-code', '--google']) {
      expect(result.stdout).toContain(option);
    }
  });

  it('given account --help, when run, then lists close as its command', async () => {
    // Act
    const result = await mosaic(['account', '--help']);

    // Assert
    expect(result.stdout).toContain('close');
  });

  it('given --yes and the password on standard input, when account close runs with --json, then prints that it closed, holds no secret and exits 0', async () => {
    // Arrange
    const { services, storage } = await closeServices(() => Promise.resolve({ kind: 'closed' }));

    // Act
    const result = await mosaic(['account', 'close', '--json', '--no-input', '--yes', '--password-stdin'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ closed: true });
    expect(result.stdout + result.stderr).not.toMatch(/access-1|correct horse/u);
    expect(await new DeviceSessionStore(storage).load()).toBeNull();
  });

  it('given --no-input without --yes, when account close runs, then fails naming --yes, exits 2 and deletes nothing (FR-CL-10)', async () => {
    // Arrange
    const { services, storage } = await closeServices(() => Promise.reject(new Error('Not expected.')));

    // Act
    const result = await mosaic(['account', 'close', '--json', '--no-input', '--password-stdin'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect((JSON.parse(result.stderr) as { error: { message: string } }).error.message).toMatch(/Pass --yes/u);
    expect(await new DeviceSessionStore(storage).load()).toEqual(stored);
  });

  it.each<[string, Error, number, string]>([
    [
      'a wrong password (AF-01)',
      new ReauthenticationFailedError('password-wrong', SERVER_MESSAGES.closePasswordWrong),
      EXIT_CODES.remoteRefused,
      'reauthentication-failed',
    ],
    [
      'an agent device',
      new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotClose),
      EXIT_CODES.remoteRefused,
      'agent-device-refused',
    ],
    ['an email not known yet', new AccountEmailUnknownError(), EXIT_CODES.signInNeeded, 'account-email-unknown'],
    ['Heimdall unavailable (AF-03)', new RemoteUnavailableError(), EXIT_CODES.remoteUnreachable, 'remote-unavailable'],
  ])(
    'given %s, when account close runs with --json, then fails with its code and exit status',
    async (_, error, exitCode, code) => {
      // Arrange
      const { services, storage } = await closeServices(() => Promise.reject(error));

      // Act
      const result = await mosaic(['account', 'close', '--json', '--yes', '--password-stdin'], services);

      // Assert
      expect(result.exitCode).toBe(exitCode);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
      expect(await new DeviceSessionStore(storage).load()).toEqual(stored);
    },
  );
});

describe('mosaic vault unlock (UC-10)', () => {
  it('given vault unlock --help, when run, then lists --passphrase-stdin, --no-input and --json', async () => {
    // Act
    const result = await mosaic(['vault', 'unlock', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of ['--passphrase-stdin', '--no-input', '--json']) {
      expect(result.stdout).toContain(option);
    }
  });

  it('given vault unlock --json --no-input without the passphrase, when run, then fails naming --passphrase-stdin and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: 'device',
      accessToken: 'access-1',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      renewalToken: 'renewal-1',
      renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
    });
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      vaultRemote: () => {
        throw new Error('Not expected.');
      },
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });

    // Act
    const result = await mosaic(['vault', 'unlock', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'usage',
        message: 'The vault passphrase is missing: pass it on standard input with --passphrase-stdin.',
      },
    });
  });
});

describe('mosaic vault change-passphrase (UC-12)', () => {
  it('given vault change-passphrase --help, when run, then lists --passphrase-stdin, --no-input and --json', async () => {
    // Act
    const result = await mosaic(['vault', 'change-passphrase', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of ['--passphrase-stdin', '--no-input', '--json']) {
      expect(result.stdout).toContain(option);
    }
  });

  it('given vault change-passphrase --json --no-input without the passphrases, when run, then fails naming --passphrase-stdin and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: 'device',
      accessToken: 'access-1',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      renewalToken: 'renewal-1',
      renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
    });
    await new VaultKeyStore(storage).save({
      vaultKey: new Uint8Array(32),
      personalKeyId: 'personal',
      contentKeys: new Map([['personal', new Uint8Array(32)]]),
      projectKeys: new Map(),
    });
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      vaultRemote: () => {
        throw new Error('Not expected.');
      },
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });

    // Act
    const result = await mosaic(['vault', 'change-passphrase', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect((JSON.parse(result.stderr) as { error: { code: string; message: string } }).error.code).toBe('usage');
    expect(result.stderr).toContain('--passphrase-stdin');
  });
});

describe('mosaic vault recover (UC-13)', () => {
  it('given vault recover --help, when run, then lists --passphrase-stdin, --no-input and --json, with the warning', async () => {
    // Act
    const result = await mosaic(['vault', 'recover', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of ['--passphrase-stdin', '--no-input', '--json']) {
      expect(result.stdout).toContain(option);
    }
    expect(result.stdout).toContain(
      'If you lose both the vault passphrase and the recovery key, nobody can open the vault again.',
    );
  });

  it('given vault recover --json --no-input without the recovery key, when run, then fails naming --passphrase-stdin and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: 'device',
      accessToken: 'access-1',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      renewalToken: 'renewal-1',
      renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
    });
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      vaultRemote: () => {
        throw new Error('Not expected.');
      },
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });

    // Act
    const result = await mosaic(['vault', 'recover', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect((JSON.parse(result.stderr) as { error: { code: string; message: string } }).error.code).toBe('usage');
    expect(result.stderr).toContain('--passphrase-stdin');
  });
});

describe('mosaic pair (UC-11)', () => {
  it('given pair --help, when run, then lists --code, --name, --no-input and --json', async () => {
    // Act
    const result = await mosaic(['pair', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of ['--code', '--name', '--no-input', '--json']) {
      expect(result.stdout).toContain(option);
    }
  });

  it('given pair --json --no-input without the code, when run, then fails naming --code and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const services = createFakeServices({
      pairingGuest: () => {
        throw new Error('Not expected.');
      },
      pairedRemote: () => {
        throw new Error('Not expected.');
      },
    });

    // Act
    const result = await mosaic(['pair', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(JSON.parse(result.stderr)).toEqual({
      error: { code: 'usage', message: 'The pairing code is missing: pass --code.' },
    });
  });

  it('given pair --json with a code that cannot be one, when run, then fails and exits 2', async () => {
    // Arrange
    const services = createFakeServices({
      pairingGuest: () => {
        throw new Error('Not expected.');
      },
      pairedRemote: () => {
        throw new Error('Not expected.');
      },
    });

    // Act
    const result = await mosaic(['pair', '--json', '--code', 'nope'], services);

    // Assert
    expect(result.exitCode).toBe(2);
    expect((JSON.parse(result.stderr) as { error: { code: string } }).error.code).toBe('pairing-code-invalid');
  });
});

describe('mosaic device add (UC-11)', () => {
  it('given device add --help, when run, then lists --kind, --project and says approving is asked at a terminal', async () => {
    // Act
    const result = await mosaic(['device', 'add', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const option of ['--kind', '--project', '--json']) {
      expect(result.stdout).toContain(option);
    }
    expect(result.stdout).toContain('Approving is always asked at a terminal');
  });

  it('given device add --json --no-input, when run, then fails saying approval needs a terminal and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const services = createFakeServices({
      pairingHost: () => {
        throw new Error('Not expected.');
      },
    });

    // Act
    const result = await mosaic(['device', 'add', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect((JSON.parse(result.stderr) as { error: { message: string } }).error.message).toContain(
      'No option approves it for you.',
    );
  });
});

describe('mosaic device list and remove (UC-14)', () => {
  const stored: DeviceSession = {
    accountId: 'account',
    deviceId: 'laptop',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  };

  function device(id: string, current = false): AccountDevice {
    return {
      id,
      name: `Device ${id}`,
      platform: 'Linux',
      client: 'Cli',
      kind: 'Full',
      projects: null,
      signedInAt: new Date('2026-12-01T10:00:00Z'),
      lastActiveAt: new Date('2026-12-05T09:30:00Z'),
      current,
      encryptionPublicKey: new Uint8Array(32),
      signingPublicKey: new Uint8Array(32),
    };
  }

  async function deviceServices() {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(stored);
    const remote = new MemoryRemote();
    remote.addDevice(device('laptop', true));
    remote.addDevice(device('phone'));
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      vaultRemote: () => remote,
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
    return { services, remote };
  }

  it('given device --help, when run, then lists list and remove', async () => {
    // Act
    const result = await mosaic(['device', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('list');
    expect(result.stdout).toContain('remove');
  });

  it('given a signed-in CLI, when device list runs with --json, then prints the devices and exits 0', async () => {
    // Arrange
    const { services } = await deviceServices();

    // Act
    const result = await mosaic(['device', 'list', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as { devices: { id: string; current: boolean }[] };
    expect(report.devices.map((each) => [each.id, each.current])).toEqual([
      ['laptop', true],
      ['phone', false],
    ]);
    expect(result.stdout).not.toContain('access-1');
  });

  it('given device remove --json --no-input without --yes, when run, then fails naming --yes and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const { services, remote } = await deviceServices();

    // Act
    const result = await mosaic(['device', 'remove', 'phone', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(result.stderr).toContain('Pass --yes to remove it without asking.');
    expect((await remote.listDevices()).devices).toHaveLength(2);
  });

  it('given device remove --yes --json, when run, then removes it and exits 0', async () => {
    // Arrange
    const { services, remote } = await deviceServices();

    // Act
    const result = await mosaic(['device', 'remove', 'phone', '--yes', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ removed: true, deviceId: 'phone', keyReplacement: 'deferred' });
    expect((await remote.listDevices()).devices.map((each) => each.id)).toEqual(['laptop']);
  });

  it('given this CLI, when device remove names it, then it is refused with exit 8, pointing to sign-out (AF-01)', async () => {
    // Arrange
    const { services } = await deviceServices();

    // Act
    const result = await mosaic(['device', 'remove', 'laptop', '--yes', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'current-device-removal' } });
    expect(result.stderr).toContain('mosaic sign-out');
  });
});

describe('mosaic sync', () => {
  async function syncServices(unlocked: boolean) {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: 'c0ffee00-0000-4000-8000-000000000001',
      accessToken: 'access-1',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      renewalToken: 'renewal-1',
      renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
    });
    if (unlocked) {
      await new VaultKeyStore(storage).save({
        vaultKey: new Uint8Array(32),
        personalKeyId: 'c3333333-0000-4000-8000-000000000000',
        contentKeys: new Map([['c3333333-0000-4000-8000-000000000000', new Uint8Array(32)]]),
        projectKeys: new Map(),
      });
    }
    const remote = new MemoryRemote();
    return createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      vaultRemote: () => remote,
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });
  }

  it('given sync --help, when run, then describes it and its status command', async () => {
    const result = await mosaic(['sync', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic sync [options] [command]');
    expect(result.stdout).toContain('status');
  });

  it('given an unlocked CLI with nothing to sync, when sync runs with --json, then reports it synced and exits 0', async () => {
    const result = await mosaic(['sync', '--json'], await syncServices(true));

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      status: 'synced',
      pulled: 0,
      pushed: 0,
      merged: 0,
      conflictCopies: 0,
      rejected: 0,
      pending: 0,
      items: 0,
    });
  });

  it('given a locked vault, when sync runs with --json, then fails asking to unlock it and exits 8', async () => {
    const result = await mosaic(['sync', '--json'], await syncServices(false));

    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'vault-locked' } });
  });

  it('given sync status --json, when run, then reports what this device holds and exits 0', async () => {
    const result = await mosaic(['sync', 'status', '--json'], await syncServices(true));

    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ items: 0, pending: 0, rejected: 0, failures: [], unreadable: [] });
  });
});

/** A signed-in CLI's services over an empty vault, holding its keys when `unlocked`. */
async function todayServices(unlocked: boolean) {
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: 'c0ffee00-0000-4000-8000-000000000001',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (unlocked) {
    await new VaultKeyStore(storage).save({
      vaultKey: new Uint8Array(32),
      personalKeyId: 'c3333333-0000-4000-8000-000000000000',
      contentKeys: new Map([['c3333333-0000-4000-8000-000000000000', new Uint8Array(32)]]),
      projectKeys: new Map(),
    });
  }
  const remote = new MemoryRemote();
  return createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
  });
}

describe('mosaic today (UC-38 AF-04)', () => {
  it('given today --help, when run, then describes it, its sections and its JSON', async () => {
    const result = await mosaic(['today', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic today [options]');
    expect(result.stdout).toContain('overdue');
    expect(result.stdout).toContain('mosaic today --json');
  });

  it('given an unlocked vault with nothing in it, when today runs with --json, then answers a key per section and exits 0', async () => {
    const result = await mosaic(['today', '--json'], await todayServices(true));

    expect(result.exitCode).toBe(0);
    const report = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(Object.keys(report).sort()).toEqual([
      'date',
      'due',
      'focus',
      'milestones',
      'outOfDate',
      'pinnedNotes',
      'planned',
      'recentNotes',
      'suggestions',
    ]);
    expect(report).toMatchObject({
      due: [],
      planned: [],
      suggestions: [],
      recentNotes: [],
      pinnedNotes: [],
      milestones: [],
    });
    expect(report.date).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });

  it('given an unlocked vault with nothing due, when today runs, then it says the day is clear and exits 0', async () => {
    const result = await mosaic(['today'], await todayServices(true));

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Nothing is due or planned: the day is clear.');
  });

  it('given today add and remove --help, when run, then they are listed with their examples (UC-39)', async () => {
    // Act
    const group = await mosaic(['today', '--help']);
    const add = await mosaic(['today', 'add', '--help']);
    const remove = await mosaic(['today', 'remove', '--help']);

    // Assert
    expect([group, add, remove].map((result) => result.exitCode)).toEqual([0, 0, 0]);
    expect(group.stdout).toContain('add <task>');
    expect(group.stdout).toContain('remove <task>');
    expect(add.stdout).toContain('mosaic today add 3f2a91c4');
    expect(remove.stdout).toContain('mosaic today remove 3f2a91c4 --json');
  });

  it('given a task, when added to today, added again, removed and removed again, then each says what it did, the refusals exit 2 (UC-39)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    const created = await mosaic(['task', 'create', 'Sort the post', '--json'], services);
    const short = (JSON.parse(created.stdout) as { task: TaskReport }).task.id.slice(0, 8);

    // Act
    const added = await mosaic(['today', 'add', short, '--json'], services);
    const again = await mosaic(['today', 'add', short, '--json'], services);
    const listed = await mosaic(['today', '--json'], services);
    const removed = await mosaic(['today', 'remove', short], services);
    const none = await mosaic(['today', 'remove', short, '--json'], services);

    // Assert
    expect(added.exitCode).toBe(0);
    const report = JSON.parse(added.stdout) as { action: string; synced: boolean; task: TaskReport };
    expect(report).toMatchObject({ action: 'added', synced: true, task: { title: 'Sort the post' } });
    expect(report.task.plannedFor).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(again.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(again.stderr)).toMatchObject({ error: { code: 'task-already-planned' } });
    expect((JSON.parse(listed.stdout) as { planned: { title: string }[] }).planned.map(({ title }) => title)).toEqual([
      'Sort the post',
    ]);
    expect(removed.exitCode).toBe(0);
    expect(removed.stdout).toBe('Removed the task from today, and uploaded it.\n');
    expect(none.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(none.stderr)).toMatchObject({ error: { code: 'task-not-planned' } });
  });

  it('given a locked vault, when today runs with --json, then fails asking to unlock it and exits 8', async () => {
    const result = await mosaic(['today', '--json'], await todayServices(false));

    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'vault-locked' } });
  });
});

describe('mosaic calendar (UC-40)', () => {
  it('given calendar --help, when run, then describes it, its range, its kinds of entry and its JSON', async () => {
    const result = await mosaic(['calendar', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic calendar [options]');
    expect(result.stdout).toContain('--from <date>');
    expect(result.stdout).toContain('--to <date>');
    expect(result.stdout).toContain('work-item');
    expect(result.stdout).toContain('"closed — not planned"');
    expect(result.stdout).toContain('closeReason');
    expect(result.stdout).toContain('mosaic calendar --from 2026-12-01 --to 2026-12-31 --json');
    expect(result.stdout).toContain('An agent device is refused');
  });

  it('given a task due in the range, when calendar runs with --json and without, then it answers the range and the task, and prints it under its day, exit 0', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['task', 'create', 'Pay rent', '--due', '2026-12-08', '--due-time', '18:00', '--json'], services);

    // Act
    const json = await mosaic(['calendar', '--from', '2026-12-07', '--to', '2026-12-13', '--json'], services);
    const text = await mosaic(['calendar', '--from', '2026-12-07', '--to', '2026-12-13'], services);

    // Assert
    expect(json.exitCode).toBe(0);
    const report = JSON.parse(json.stdout) as { from: string; to: string; entries: Record<string, unknown>[] };
    expect(report).toMatchObject({ from: '2026-12-07', to: '2026-12-13' });
    expect(report.entries).toMatchObject([
      {
        kind: 'work-item',
        title: 'Pay rent',
        date: '2026-12-08',
        time: '18:00',
        done: false,
        project: { key: 'inbox' },
      },
    ]);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toContain('Tuesday, December 8, 2026\n');
    expect(text.stdout).toMatch(/18:00\s+inbox\s+Pay rent\n$/u);
  });

  it.each([
    [['--from', '2026-02-30'], 'calendar-date-invalid'],
    [['--from', '2026-12-09', '--to', '2026-12-08'], 'calendar-range-invalid'],
  ])('given %j, when calendar runs, then it is refused, saying why, exit 2', async (range, code) => {
    const result = await mosaic(['calendar', ...range, '--json'], await todayServices(true));

    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });

  it('given a locked vault, when calendar runs with --json, then fails asking to unlock it and exits 8', async () => {
    const result = await mosaic(['calendar', '--json'], await todayServices(false));

    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'vault-locked' } });
  });
});

describe('mosaic calendar subscribe, subscriptions and refresh (UC-43)', () => {
  const ADDRESS = 'https://calendar.example/private-0f3a/team.ics';
  const FEED = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Example//EN',
    'BEGIN:VEVENT',
    'UID:review@example',
    'DTSTAMP:20261201T000000Z',
    'DTSTART:20261209T150000',
    'DTEND:20261209T160000',
    'SUMMARY:Review',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  it('given the subscription commands with --help, when run, then they describe the address as a secret, the colors, the refreshes and the refusals', async () => {
    // Act
    const top = await mosaic(['calendar', '--help']);
    const add = await mosaic(['calendar', 'subscribe', '--help']);
    const list = await mosaic(['calendar', 'subscriptions', '--help']);
    const refresh = await mosaic(['calendar', 'refresh', '--help']);

    // Assert
    expect([top, add, list, refresh].map(({ exitCode }) => exitCode)).toEqual([0, 0, 0, 0]);
    expect(top.stdout).toContain('subscribe [options]');
    expect(top.stdout).toContain('"subscribed-event"');
    expect(add.stdout).toContain('--name <name>');
    expect(add.stdout).toContain('--address <url>');
    expect(add.stdout).toContain('blue, green, gold, orange, red, pink, brown, indigo');
    expect(add.stdout).toContain('mosaic calendar subscribe --name Team --address https://');
    expect(list.stdout).toContain('--show-address');
    expect(refresh.stdout).toContain('[subscription]');
    expect(add.stdout).toContain('An agent device is refused, exit 8');
  });

  it('given a feed, when subscribed, listed, refreshed and read with --json, then each answers its report and the calendar lists its event, the address only shown when asked, exit 0', async () => {
    // Arrange
    const { services: base } = await projectServices();
    const services = {
      ...base,
      feedSource: () => ({ throughServer: false, fetch: () => Promise.resolve(FEED) }),
    };
    await makeInbox(services, () => undefined);

    // Act
    const added = await mosaic(
      ['calendar', 'subscribe', '--name', 'Team', '--address', ADDRESS, '--color', 'red', '--json'],
      services,
    );
    const listed = await mosaic(['calendar', 'subscriptions', '--json'], services);
    const shown = await mosaic(['calendar', 'subscriptions', '--show-address'], services);
    const refreshed = await mosaic(['calendar', 'refresh', 'Team'], services);
    const read = await mosaic(['calendar', '--from', '2026-12-07', '--to', '2026-12-13', '--json'], services);

    // Assert
    expect(added.exitCode).toBe(0);
    expect(JSON.parse(added.stdout)).toMatchObject({ subscription: { name: 'Team', color: 'red' }, synced: true });
    expect(added.stdout).not.toContain('private-0f3a');
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).not.toContain('private-0f3a');
    expect(shown.stdout).toContain(ADDRESS);
    expect(refreshed).toMatchObject({ exitCode: 0, stdout: 'Refreshed “Team”.\n' });
    expect((JSON.parse(read.stdout) as { entries: unknown[] }).entries).toMatchObject([
      { kind: 'subscribed-event', title: 'Review', date: '2026-12-09', time: '15:00', subscription: { name: 'Team' } },
    ]);
  });

  it('given a feed that cannot be reached, when subscribed with --json, then it fails saying why, exit 6', async () => {
    // Arrange
    const { services: base } = await projectServices();
    const services = {
      ...base,
      feedSource: () => ({ throughServer: false, fetch: () => Promise.reject(new CalendarFeedError('unreachable')) }),
    };

    // Act
    const result = await mosaic(['calendar', 'subscribe', '--name', 'Team', '--address', ADDRESS, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteUnreachable);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'calendar-feed-unreachable' } });
  });
});

describe('mosaic calendar unsubscribe (UC-44)', () => {
  const ADDRESS = 'https://calendar.example/private-0f3a/team.ics';
  const FEED = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:review@example',
    'DTSTAMP:20261201T000000Z',
    'DTSTART:20261209T150000',
    'SUMMARY:Review',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  async function subscribed() {
    const { services: base } = await projectServices();
    const services = {
      ...base,
      feedSource: () => ({ throughServer: false, fetch: () => Promise.resolve(FEED) }),
    };
    await makeInbox(services, () => undefined);
    await mosaic(['calendar', 'subscribe', '--name', 'Team', '--address', ADDRESS], services);
    return services;
  }

  it('given calendar unsubscribe --help, when run, then it says what goes, that nothing is kept in the Trash, how --yes answers and the refusals', async () => {
    // Act
    const top = await mosaic(['calendar', '--help']);
    const help = await mosaic(['calendar', 'unsubscribe', '--help']);

    // Assert
    expect([top.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(top.stdout).toContain('unsubscribe [options] <subscription>');
    expect(help.stdout).toContain('--yes');
    expect(help.stdout).toContain('not kept in the Trash');
    expect(help.stdout).toContain('mosaic calendar unsubscribe Team --yes --json --no-input');
    expect(help.stdout).toContain('An agent device is refused, exit 8');
  });

  it('given a subscription, when unsubscribed with --yes --json, then it answers its report, exit 0, and it is gone from the list and the calendar', async () => {
    // Arrange
    const services = await subscribed();

    // Act
    const removed = await mosaic(['calendar', 'unsubscribe', 'team', '--yes', '--json'], services);
    const listed = await mosaic(['calendar', 'subscriptions', '--json'], services);
    const read = await mosaic(['calendar', '--from', '2026-12-07', '--to', '2026-12-13', '--json'], services);

    // Assert
    expect(removed.exitCode).toBe(0);
    expect(JSON.parse(removed.stdout)).toMatchObject({ subscription: { name: 'Team' }, synced: true });
    expect(removed.stdout).not.toContain('private-0f3a');
    expect(JSON.parse(listed.stdout)).toEqual({ subscriptions: [], outOfDate: false });
    expect((JSON.parse(read.stdout) as { entries: unknown[] }).entries).toEqual([]);
  });

  it.each([
    ['without --yes, with --no-input', ['Team', '--no-input'], EXIT_CODES.usage, 'usage'],
    ['naming no subscription', ['Nope', '--yes'], EXIT_CODES.usage, 'subscription-not-found'],
  ])(
    'given a subscription, when unsubscribed %s, then it fails, saying why, and it stays',
    async (_, given, exit, code) => {
      // Arrange
      const services = await subscribed();

      // Act
      const result = await mosaic(['calendar', 'unsubscribe', ...given, '--json'], services);
      const listed = await mosaic(['calendar', 'subscriptions', '--json'], services);

      // Assert
      expect(result.exitCode).toBe(exit);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
      expect(JSON.parse(listed.stdout)).toMatchObject({ subscriptions: [{ name: 'Team' }] });
    },
  );
});

describe('mosaic focus (UC-45)', () => {
  it('given focus --help and focus start --help, when run, then they say what a session is, how --yes answers, the JSON and the refusals', async () => {
    // Act
    const top = await mosaic(['--help']);
    const group = await mosaic(['focus', '--help']);
    const start = await mosaic(['focus', 'start', '--help']);

    // Assert
    expect([top.exitCode, group.exitCode, start.exitCode]).toEqual([0, 0, 0]);
    expect(top.stdout).toContain('focus');
    expect(group.stdout).toContain('start [options] [task]');
    expect(group.stdout).toContain('remainingSeconds');
    expect(group.stdout).toContain('An agent device is refused, exit 8');
    expect(start.stdout).toContain('--yes');
    expect(start.stdout).toContain('never notifies');
    expect(start.stdout).toContain('mosaic focus start 3f2a91c4 --yes --json --no-input');
  });

  it('given no session, when focus start then focus run with --json, then the session runs, exit 0, and shows', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const started = await mosaic(['focus', 'start', '--json'], services);
    const shown = await mosaic(['focus', '--json'], services);
    const text = await mosaic(['focus'], services);

    // Assert
    expect(started.exitCode).toBe(0);
    const report = JSON.parse(started.stdout) as {
      session: { id: string; state: string };
      stopped: [];
      synced: boolean;
    };
    expect(report).toMatchObject({ session: { state: 'running', kind: 'focus' }, stopped: [], synced: true });
    expect(JSON.parse(shown.stdout)).toMatchObject({ session: { id: report.session.id } });
    expect(text.stdout).toMatch(/^Focus: \d+:\d{2} left, until /u);
  });

  it.each([
    ['without --yes, with --no-input', ['--no-input'], EXIT_CODES.usage, 'usage'],
    ['for a task no id matches', ['f00d', '--yes'], EXIT_CODES.usage, 'task-not-found'],
  ])(
    'given a session on, when focus start runs %s, then it fails, saying why, and the session stays',
    async (_, given, exit, code) => {
      // Arrange
      const { services } = await projectServices();
      await makeInbox(services, () => undefined);
      const first = JSON.parse((await mosaic(['focus', 'start', '--json'], services)).stdout) as {
        session: { id: string };
      };

      // Act
      const result = await mosaic(['focus', 'start', ...given, '--json'], services);
      const shown = await mosaic(['focus', '--json'], services);

      // Assert
      expect(result.exitCode).toBe(exit);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
      expect(JSON.parse(shown.stdout)).toMatchObject({ session: { id: first.session.id } });
    },
  );

  it('given a session on, when focus start runs with --yes, then the session on is stopped and the new one runs', async () => {
    // Arrange
    const { services } = await projectServices();
    const first = JSON.parse((await mosaic(['focus', 'start', '--json'], services)).stdout) as {
      session: { id: string };
    };

    // Act
    const result = await mosaic(['focus', 'start', '--yes', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^Stopped the session that was on\.\nStarted a 25-minute focus session/u);
    const shown = JSON.parse((await mosaic(['focus', '--json'], services)).stdout) as { session: { id: string } };
    expect(shown.session.id).not.toBe(first.session.id);
  });
});

describe('mosaic focus history (UC-48)', () => {
  it('given focus history --help, when run, then it says the periods, what counts, the JSON and the refusals', async () => {
    // Act
    const group = await mosaic(['focus', '--help']);
    const help = await mosaic(['focus', 'history', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toMatch(/history \[options\]/u);
    for (const option of ['--today', '--week', '--month', '--from <date>', '--to <date>']) {
      expect(help.stdout).toContain(option);
    }
    expect(help.stdout).toContain('{period, totalSeconds, sessions, days, projects, workItems}');
    expect(help.stdout).toContain('deleted work item');
    expect(help.stdout).toContain('An agent device is refused, exit 8');
    expect(help.stdout).toContain('mosaic focus history --from 2026-11-01 --to 2026-11-30 --json');
  });

  it('given a session stopped only, when focus history runs with and without --json, then it answers this week with nothing in it, exit 0', async () => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['focus', 'start'], services);
    await mosaic(['focus', 'stop'], services);

    // Act
    const json = await mosaic(['focus', 'history', '--json'], services);
    const text = await mosaic(['focus', 'history', '--month'], services);

    // Assert
    expect([json.exitCode, text.exitCode]).toEqual([0, 0]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      period: { kind: 'week' },
      totalSeconds: 0,
      sessions: 0,
      days: [],
      projects: [],
      workItems: [],
    });
    expect(text.stdout).toMatch(/^No completed focus sessions from \w+, \w+ 1, \d{4} to /u);
  });

  it.each([
    [['--today', '--month'], 'usage'],
    [['--from', '2026-12-02'], 'usage'],
    [['--from', '2026-12-02', '--to', '2026-12-01'], 'calendar-range-invalid'],
  ])('given %j, when focus history runs, then it is refused, exit 2', async (given, code) => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const result = await mosaic(['focus', 'history', ...given, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });
});

describe('mosaic focus settings (UC-49)', () => {
  it('given focus settings --help, when run, then it says the options, their ranges, the JSON and the refusals', async () => {
    // Act
    const group = await mosaic(['focus', '--help']);
    const help = await mosaic(['focus', 'settings', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toMatch(/settings \[options\]/u);
    for (const option of [
      '--focus <minutes>',
      '--short-break <minutes>',
      '--long-break <minutes>',
      '--sessions <count>',
    ]) {
      expect(help.stdout).toContain(option);
    }
    expect(help.stdout).toContain('1 to 240');
    expect(help.stdout).toContain('1 to 12');
    expect(help.stdout).toContain('{settings, changed, synced}');
    expect(help.stdout).toContain('pomodoro-settings-invalid');
    expect(help.stdout).toContain('An agent device is refused, exit');
    expect(help.stdout).toContain('mosaic focus settings --focus 50 --short-break 10');
  });

  it('given a vault, when focus settings changes the focus length, then it answers the settings and a session started next lasts that long', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const shown = await mosaic(['focus', 'settings'], services);
    const changed = await mosaic(['focus', 'settings', '--focus', '50', '--json'], services);
    const started = await mosaic(['focus', 'start'], services);

    // Assert
    expect([shown.exitCode, changed.exitCode, started.exitCode]).toEqual([0, 0, 0]);
    expect(shown.stdout).toBe(
      'Focus: 25 minutes.\nShort break: 5 minutes.\nLong break: 15 minutes, after 4 focus sessions.\n',
    );
    expect(JSON.parse(changed.stdout)).toEqual({
      settings: { focusMinutes: 50, shortBreakMinutes: 5, longBreakMinutes: 15, sessionsBeforeLongBreak: 4 },
      changed: ['focusMinutes'],
      synced: true,
    });
    expect(started.stdout).toMatch(/^Started a 50-minute focus session/u);
  });

  it.each([
    ['--focus', '0'],
    ['--short-break', '121'],
    ['--sessions', '2.5'],
    ['--long-break', 'ten'],
  ])('given %s %s, when focus settings runs, then it is refused, exit 2, saying why', async (option, value) => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const result = await mosaic(['focus', 'settings', option, value, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: {
        code: 'pomodoro-settings-invalid',
        message: expect.stringMatching(/must be a whole number/u) as unknown,
      },
    });
  });
});

describe('mosaic focus pause, resume and stop (UC-46)', () => {
  it('given pause, resume and stop with --help, when run, then they say what each does, the JSON and the refusals', async () => {
    // Act
    const group = await mosaic(['focus', '--help']);
    const helps = await Promise.all(['pause', 'resume', 'stop'].map((action) => mosaic(['focus', action, '--help'])));

    // Assert
    expect(group.stdout).toMatch(/pause\b/u);
    expect(group.stdout).toMatch(/resume\b/u);
    expect(group.stdout).toMatch(/stop\b/u);
    for (const help of helps) {
      expect(help.exitCode).toBe(0);
      expect(help.stdout).toContain('{session, synced}');
      expect(help.stdout).toContain('pomodoro-session-not-on');
      expect(help.stdout).toContain('An agent device is refused, exit 8');
    }
    expect(helps[0]?.stdout).toContain('pomodoro-session-already-paused');
    expect(helps[1]?.stdout).toContain('pomodoro-session-not-paused');
    expect(helps[2]?.stdout).toContain('never counts');
  });

  it('given a session on, when paused, resumed and stopped with --json, then each answers the session, exit 0; once stopped, none is on', async () => {
    // Arrange
    const { services } = await projectServices();
    const started = JSON.parse((await mosaic(['focus', 'start', '--json'], services)).stdout) as {
      session: { id: string };
    };

    // Act
    const paused = await mosaic(['focus', 'pause', '--json'], services);
    const resumed = await mosaic(['focus', 'resume', '--json'], services);
    const stopped = await mosaic(['focus', 'stop'], services);
    const shown = await mosaic(['focus', '--json'], services);

    // Assert
    expect([paused.exitCode, resumed.exitCode, stopped.exitCode]).toEqual([0, 0, 0]);
    expect(JSON.parse(paused.stdout)).toMatchObject({
      session: { id: started.session.id, state: 'paused' },
      synced: true,
    });
    expect(JSON.parse(resumed.stdout)).toMatchObject({ session: { state: 'running', pausedAt: null } });
    expect(stopped.stdout).toBe('Stopped the focus session, and uploaded it.\n');
    expect(JSON.parse(shown.stdout)).toEqual({ session: null, completed: [], offer: null, outOfDate: false });
  });

  it.each([
    ['pause', 'pomodoro-session-not-on'],
    ['resume', 'pomodoro-session-not-on'],
    ['stop', 'pomodoro-session-not-on'],
  ])('given no session on, when focus %s runs, then it fails, exit 2, saying none is on', async (action, code) => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const result = await mosaic(['focus', action, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code, message: 'No focus session is on.' } });
  });
});

describe('mosaic focus once a session has ended, and focus break (UC-47)', () => {
  it('given focus --help, focus break --help and task show --help, when run, then they say what is completed, offered and counted, the JSON and the refusals', async () => {
    // Act
    const group = await mosaic(['focus', '--help']);
    const pause = await mosaic(['focus', 'break', '--help']);
    const show = await mosaic(['task', 'show', '--help']);

    // Assert
    expect([group.exitCode, pause.exitCode, show.exitCode]).toEqual([0, 0, 0]);
    expect(group.stdout).toContain('{session, completed, offer}');
    expect(group.stdout).toContain('"completed"');
    expect(group.stdout).toMatch(/break \[options\]/u);
    expect(pause.stdout).toContain('--long');
    expect(pause.stdout).toContain('--short');
    expect(pause.stdout).toContain('--yes');
    expect(pause.stdout).toContain('{session, stopped, synced}');
    expect(pause.stdout).toContain('An agent device is refused, exit 8');
    expect(pause.stdout).toContain('mosaic focus break --long --yes --json --no-input');
    expect(show.stdout).toContain('focusSessions');
  });

  it('given a short break started with focus break --json, when run, then it runs for 5 minutes, exit 0, and focus shows it', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const started = await mosaic(['focus', 'break', '--json'], services);
    const shown = await mosaic(['focus'], services);

    // Assert
    expect(started.exitCode).toBe(0);
    const report = JSON.parse(started.stdout) as { session: { kind: string; startedAt: string; endsAt: string } };
    expect(report).toMatchObject({ session: { kind: 'short-break', state: 'running' }, stopped: [], synced: true });
    expect(Date.parse(report.session.endsAt) - Date.parse(report.session.startedAt)).toBe(5 * 60_000);
    expect(shown.stdout).toMatch(/^Short break: \d+:\d{2} left, until /u);
  });

  it('given focus break --long, when run, then a 15-minute long break starts', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const started = await mosaic(['focus', 'break', '--long'], services);

    // Assert
    expect(started.exitCode).toBe(0);
    expect(started.stdout).toMatch(/^Started a 15-minute long break, ending at \d{2}:\d{2}, and uploaded it\.\n$/u);
  });

  it('given both --long and --short, when focus break runs, then it fails, exit 2, and nothing starts', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const result = await mosaic(['focus', 'break', '--long', '--short', '--json'], services);
    const shown = await mosaic(['focus', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'usage', message: 'Pass --long or --short, not both.' },
    });
    expect(JSON.parse(shown.stdout)).toMatchObject({ session: null });
  });

  it('given a focus session on, when focus break runs without --yes and with --no-input, then it fails, exit 2; with --yes, the break starts', async () => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['focus', 'start'], services);

    // Act
    const refused = await mosaic(['focus', 'break', '--no-input', '--json'], services);
    const started = await mosaic(['focus', 'break', '--yes', '--no-input'], services);

    // Assert
    expect(refused.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(refused.stderr)).toMatchObject({ error: { code: 'usage' } });
    expect(started.exitCode).toBe(0);
    expect(started.stdout).toMatch(/^Stopped the session that was on\.\nStarted a 5-minute short break/u);
  });
});

describe('mosaic event (UC-41)', () => {
  it('given event and its subcommands with --help, when run, then they describe the form as flags, the occurrences and the refusals', async () => {
    // Act
    const top = await mosaic(['event', '--help']);
    const add = await mosaic(['event', 'add', '--help']);
    const edit = await mosaic(['event', 'edit', '--help']);
    const remove = await mosaic(['event', 'delete', '--help']);
    const show = await mosaic(['event', 'show', '--help']);

    // Assert
    expect(top.stdout).toMatch(/add[\s\S]*edit[\s\S]*delete[\s\S]*show/u);
    for (const flag of ['--start <time>', '--end <time>', '--date <date>', '--place <text>', '--notes <text>']) {
      expect(add.stdout).toContain(flag);
    }
    for (const flag of [
      '--remind <times>',
      '--repeat <rule>',
      '--every <n>',
      '--on <days>',
      '--until <date>',
      '--count <n>',
    ]) {
      expect(add.stdout).toContain(flag);
    }
    expect(add.stdout).toContain(
      'mosaic event add "Gym" --start 2027-01-04T18:00 --repeat weekly --on mon,wed --until 2027-03-01',
    );
    expect(add.stdout).toContain('this CLI notifies none');
    expect(add.stdout).toContain('exit 8');
    expect(edit.stdout).toMatch(/--occurrence <start>[\s\S]*--this[\s\S]*--series/u);
    expect(remove.stdout).toContain('mosaic event delete 3f2a91c4 --occurrence 2027-01-11T09:00 --this');
    expect(show.stdout).toContain('--occurrence <start>');
  });

  it('given an event added and shown with --json, when run, then each answers its report, and the calendar lists it, exit 0', async () => {
    // Arrange
    const { services } = await projectServices();
    const added = await mosaic(
      [
        'event',
        'add',
        'Dentist',
        '--start',
        '2026-12-08T15:00',
        '--end',
        '2026-12-08T16:00',
        '--place',
        'Clinic',
        '--json',
      ],
      services,
    );
    const { event } = JSON.parse(added.stdout) as { event: { id: string } };

    // Act
    const shown = await mosaic(['event', 'show', event.id.slice(0, 8)], services);
    const listed = await mosaic(['calendar', '--from', '2026-12-07', '--to', '2026-12-13'], services);

    // Assert
    expect(added.exitCode).toBe(0);
    expect(JSON.parse(added.stdout)).toMatchObject({ event: { title: 'Dentist', place: 'Clinic' }, synced: true });
    expect(shown.exitCode).toBe(0);
    expect(shown.stdout).toContain('Dentist\n  When: 2026-12-08 15:00–16:00\n  Place: Clinic\n');
    expect(listed.stdout).toMatch(/15:00–16:00\s+event\s+Dentist \(Clinic\)\n$/u);
  });

  it.each([
    [['add', ' ', '--start', '2026-12-08T15:00'], 'event-title-required'],
    [['add', 'x', '--start', '2026-12-08T15:00', '--end', '2026-12-08T14:00'], 'event-end-not-after-start'],
    [
      ['add', 'x', '--start', '2026-12-08T15:00', '--repeat', 'weekly', '--count', '1000'],
      'event-repeat-count-invalid',
    ],
    [['add', 'x', '--date', '2026-12-08', '--repeat', 'fortnightly'], 'usage'],
    [['delete', 'nothing'], 'event-not-found'],
  ])('given %j, when event runs, then it is refused, saying why, exit 2', async (args, code) => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const result = await mosaic(['event', ...args, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });

  it('given a locked vault, when event add runs with --json, then fails asking to unlock it and exits 8', async () => {
    // Act
    const result = await mosaic(['event', 'add', 'x', '--date', '2026-12-08', '--json'], await todayServices(false));

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.remoteRefused);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'vault-locked' } });
  });
});

describe('mosaic note (UC-18)', () => {
  async function noteServices() {
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: 'c0ffee00-0000-4000-8000-000000000001',
      accessToken: 'access-1',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      renewalToken: 'renewal-1',
      renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
    });
    await new VaultKeyStore(storage).save({
      vaultKey: new Uint8Array(32),
      personalKeyId: 'c3333333-0000-4000-8000-000000000000',
      contentKeys: new Map([['c3333333-0000-4000-8000-000000000000', new Uint8Array(32)]]),
      projectKeys: new Map(),
    });
    const { store } = await createMemoryRecordStore();
    const vault = new MemoryVaultStore();
    const trash = new MemoryVaultStore();
    const remote = new MemoryRemote();
    const services = createFakeServices({
      sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
      vaultRemote: () => remote,
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
      openDataFolder: () =>
        Promise.resolve({
          dataDir: '/home/user/.local/share/mosaic-cli',
          store,
          vault,
          trash,
          migration: { applied: 0, schemaVersion: 3 },
          close: () => undefined,
        }),
    });
    return { services, vault, trash };
  }

  it('given note --help, when run, then lists create, templates and templates-folder', async () => {
    const result = await mosaic(['note', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic note [options] [command]');
    expect(result.stdout).toContain('create');
    expect(result.stdout).toContain('templates-folder');
  });

  it('given note create --help, when run, then lists --folder and --template', async () => {
    const result = await mosaic(['note', 'create', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('--folder <folder>');
    expect(result.stdout).toContain('--template <name>');
  });

  it('given an unlocked CLI, when note create runs with --json, then prints where the note is and exits 0', async () => {
    // Arrange
    const { services, vault } = await noteServices();

    // Act
    const result = await mosaic(['note', 'create', 'Idea', '--folder', 'Projects', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      itemId: expect.any(String) as string,
      path: 'Projects/Idea.md',
      synced: true,
    });
    expect(await vault.stat('Projects/Idea.md')).not.toBeNull();
  });

  it('given a name in use, when note create runs with --json, then fails with name-invalid and exits 2 (AF-01)', async () => {
    // Arrange
    const { services } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);

    // Act
    const result = await mosaic(['note', 'create', 'IDEA.md', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'name-invalid' } });
  });

  it('given a templates folder set, when note templates runs, then lists its templates', async () => {
    // Arrange
    const { services, vault } = await noteServices();
    await vault.write('Templates/Meeting.md', new Uint8Array());
    const set = await mosaic(['note', 'templates-folder', 'Templates', '--json'], services);

    // Act
    const result = await mosaic(['note', 'templates'], services);

    // Assert
    expect(JSON.parse(set.stdout)).toEqual({ folder: 'Templates' });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('Templates in Templates:\n  Meeting\n');
  });

  it('given note attach --help, when run, then names the note, the file and where files go', async () => {
    const result = await mosaic(['note', 'attach', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic note attach [options] <note> <file>');
    expect(result.stdout).toContain('mosaic note attachments-folder');
  });

  it('given a note and a file, when note attach runs with --json, then prints what was added and exits 0 (UC-23)', async () => {
    // Arrange
    const { services, vault } = await noteServices();
    await mosaic(['note', 'create', 'Trip'], services);
    const withFile = {
      ...services,
      noteInput: { ...services.noteInput, readFile: () => Promise.resolve(new Uint8Array([1, 2, 3])) },
    };

    // Act
    const result = await mosaic(['note', 'attach', 'Trip', 'photo.png', '--json'], withFile);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      itemId: expect.any(String) as string,
      path: 'attachments/photo.png',
      note: 'Trip.md',
      embed: '![[photo.png]]',
      synced: true,
    });
    expect(await vault.read('attachments/photo.png')).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('given a folder, when note attachments-folder runs, then says files go there', async () => {
    // Arrange
    const { services } = await noteServices();

    // Act
    const result = await mosaic(['note', 'attachments-folder', 'Media'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('Files added to notes go to Media.\n');
  });

  it('given note pin --help, when run, then names the note and says a pinned note stays so', async () => {
    const result = await mosaic(['note', 'pin', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic note pin [options] <note>');
    expect(result.stdout).toContain('mosaic note unpin');
  });

  it('given a note, when note pin, note pinned and note unpin run with --json, then each prints its report and exits 0 (UC-24)', async () => {
    // Arrange
    const { services } = await noteServices();
    await mosaic(['note', 'create', 'Plan', '--folder', 'Work'], services);

    // Act
    const pinned = await mosaic(['note', 'pin', 'work/plan', '--json'], services);
    const listed = await mosaic(['note', 'pinned', '--json'], services);
    const again = await mosaic(['note', 'pin', 'Work/Plan'], services);
    const unpinned = await mosaic(['note', 'unpin', 'Work/Plan'], services);
    const none = await mosaic(['note', 'pinned'], services);

    // Assert
    const report = JSON.parse(pinned.stdout) as { itemId: string };
    expect(pinned.exitCode).toBe(0);
    expect(report).toEqual({
      itemId: expect.any(String) as string,
      path: 'Work/Plan.md',
      pinned: true,
      changed: true,
      synced: true,
    });
    expect(JSON.parse(listed.stdout)).toEqual({
      notes: [{ itemId: report.itemId, path: 'Work/Plan.md', title: 'Plan' }],
      outOfDate: false,
    });
    expect(again.stdout).toBe('Work/Plan.md was already pinned.\n');
    expect(unpinned.stdout).toBe('Unpinned Work/Plan.md and uploaded the change.\n');
    expect(none.stdout).toBe('No note is pinned: pin one with `mosaic note pin <note>`.\n');
  });

  it('given a note with a conflict copy, when note conflicts runs with and without --json, then each lists it and exits 0, and note conflicts --help says how to resolve one (UC-16)', async () => {
    // Arrange
    const { services } = await noteServices();
    await mosaic(['note', 'create', 'Plan'], services);
    await mosaic(['note', 'create', 'Plan (conflict copy from Phone, 2026-12-05)'], services);

    // Act
    const json = await mosaic(['note', 'conflicts', '--json'], services);
    const text = await mosaic(['note', 'conflicts'], services);
    const help = await mosaic(['note', 'conflicts', '--help']);

    // Assert
    expect([json.exitCode, text.exitCode, help.exitCode]).toEqual([0, 0, 0]);
    expect(JSON.parse(json.stdout)).toEqual({
      files: [
        {
          path: 'Plan.md',
          kind: 'note',
          copies: [{ path: 'Plan (conflict copy from Phone, 2026-12-05).md', device: 'Phone', date: '2026-12-05' }],
        },
      ],
      outOfDate: false,
    });
    expect(text.stdout).toContain('  Plan.md\n    Plan (conflict copy from Phone, 2026-12-05).md\n');
    expect(help.stdout).toContain('Usage: mosaic note conflicts [options]');
    expect(help.stdout).toContain('mosaic note delete');
  });

  it('given drawing --help and drawing create --help, when run, then they list the commands and say drawings are drawn in the app (UC-26)', async () => {
    const drawings = await mosaic(['drawing', '--help']);
    const create = await mosaic(['drawing', 'create', '--help']);

    expect([drawings.exitCode, create.exitCode]).toEqual([0, 0]);
    expect(drawings.stdout).toContain('Usage: mosaic drawing [options] [command]');
    expect(drawings.stdout).toMatch(/create[\s\S]*list/u);
    expect(create.stdout).toContain('Usage: mosaic drawing create [options] <name>');
    expect(create.stdout).toContain('--folder <folder>');
    expect(create.stdout).toContain('not edited in a terminal');
  });

  it('given drawing create and drawing list with --json, when run, then each prints its report and exits 0 (UC-26)', async () => {
    // Arrange
    const { services, vault } = await noteServices();

    // Act
    const created = await mosaic(['drawing', 'create', 'Plan', '--folder', 'Work', '--json'], services);
    const listed = await mosaic(['drawing', 'list', '--json'], services);
    const taken = await mosaic(['drawing', 'create', 'plan.excalidraw', '--folder', 'Work', '--json'], services);
    const shown = await mosaic(['drawing', 'list'], services);

    // Assert
    const report = JSON.parse(created.stdout) as { itemId: string };
    expect(created.exitCode).toBe(0);
    expect(report).toEqual({ itemId: expect.any(String) as string, path: 'Work/Plan.excalidraw', synced: true });
    expect(JSON.parse(new TextDecoder().decode(await vault.read('Work/Plan.excalidraw')))).toMatchObject({
      type: 'excalidraw',
      elements: [],
    });
    expect(JSON.parse(listed.stdout)).toEqual({
      drawings: [{ path: 'Work/Plan.excalidraw', itemId: report.itemId }],
      outOfDate: false,
    });
    expect(taken.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(taken.stderr)).toMatchObject({ error: { code: 'name-invalid' } });
    expect(shown.stdout).toBe('Drawings:\n  Work/Plan.excalidraw\n');
  });

  it('given drawing export --help, when run, then it lists the formats, --output and --force, and says CJK text is left out of a PNG (UC-27)', async () => {
    const result = await mosaic(['drawing', 'export', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Usage: mosaic drawing export [options] <drawing>');
    expect(result.stdout).toMatch(/--format <format>[\s\S]*choices: "png", "svg"/u);
    expect(result.stdout).toContain('--output <file>');
    expect(result.stdout).toContain('--force');
    expect(result.stdout).toContain('Chinese, Japanese or Korean');
    expect(result.stdout).toContain('agent device');
  });

  it('given a drawing, when drawing export runs with and without --json, then it writes the image and prints its report (UC-27)', async () => {
    // Arrange
    const { services } = await noteServices();
    const written: [string, number[], boolean][] = [];
    const exporting: Services = {
      ...services,
      drawingImages: { render: (_scene, format) => Promise.resolve(new TextEncoder().encode(format)) },
      outputFiles: {
        write: (path, bytes, { force }) => {
          written.push([path, [...bytes], force]);
          return Promise.resolve(`/home/user/${path}`);
        },
      },
    };
    await mosaic(['drawing', 'create', 'Plan', '--folder', 'Work'], exporting);

    // Act
    const json = await mosaic(['drawing', 'export', 'Work/Plan', '--format', 'svg', '--json'], exporting);
    const text = await mosaic(
      ['drawing', 'export', 'work/plan', '--format', 'png', '-o', 'a.png', '--force'],
      exporting,
    );

    // Assert
    expect([json.exitCode, text.exitCode]).toEqual([0, 0]);
    expect(JSON.parse(json.stdout)).toEqual({
      path: 'Work/Plan.excalidraw',
      format: 'svg',
      output: '/home/user/Plan.svg',
      bytes: 3,
    });
    expect(text.stdout).toBe('Exported Work/Plan.excalidraw as PNG to /home/user/a.png.\n');
    expect(written).toEqual([
      ['Plan.svg', [...new TextEncoder().encode('svg')], false],
      ['a.png', [...new TextEncoder().encode('png')], true],
    ]);
  });

  it.each([
    ['no --format', ['drawing', 'export', 'Plan']],
    ['a format it does not make', ['drawing', 'export', 'Plan', '--format', 'jpg']],
  ])('given %s, when drawing export runs, then it exits 2 and draws nothing (UC-27)', async (_given, argv) => {
    const result = await mosaic([...argv, '--json']);

    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'usage' } });
  });

  it('given note edit --help, when run, then lists --from and --stdin and names $VISUAL and $EDITOR', async () => {
    const result = await mosaic(['note', 'edit', '--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('--from <file>');
    expect(result.stdout).toContain('--stdin');
    expect(result.stdout).toContain('$VISUAL');
  });

  it('given a note, when note edit --stdin runs with --json, then saves the text and prints the report without it', async () => {
    // Arrange
    const { services, vault } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    const withStdin = {
      ...services,
      noteInput: { ...services.noteInput, readStdin: () => Promise.resolve(new TextEncoder().encode('secret plan')) },
    };

    // Act
    const result = await mosaic(['note', 'edit', 'idea', '--stdin', '--json', '--no-input'], withStdin);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      itemId: expect.any(String) as string,
      path: 'Idea.md',
      changed: true,
      outcome: 'saved',
      conflictCopy: null,
      synced: true,
    });
    expect(new TextDecoder().decode(await vault.read('Idea.md'))).toBe('secret plan');
    expect(result.stdout + result.stderr).not.toContain('secret');
  });

  it('given --no-input, when note edit runs without --from or --stdin, then fails naming them and exits 2 (FR-CL-10)', async () => {
    // Arrange
    const { services } = await noteServices();

    // Act
    const result = await mosaic(['note', 'edit', 'Idea', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'usage', message: expect.stringContaining('--stdin') as string },
    });
  });

  it('given note --help and folder --help, when run, then list the organizing commands (UC-20)', async () => {
    const notes = await mosaic(['note', '--help']);
    const folders = await mosaic(['folder', '--help']);

    expect(notes.stdout).toMatch(/rename[\s\S]*move|move[\s\S]*rename/u);
    expect(folders.exitCode).toBe(0);
    expect(folders.stdout).toContain('Usage: mosaic folder [options] [command]');
    for (const command of ['create', 'rename', 'move']) {
      expect(folders.stdout).toContain(command);
    }
  });

  it('given a folder created, a note moved into it and the folder renamed with --json, when run, then each prints what it did and links follow (UC-20)', async () => {
    // Arrange
    const { services, vault } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    await mosaic(['note', 'create', 'Index'], services);
    await vault.write('Index.md', new TextEncoder().encode('[[Idea]]'));

    // Act
    const created = await mosaic(['folder', 'create', 'Projects', '--json'], services);
    const moved = await mosaic(['note', 'move', 'Idea', 'Projects', '--json'], services);
    const renamed = await mosaic(['folder', 'rename', 'Projects', 'Work', '--json'], services);
    const note = await mosaic(['note', 'rename', 'Work/Idea', 'Plan'], services);

    // Assert
    expect([created.exitCode, moved.exitCode, renamed.exitCode, note.exitCode]).toEqual([0, 0, 0, 0]);
    expect(JSON.parse(created.stdout)).toMatchObject({ path: 'Projects', synced: true });
    expect(JSON.parse(moved.stdout)).toMatchObject({ kind: 'note', to: 'Projects/Idea.md' });
    expect(JSON.parse(renamed.stdout)).toMatchObject({ kind: 'folder', from: 'Projects', to: 'Work' });
    expect(note.stdout).toBe('Renamed Work/Idea.md to Work/Plan.md and uploaded it. 1 link updated in 1 note.\n');
    expect(new TextDecoder().decode(await vault.read('Index.md'))).toBe('[[Plan]]');
  });

  it('given note links --help and note backlinks --help, when run, then they describe the commands (UC-21)', async () => {
    const notes = await mosaic(['note', '--help']);
    const links = await mosaic(['note', 'links', '--help']);
    const backlinks = await mosaic(['note', 'backlinks', '--help']);

    expect(notes.stdout).toMatch(/links[\s\S]*backlinks|backlinks[\s\S]*links/u);
    expect([links.exitCode, backlinks.exitCode]).toEqual([0, 0]);
    expect(links.stdout).toContain('mosaic note links Index --json');
    expect(backlinks.stdout).toContain('mosaic note backlinks Projects/Idea');
  });

  it('given a note linking to another, when note links and note backlinks run, then they print the links and exit 0 (UC-21)', async () => {
    // Arrange
    const { services, vault } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    await mosaic(['note', 'create', 'Index'], services);
    await vault.write('Index.md', new TextEncoder().encode('See [[Idea]] and [[Later]]\n'));

    // Act
    const links = await mosaic(['note', 'links', 'Index', '--json'], services);
    const backlinks = await mosaic(['note', 'backlinks', 'idea'], services);

    // Assert
    expect([links.exitCode, backlinks.exitCode]).toEqual([0, 0]);
    expect(JSON.parse(links.stdout)).toMatchObject({
      path: 'Index.md',
      links: [
        { path: 'Idea', target: 'Idea.md', line: 1 },
        { path: 'Later', target: null, line: 1 },
      ],
    });
    expect(backlinks.stdout).toBe('1 note links to Idea.md:\nIndex.md\n  line 1: See [[Idea]] and [[Later]]\n');
  });

  it('given note search --help and note tags --help, when run, then they describe the commands (UC-22)', async () => {
    const notes = await mosaic(['note', '--help']);
    const search = await mosaic(['note', 'search', '--help']);
    const tags = await mosaic(['note', 'tags', '--help']);

    expect(notes.stdout).toContain('search');
    expect([search.exitCode, tags.exitCode]).toEqual([0, 0]);
    expect(search.stdout).toContain('--tag <tag>');
    expect(search.stdout).toContain('--limit <n>');
    expect(search.stdout).toContain('mosaic note search weekly plan');
    expect(tags.stdout).toContain('mosaic note tags --json');
  });

  it('given notes, when note search and note tags run, then they print the matches and the tags and exit 0 (UC-22)', async () => {
    // Arrange
    const { services, vault } = await noteServices();
    await mosaic(['note', 'create', 'Plan'], services);
    await mosaic(['note', 'create', 'Other'], services);
    await vault.write('Plan.md', new TextEncoder().encode('The launch plan. #Work\n'));

    // Act
    const json = await mosaic(['note', 'search', 'launch', 'PLAN', '--json'], services);
    const text = await mosaic(['note', 'search', '--tag', 'work'], services);
    const none = await mosaic(['note', 'search', 'zebra'], services);
    const tags = await mosaic(['note', 'tags', '--json'], services);

    // Assert
    expect([json.exitCode, text.exitCode, none.exitCode, tags.exitCode]).toEqual([0, 0, 0, 0]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      tag: null,
      total: 1,
      results: [{ path: 'Plan.md', context: { text: 'The launch plan. #Work' }, line: 1 }],
    });
    expect(text.stdout).toBe('1 note matches with #work:\nPlan.md\n  line 1: The launch plan. **#Work**\n');
    expect(none.stdout).toBe('No notes match.\n');
    expect(JSON.parse(tags.stdout)).toEqual({ tags: [{ tag: 'work', notes: 1 }], outOfDate: false });
  });

  it('given neither words nor a tag, when note search runs with --json, then it fails as usage and exits 2', async () => {
    // Arrange
    const { services } = await noteServices();

    // Act
    const result = await mosaic(['note', 'search', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: { code: 'usage', message: 'Give the words to search for, or a tag with --tag <tag>.' },
    });
  });

  it('given note, drawing, attachment and folder --help, when run, then each lists delete, and delete --help says the Trash is the undo (UC-50)', async () => {
    const groups = await Promise.all(
      ['note', 'drawing', 'attachment', 'folder'].map((group) => mosaic([group, '--help'])),
    );
    const help = await mosaic(['folder', 'delete', '--help']);

    expect(groups.map((group) => group.exitCode)).toEqual([0, 0, 0, 0]);
    for (const group of groups) {
      expect(group.stdout).toContain('delete');
    }
    expect(help.stdout).toContain('mosaic folder delete Projects --json');
    expect(help.stdout).toContain('Trash');
  });

  it('given a note and a folder, when deleted with and without --json, then each prints what went to the Trash and exits 0 (UC-50)', async () => {
    // Arrange
    const { services, vault, trash } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    await mosaic(['note', 'create', 'Plan', '--folder', 'Work'], services);
    await mosaic(['note', 'create', 'Later', '--folder', 'Work'], services);

    // Act
    const note = await mosaic(['note', 'delete', 'idea'], services);
    const folder = await mosaic(['folder', 'delete', 'work', '--json'], services);

    // Assert
    expect([note.exitCode, folder.exitCode]).toEqual([0, 0]);
    expect(note.stdout).toBe('Moved Idea.md to the Trash and uploaded the change.\n');
    expect(JSON.parse(folder.stdout)).toMatchObject({
      kind: 'folder',
      path: 'Work',
      files: ['Work/Later.md', 'Work/Plan.md'],
      folders: ['Work'],
      unpinned: 0,
      synced: true,
    });
    expect(await vault.list()).toEqual([]);
    expect((await trash.list()).length).toBe(3);
  });

  it('given trash --help and trash restore --help, when run, then they list list and restore, and restore says it takes a path or an id (UC-51)', async () => {
    // Act
    const group = await mosaic(['trash', '--help']);
    const help = await mosaic(['trash', 'restore', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toContain('list');
    expect(group.stdout).toContain('restore');
    expect(help.stdout).toContain('mosaic trash restore Projects --json');
    expect(help.stdout).toContain('numbered');
    expect(help.stdout).toContain('--project <issue-project-key>');
    expect(help.stdout).toContain('An issue never goes to the Inbox');
  });

  it('given a note in the Trash, when trash restore runs with --project, then it fails with trash-project-not-needed, exits 2, and the note stays in the Trash (UC-51 AF-05)', async () => {
    // Arrange
    const { services } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    await mosaic(['note', 'delete', 'idea'], services);

    // Act
    const result = await mosaic(['trash', 'restore', 'Idea.md', '--project', 'web', '--json'], services);
    const listed = await mosaic(['trash', 'list', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'trash-project-not-needed' } });
    expect((JSON.parse(listed.stdout) as { entries: unknown[] }).entries).toHaveLength(1);
  });

  it('given a note and a folder in the Trash, when trash list and trash restore run with and without --json, then each prints the Trash and what came back, and exits 0 (UC-51)', async () => {
    // Arrange
    const { services, vault, trash } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    await mosaic(['note', 'create', 'Plan', '--folder', 'Work'], services);
    await mosaic(['note', 'delete', 'idea'], services);
    await mosaic(['folder', 'delete', 'work'], services);

    // Act
    const listed = await mosaic(['trash', 'list', '--json'], services);
    const text = await mosaic(['trash', 'list'], services);
    const note = await mosaic(['trash', 'restore', 'Idea.md'], services);
    const folder = await mosaic(['trash', 'restore', 'work', '--json'], services);
    const empty = await mosaic(['trash', 'list'], services);

    // Assert
    expect([listed.exitCode, text.exitCode, note.exitCode, folder.exitCode, empty.exitCode]).toEqual([0, 0, 0, 0, 0]);
    expect((JSON.parse(listed.stdout) as { entries: unknown[] }).entries).toEqual([
      expect.objectContaining({ kind: 'folder', path: 'Work', files: ['Work/Plan.md'], expired: false }),
      expect.objectContaining({ kind: 'note', path: 'Idea.md', files: ['Idea.md'], expired: false }),
    ]);
    expect(text.stdout).toMatch(/^Work \(folder, with 1 file\), deleted \d{4}-\d{2}-\d{2}, (?:30|29) days left\. Id /u);
    expect(note.stdout).toBe('Restored Idea.md and uploaded the change.\n');
    expect(JSON.parse(folder.stdout)).toMatchObject({
      kind: 'folder',
      path: 'Work',
      files: ['Work/Plan.md'],
      synced: true,
    });
    expect(empty.stdout).toBe('The Trash is empty.\n');
    expect((await vault.list()).map((entry) => entry.path).sort()).toEqual(['Idea.md', 'Work/Plan.md']);
    expect(await trash.list()).toEqual([]);
  });

  it('given trash --help, trash delete --help and trash empty --help, when run, then they list delete and empty, each saying how --yes answers (UC-52)', async () => {
    // Act
    const group = await mosaic(['trash', '--help']);
    const deleting = await mosaic(['trash', 'delete', '--help']);
    const emptying = await mosaic(['trash', 'empty', '--help']);

    // Assert
    expect([group.exitCode, deleting.exitCode, emptying.exitCode]).toEqual([0, 0, 0]);
    expect(group.stdout).toContain('delete');
    expect(group.stdout).toContain('empty');
    for (const help of [deleting, emptying]) {
      expect(help.stdout).toContain('--yes');
      expect(help.stdout).toContain('cannot be restored');
    }
    expect(deleting.stdout).toContain('mosaic trash delete Ideas/Plan.md --yes --json --no-input');
    expect(emptying.stdout).toContain('mosaic trash empty --yes');
  });

  it('given notes in the Trash, when trash delete and trash empty run with --yes, then each deletes permanently, prints what went and exits 0 (UC-52)', async () => {
    // Arrange
    const { services, trash } = await noteServices();
    await mosaic(['note', 'create', 'Idea'], services);
    await mosaic(['note', 'create', 'Plan'], services);
    await mosaic(['note', 'create', 'Kept'], services);
    await mosaic(['note', 'delete', 'idea'], services);
    await mosaic(['note', 'delete', 'plan'], services);

    // Act
    const deleted = await mosaic(['trash', 'delete', 'Idea.md', '--yes', '--json'], services);
    const emptied = await mosaic(['trash', 'empty', '--yes'], services);
    const empty = await mosaic(['trash', 'list'], services);

    // Assert
    expect([deleted.exitCode, emptied.exitCode, empty.exitCode]).toEqual([0, 0, 0]);
    expect(JSON.parse(deleted.stdout)).toMatchObject({
      kind: 'note',
      path: 'Idea.md',
      synced: true,
      restoredElsewhere: [],
    });
    expect(emptied.stdout).toBe('Emptied the Trash: 1 item deleted permanently, on every device.\n');
    expect(empty.stdout).toBe('The Trash is empty.\n');
    expect(await trash.list()).toEqual([]);
  });

  it.each([[['trash', 'delete', 'Idea.md']], [['trash', 'empty']]])(
    'given %j --json --no-input without --yes, when run, then it fails naming --yes, exits 2, and nothing is deleted (FR-CL-10)',
    async (command) => {
      // Arrange
      const { services, trash } = await noteServices();
      await mosaic(['note', 'create', 'Idea'], services);
      await mosaic(['note', 'delete', 'idea'], services);

      // Act
      const result = await mosaic([...command, '--json', '--no-input'], services);

      // Assert
      expect(result.exitCode).toBe(EXIT_CODES.usage);
      expect((JSON.parse(result.stderr) as { error: { message: string } }).error.message).toContain('--yes');
      expect((await trash.list()).length).toBe(1);
    },
  );

  it('given nothing in the Trash at a path, when trash restore runs with --json, then it fails with trash-entry-not-found and exits 2 (UC-51)', async () => {
    // Arrange
    const { services } = await noteServices();

    // Act
    const result = await mosaic(['trash', 'restore', 'Nothing.md', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'trash-entry-not-found' } });
  });

  it('given a drawing that is not there, when drawing delete runs with --json, then it fails with drawing-not-found and exits 2 (UC-50)', async () => {
    // Arrange
    const { services } = await noteServices();

    // Act
    const result = await mosaic(['drawing', 'delete', 'Nothing', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'drawing-not-found' } });
  });

  it('given a folder moved into itself, when folder move runs with --json, then fails with folder-into-itself and exits 2 (AF-02)', async () => {
    // Arrange
    const { services } = await noteServices();
    await mosaic(['note', 'create', 'Idea', '--folder', 'Work/Sub'], services);

    // Act
    const result = await mosaic(['folder', 'move', 'Work', 'Work/Sub', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'folder-into-itself' } });
  });
});

/** A signed-in full device holding the vault's keys, over a remote that holds them wrapped. */
async function projectServices() {
  const vault = await unlockedVault();
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: 'c0ffee00-0000-4000-8000-000000000001',
    accessToken: 'access-1',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal-1',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  await new VaultKeyStore(storage).save(vault.keys);
  const { store } = await createMemoryRecordStore();
  const services = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => vault.remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  return { services, remote: vault.remote };
}

describe('mosaic project (UC-28 to UC-31)', () => {
  it('given project --help and project create --help, when run, then they list create and list, the kinds and examples', async () => {
    // Act
    const group = await mosaic(['project', '--help']);
    const help = await mosaic(['project', 'create', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toContain('create');
    expect(group.stdout).toContain('list');
    expect(help.stdout).toContain('--kind <kind>');
    expect(help.stdout).toContain('"normal", "issue"');
    expect(help.stdout).toContain('--key <key>');
    expect(help.stdout).toContain('mosaic project create --kind issue "Mosaic app" --key app --json');
    expect(help.stdout).toContain('An agent device is refused');
  });

  it('given a normal and an issue project created, when listed with and without --json, then each prints and exits 0', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const normal = await mosaic(['project', 'create', '--kind', 'normal', 'Home renovation'], services);
    const issue = await mosaic(
      ['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app', '--json'],
      services,
    );
    const listed = await mosaic(['project', 'list', '--json'], services);
    const text = await mosaic(['project', 'list'], services);

    // Assert
    expect([normal.exitCode, issue.exitCode, listed.exitCode, text.exitCode]).toEqual([0, 0, 0, 0]);
    expect(normal.stdout).toBe(
      'Created the normal project Home renovation (key home-renovation), with the columns To do, Doing and Done, and uploaded it.\n',
    );
    expect(JSON.parse(issue.stdout)).toMatchObject({
      project: { kind: 'issue', name: 'Mosaic app', key: 'app', inbox: false, openWorkItems: 0 },
      board: { view: 'Board', columns: ['To do', 'Doing', 'Closed'] },
      synced: true,
    });
    expect(
      (JSON.parse(listed.stdout) as { projects: { key: string }[] }).projects.map((project) => project.key),
    ).toEqual(['home-renovation', 'app']);
    expect(text.stdout).toBe(
      [
        'home-renovation  normal  0 open work items  Home renovation',
        'app              issue   0 open work items  Mosaic app',
        '',
      ].join('\n'),
    );
  });

  it('given a taken name, when created with --json, then it fails as a usage error saying why (AF-02)', async () => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);

    // Act
    const result = await mosaic(['project', 'create', '--kind', 'issue', 'HOME', '--key', 'other', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'project-name-taken',
        message: 'Another project already has this name (names are compared ignoring case).',
      },
    });
  });

  it('given project rename --help, when run, then it lists --name, --key and examples, and says the old key no longer addresses it', async () => {
    // Act
    const group = await mosaic(['project', '--help']);
    const help = await mosaic(['project', 'rename', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toContain('rename');
    expect(help.stdout).toContain('<project>');
    expect(help.stdout).toContain('--name <name>');
    expect(help.stdout).toContain('--key <key>');
    expect(help.stdout).toContain('mosaic project rename app --key mosaic --json');
    expect(help.stdout).toContain('the old key no longer does');
    expect(help.stdout).toContain('An agent device is refused');
  });

  it('given a project, when renamed with and without --json, then each prints and exits 0, and the list shows it', async () => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);

    // Act
    const text = await mosaic(['project', 'rename', 'app', '--name', 'Mosaic'], services);
    const json = await mosaic(['project', 'rename', 'app', '--key', 'mosaic', '--json'], services);
    const listed = await mosaic(['project', 'list', '--json'], services);

    // Assert
    expect([text.exitCode, json.exitCode, listed.exitCode]).toEqual([0, 0, 0]);
    expect(text.stdout).toBe('Renamed the project Mosaic app (key app) to Mosaic (key app), and uploaded it.\n');
    expect(JSON.parse(json.stdout)).toMatchObject({
      project: { kind: 'issue', name: 'Mosaic', key: 'mosaic', inbox: false, openWorkItems: 0 },
      previous: { name: 'Mosaic', key: 'app' },
      synced: true,
    });
    expect(
      (JSON.parse(listed.stdout) as { projects: { key: string }[] }).projects.map((project) => project.key),
    ).toEqual(['mosaic']);
  });

  it.each([
    ['neither --name nor --key', ['project', 'rename', 'home'], 'usage'],
    ['a key no project has', ['project', 'rename', 'nothing', '--name', 'Other'], 'project-not-found'],
    ['a name another project has', ['project', 'rename', 'home', '--name', 'OFFICE'], 'project-name-taken'],
    ['an invalid key', ['project', 'rename', 'home', '--key', 'My Home'], 'project-key-invalid'],
    ["the Inbox's key", ['project', 'rename', 'home', '--key', 'inbox'], 'project-key-reserved'],
  ])('given %s, when renamed with --json, then it fails as a usage error saying why', async (_case, argv, code) => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);
    await mosaic(['project', 'create', '--kind', 'normal', 'Office'], services);

    // Act
    const result = await mosaic([...argv, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });

  it('given project delete --help, when run, then it lists --tasks, --issues and --yes, with examples, and says where it goes', async () => {
    // Act
    const group = await mosaic(['project', '--help']);
    const help = await mosaic(['project', 'delete', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toContain('delete');
    expect(help.stdout).toContain('<project>');
    expect(help.stdout).toContain('--tasks <where>');
    expect(help.stdout).toContain('--issues <where>');
    expect(help.stdout).toContain('--yes');
    expect(help.stdout).toContain('mosaic project delete app --issues api --yes --json');
    expect(help.stdout).toContain('The Inbox cannot be deleted');
    expect(help.stdout).toContain('An agent device is refused');
  });

  it('given a project, when deleted with --yes, then it prints and exits 0, the Trash lists it, and restored it is listed again', async () => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);

    // Act
    const deleted = await mosaic(['project', 'delete', 'app', '--yes', '--no-input'], services);
    const trash = await mosaic(['trash', 'list', '--json'], services);
    const restored = await mosaic(['trash', 'restore', 'Mosaic app', '--json'], services);
    const listed = await mosaic(['project', 'list', '--json'], services);

    // Assert
    expect([deleted.exitCode, trash.exitCode, restored.exitCode, listed.exitCode]).toEqual([0, 0, 0, 0]);
    expect(deleted.stdout).toBe('Deleted the project Mosaic app (key app) to the Trash, and uploaded the change.\n');
    expect(JSON.parse(trash.stdout)).toMatchObject({
      entries: [{ kind: 'project', path: 'Mosaic app', daysLeft: 30, project: { kind: 'issue', key: 'app' } }],
    });
    expect(JSON.parse(restored.stdout)).toMatchObject({
      kind: 'project',
      path: 'Mosaic app',
      project: { kind: 'issue', key: 'app', fromKey: 'app' },
    });
    expect(
      (JSON.parse(listed.stdout) as { projects: { key: string }[] }).projects.map((project) => project.key),
    ).toEqual(['app']);
  });

  it.each([
    ['no --yes with --no-input', ['project', 'delete', 'home', '--no-input'], 'usage'],
    ['a key no project has', ['project', 'delete', 'nothing', '--yes'], 'project-not-found'],
    ['--issues for a normal project', ['project', 'delete', 'home', '--issues', 'trash', '--yes'], 'usage'],
    ['--tasks of neither inbox nor trash', ['project', 'delete', 'home', '--tasks', 'elsewhere', '--yes'], 'usage'],
  ])('given %s, when deleted with --json, then it fails as a usage error saying why', async (_case, argv, code) => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);

    // Act
    const result = await mosaic([...argv, '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });

  it('given project column --help, when run, then it lists add, rename, move, remove and list, with their arguments and examples', async () => {
    // Act
    const group = await mosaic(['project', 'column', '--help']);
    const move = await mosaic(['project', 'column', 'move', '--help']);
    const remove = await mosaic(['project', 'column', 'remove', '--help']);

    // Assert
    expect([group.exitCode, move.exitCode, remove.exitCode]).toEqual([0, 0, 0]);
    for (const command of ['add', 'rename', 'move', 'remove', 'list']) {
      expect(group.stdout).toContain(command);
    }
    expect(move.stdout).toContain('--to <position>');
    expect(move.stdout).toContain('mosaic project column move home Done --to 1');
    expect(remove.stdout).toContain('--move-to <column>');
    expect(remove.stdout).toContain('An agent device is refused');
  });

  it('given a project, when its columns are added, renamed, moved, removed and listed, with and without --json, then each prints and exits 0', async () => {
    // Arrange
    const { services } = await projectServices();
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);

    // Act
    const added = await mosaic(['project', 'column', 'add', 'home', 'Review'], services);
    const renamed = await mosaic(['project', 'column', 'rename', 'home', 'review', 'Check', '--json'], services);
    const moved = await mosaic(['project', 'column', 'move', 'home', 'Check', '--to', '1'], services);
    const removed = await mosaic(['project', 'column', 'remove', 'home', 'Doing', '--move-to', 'Done'], services);
    const listed = await mosaic(['project', 'column', 'list', 'home', '--json'], services);
    const text = await mosaic(['project', 'column', 'list', 'home'], services);

    // Assert
    expect([added, renamed, moved, removed, listed, text].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(added.stdout).toBe(
      'Added the column Review to the project Home (key home): To do, Doing, Review and Done, and uploaded it.\n',
    );
    expect(JSON.parse(renamed.stdout)).toMatchObject({
      column: { name: 'Check', position: 3 },
      previous: { name: 'Review' },
      synced: true,
    });
    expect(moved.stdout).toBe(
      'Moved the column Check of the project Home (key home) from position 3 to 1: Check, To do, Doing and Done, and uploaded it.\n',
    );
    expect(removed.stdout).toBe(
      'Removed the column Doing of the project Home (key home): Check, To do and Done, and uploaded it.\n',
    );
    expect(JSON.parse(listed.stdout)).toMatchObject({
      project: { key: 'home', name: 'Home' },
      columns: [
        { name: 'Check', position: 1, workItems: 0 },
        { name: 'To do', position: 2, workItems: 0 },
        { name: 'Done', position: 3, workItems: 0 },
      ],
    });
    expect(text.stdout).toBe(
      ['1  0 work items  Check', '2  0 work items  To do', '3  0 work items  Done', ''].join('\n'),
    );
  });

  it.each([
    ['an empty name', ['project', 'column', 'add', 'home', ' '], 'column-name-required'],
    ['a column the board does not have', ['project', 'column', 'rename', 'home', 'Later', 'Soon'], 'column-not-found'],
    [
      'a position the board does not have',
      ['project', 'column', 'move', 'home', 'Done', '--to', '9'],
      'column-position-invalid',
    ],
    ['no --to', ['project', 'column', 'move', 'home', 'Done'], 'usage'],
  ])(
    'given %s, when a column command runs with --json, then it fails as a usage error saying why',
    async (_case, argv, code) => {
      // Arrange
      const { services } = await projectServices();
      await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);

      // Act
      const result = await mosaic([...argv, '--json'], services);

      // Assert
      expect(result.exitCode).toBe(EXIT_CODES.usage);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
    },
  );

  it('given no project argument, when renamed, then it is a usage error', async () => {
    // Act
    const result = await mosaic(['project', 'rename', '--name', 'Home']);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
  });

  it.each([
    ['no --kind', ['project', 'create', 'Home']],
    ['a kind there is not', ['project', 'create', '--kind', 'shared', 'Home']],
    ['no name', ['project', 'create', '--kind', 'normal']],
  ])('given %s, when created, then it is a usage error', async (_case, argv) => {
    // Act
    const result = await mosaic(argv);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
  });
});

describe('mosaic task from-line (UC-37)', () => {
  it('given task from-line --help, when run, then it lists its arguments, --project and examples', async () => {
    // Act
    const group = await mosaic(['task', '--help']);
    const help = await mosaic(['task', 'from-line', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toContain('from-line');
    for (const part of ['<note>', '<line>', '--project <key>', 'mosaic task from-line House/Plans 4']) {
      expect(help.stdout).toContain(part);
    }
  });

  it('given a line that is no number, when run with --json, then it is a usage error with exit 2', async () => {
    // Act
    const result = await mosaic(['task', 'from-line', 'Plans', 'first', '--json']);

    // Assert
    expect([result.exitCode, result.stdout, JSON.parse(result.stderr)]).toEqual([
      2,
      '',
      { error: { code: 'usage', message: '<line> is the line’s number in the note: 1 for the first.' } },
    ]);
  });
});

describe('mosaic task (UC-32)', () => {
  it('given task --help and task create --help, when run, then they list create and list, the options and examples', async () => {
    // Act
    const group = await mosaic(['task', '--help']);
    const help = await mosaic(['task', 'create', '--help']);

    // Assert
    expect([group.exitCode, help.exitCode]).toEqual([0, 0]);
    expect(group.stdout).toContain('create');
    expect(group.stdout).toContain('list');
    for (const option of [
      '--project <key>',
      '--description <markdown>',
      '--description-file <path>',
      '--start <date>',
      '--due <date>',
      '--due-time <time>',
      '--tag <tag>',
      '--estimate <sessions>',
      '--link <note>',
      '--subtask <text>',
    ]) {
      expect(help.stdout).toContain(option);
    }
    expect(help.stdout).toContain('mosaic task create "Paint the hall" --project home --due 2026-12-12');
  });

  it('given repeated options, when a task is created and listed with --json, then it has them all and exits 0', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);

    // Act
    const created = await mosaic(
      [
        'task',
        'create',
        'Paint the hall',
        '--project',
        'home',
        '--due',
        '2026-12-12',
        '--due-time',
        '18:30',
        '--tag',
        'paint',
        '--tag',
        'diy',
        '--estimate',
        '3',
        '--subtask',
        'Buy paint',
        '--subtask',
        'Tape',
        '--json',
      ],
      services,
    );
    const inbox = await mosaic(['task', 'create', 'Call the bank'], services);
    const listed = await mosaic(['task', 'list', '--project', 'home', '--json'], services);
    const text = await mosaic(['task', 'list'], services);

    // Assert
    expect([created.exitCode, inbox.exitCode, listed.exitCode, text.exitCode]).toEqual([0, 0, 0, 0]);
    expect(JSON.parse(created.stdout)).toMatchObject({
      task: {
        project: { key: 'home' },
        column: { name: 'To do' },
        title: 'Paint the hall',
        dueDate: '2026-12-12',
        dueTime: '18:30',
        tags: ['diy', 'paint'],
        estimate: 3,
        subtasks: [
          { text: 'Buy paint', done: false },
          { text: 'Tape', done: false },
        ],
      },
      synced: true,
    });
    expect(inbox.stdout).toBe('Created the task in Inbox (key inbox), column To do, and uploaded it.\n');
    expect((JSON.parse(listed.stdout) as { tasks: { title: string }[] }).tasks.map((task) => task.title)).toEqual([
      'Paint the hall',
    ]);
    const ids = (JSON.parse((await mosaic(['task', 'list', '--json'], services)).stdout) as TasksReport).tasks.map(
      (task) => task.id.slice(0, 8),
    );
    expect(text.stdout).toBe(
      [
        `${ids[0] ?? ''}  inbox  To do  -                 Call the bank`,
        `${ids[1] ?? ''}  home   To do  2026-12-12 18:30  Paint the hall`,
        '',
      ].join('\n'),
    );
  });

  it('given task edit, subtask and delete --help, when run, then they list their options and examples', async () => {
    // Act
    const group = await mosaic(['task', '--help']);
    const edit = await mosaic(['task', 'edit', '--help']);
    const subtask = await mosaic(['task', 'subtask', '--help']);
    const show = await mosaic(['task', 'show', '--help']);
    const remove = await mosaic(['task', 'delete', '--help']);

    // Assert
    expect([group, edit, subtask, show, remove].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
    for (const command of ['show', 'edit', 'subtask', 'delete']) {
      expect(group.stdout).toContain(command);
    }
    for (const option of [
      '--title <title>',
      '--description <markdown>',
      '--description-file <path>',
      '--start <date>',
      '--no-start',
      '--due <date>',
      '--no-due',
      '--due-time <time>',
      '--no-due-time',
      '--add-tag <tag>',
      '--remove-tag <tag>',
      '--estimate <sessions>',
      '--no-estimate',
      '--link <note>',
      '--unlink <note>',
      '--project <key>',
    ]) {
      expect(edit.stdout).toContain(option);
    }
    for (const command of ['add', 'check', 'uncheck', 'rename', 'remove', 'move']) {
      expect(subtask.stdout).toContain(command);
    }
    expect(edit.stdout).toContain('mosaic task edit 3f2a91c4 --due 2026-12-12 --add-tag diy');
    expect(remove.stdout).toContain('mosaic trash restore');
  });

  it('given a task, when shown, edited, its subtasks changed and deleted with --json, then each says what it did and exits 0', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);
    const created = await mosaic(
      ['task', 'create', 'Paint', '--project', 'home', '--subtask', 'Buy paint', '--json'],
      services,
    );
    const id = (JSON.parse(created.stdout) as { task: TaskReport }).task.id;
    const short = id.slice(0, 8);

    // Act
    const shown = await mosaic(['task', 'show', short], services);
    const edited = await mosaic(
      [
        'task',
        'edit',
        short,
        '--title',
        'Paint the hall',
        '--due',
        '2026-12-12',
        '--add-tag',
        'diy',
        '--add-tag',
        'home',
        '--estimate',
        '2',
        '--json',
      ],
      services,
    );
    const cleared = await mosaic(
      ['task', 'edit', short, '--no-due', '--no-estimate', '--remove-tag', 'home', '--json'],
      services,
    );
    const moved = await mosaic(['task', 'edit', short, '--project', 'inbox'], services);
    const added = await mosaic(['task', 'subtask', 'add', short, 'Sand', '--at', '1'], services);
    const checked = await mosaic(['task', 'subtask', 'check', short, '2', '--json'], services);
    const unchecked = await mosaic(['task', 'subtask', 'uncheck', short, '2'], services);
    const renamed = await mosaic(['task', 'subtask', 'rename', short, '1', 'Sand the walls'], services);
    const reordered = await mosaic(['task', 'subtask', 'move', short, '1', '--to', '2'], services);
    const removed = await mosaic(['task', 'subtask', 'remove', short, '2', '--json'], services);
    const deleted = await mosaic(['task', 'delete', short, '--json'], services);

    // Assert
    const results = [shown, edited, cleared, moved, added, checked, unchecked, renamed, reordered, removed, deleted];
    expect(results.map((result) => result.exitCode)).toEqual(results.map(() => 0));
    expect(shown.stdout).toContain(`Paint\nId ${id}\nProject Home (key home), column To do`);
    expect(JSON.parse(edited.stdout)).toMatchObject({
      task: { title: 'Paint the hall', dueDate: '2026-12-12', tags: ['diy', 'home'], estimate: 2 },
      movedFrom: null,
      synced: true,
    });
    expect(JSON.parse(cleared.stdout)).toMatchObject({ task: { dueDate: null, estimate: null, tags: ['diy'] } });
    expect(moved.stdout).toBe(
      'Moved the task from Home (key home) to Inbox (key inbox), column To do, and uploaded it.\n',
    );
    expect(added.stdout).toBe('Added subtask 1 to the task, and uploaded it.\n');
    expect(JSON.parse(checked.stdout)).toMatchObject({ action: 'checked', subtask: { number: 2 } });
    expect(unchecked.stdout).toBe('Unticked subtask 2 of the task, and uploaded it.\n');
    expect(renamed.stdout).toBe('Renamed subtask 1 of the task, and uploaded it.\n');
    expect(reordered.stdout).toBe('Moved subtask 1 of the task to 2, and uploaded it.\n');
    expect(JSON.parse(removed.stdout)).toMatchObject({
      action: 'removed',
      task: { subtasks: [{ text: 'Buy paint', done: false }] },
    });
    expect(JSON.parse(deleted.stdout)).toMatchObject({ task: { id }, synced: true });
  });

  it.each<[string, string[], string]>([
    ['no change', ['task', 'edit', 'TASK'], 'usage'],
    ['an id no task has', ['task', 'edit', 'nope', '--title', 'Paint'], 'task-not-found'],
    ['a subtask number past the last', ['task', 'subtask', 'check', 'TASK', '9'], 'subtask-not-found'],
    ['no --to', ['task', 'subtask', 'move', 'TASK', '1'], 'usage'],
  ])('given %s, when run with --json, then it fails as a usage error saying why', async (_case, argv, code) => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    const created = await mosaic(['task', 'create', 'Paint', '--subtask', 'Sand', '--json'], services);
    const id = (JSON.parse(created.stdout) as { task: TaskReport }).task.id;

    // Act
    const result = await mosaic([...argv.map((arg) => (arg === 'TASK' ? id : arg)), '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
  });

  it('given issue show, edit and subtask --help, when run, then they list their options and examples (UC-62)', async () => {
    // Act
    const group = await mosaic(['issue', '--help']);
    const create = await mosaic(['issue', 'create', '--help']);
    const edit = await mosaic(['issue', 'edit', '--help']);
    const subtask = await mosaic(['issue', 'subtask', '--help']);
    const show = await mosaic(['issue', 'show', '--help']);

    // Assert
    expect([group, create, edit, subtask, show].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
    for (const command of ['create', 'show', 'edit', 'subtask']) {
      expect(group.stdout).toContain(command);
    }
    expect(create.stdout).toContain('--due-time <time>');
    for (const option of [
      '--title <title>',
      '--description <markdown>',
      '--description-file <path>',
      '--start <date>',
      '--no-start',
      '--due <date>',
      '--no-due',
      '--due-time <time>',
      '--no-due-time',
      '--add-label <label>',
      '--remove-label <label>',
      '--estimate <sessions>',
      '--no-estimate',
      '--link <note>',
      '--unlink <note>',
      '--project <key>',
    ]) {
      expect(edit.stdout).toContain(option);
    }
    for (const command of ['add', 'check', 'uncheck', 'rename', 'remove', 'move']) {
      expect(subtask.stdout).toContain(command);
    }
    expect(edit.stdout).toContain('mosaic issue edit app#12 --project web');
    expect(show.stdout).toContain('app#12');
  });

  it('given an issue, when shown, edited, its subtasks changed and moved by its reference, then each says what it did and exits 0 (UC-62)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic web', '--key', 'web'], services);
    await mosaic(
      ['issue', 'create', 'app', '--title', 'Fix the login', '--label', 'bug', '--subtask', 'Reproduce'],
      services,
    );

    // Act
    const shown = await mosaic(['issue', 'show', 'app#1'], services);
    const edited = await mosaic(
      [
        'issue',
        'edit',
        'APP#1',
        '--title',
        'Fix the login page',
        '--due',
        '2026-12-20',
        '--due-time',
        '18:00',
        '--add-label',
        'ui',
        '--remove-label',
        'BUG',
        '--json',
      ],
      services,
    );
    const cleared = await mosaic(['issue', 'edit', 'app#1', '--no-due-time'], services);
    const added = await mosaic(['issue', 'subtask', 'add', 'app#1', 'Fix it'], services);
    const checked = await mosaic(['issue', 'subtask', 'check', 'app#1', '1', '--json'], services);
    const unchecked = await mosaic(['issue', 'subtask', 'uncheck', 'app#1', '1'], services);
    const renamed = await mosaic(['issue', 'subtask', 'rename', 'app#1', '2', 'Fix the form'], services);
    const reordered = await mosaic(['issue', 'subtask', 'move', 'app#1', '2', '--to', '1'], services);
    const removed = await mosaic(['issue', 'subtask', 'remove', 'app#1', '2', '--json'], services);
    const moved = await mosaic(['issue', 'edit', 'app#1', '--project', 'web', '--json'], services);
    const movedText = await mosaic(['issue', 'edit', 'web#1', '--project', 'app'], services);

    // Assert
    const results = [shown, edited, cleared, added, checked, unchecked, renamed, reordered, removed, moved, movedText];
    expect(results.map((result) => result.exitCode)).toEqual(results.map(() => 0));
    expect(shown.stdout).toContain('Fix the login\nIssue app#1\n');
    expect(shown.stdout).toContain('Labels bug\n');
    expect(JSON.parse(edited.stdout)).toMatchObject({
      issue: { reference: 'app#1', title: 'Fix the login page', dueDate: '2026-12-20', dueTime: '18:00', tags: ['ui'] },
      movedFrom: null,
      synced: true,
    });
    expect(cleared.stdout).toBe('Changed issue app#1 in Mosaic app (key app), column To do, and uploaded it.\n');
    expect(added.stdout).toBe('Added subtask 2 to issue app#1, and uploaded it.\n');
    expect(JSON.parse(checked.stdout)).toMatchObject({
      action: 'checked',
      subtask: { number: 1 },
      issue: { number: 1 },
    });
    expect(unchecked.stdout).toBe('Unticked subtask 1 of issue app#1, and uploaded it.\n');
    expect(renamed.stdout).toBe('Renamed subtask 2 of issue app#1, and uploaded it.\n');
    expect(reordered.stdout).toBe('Moved subtask 2 of issue app#1 to 1, and uploaded it.\n');
    expect(JSON.parse(removed.stdout)).toMatchObject({
      action: 'removed',
      issue: { subtasks: [{ text: 'Fix the form', done: false }] },
    });
    expect(JSON.parse(moved.stdout)).toMatchObject({
      issue: { project: { key: 'web' }, number: 1, reference: 'web#1', column: { name: 'To do' } },
      movedFrom: { key: 'app', name: 'Mosaic app', reference: 'app#1' },
      synced: true,
    });
    expect(movedText.stdout).toBe(
      'Moved issue web#1 from Mosaic web (key web) to Mosaic app (key app), column To do: it is app#2 now, and uploaded it.\n',
    );
  });

  it('given issue close and reopen --help, when run, then they list --not-planned and examples (UC-63)', async () => {
    // Act
    const group = await mosaic(['issue', '--help']);
    const close = await mosaic(['issue', 'close', '--help']);
    const reopen = await mosaic(['issue', 'reopen', '--help']);

    // Assert
    expect([group, close, reopen].map((result) => result.exitCode)).toEqual([0, 0, 0]);
    expect(group.stdout).toContain('close');
    expect(group.stdout).toContain('reopen');
    expect(close.stdout).toContain('--not-planned');
    expect(close.stdout).toContain('mosaic issue close app#12 --not-planned --json');
    expect(reopen.stdout).toContain('mosaic issue reopen app#12 --json');
  });

  it('given an issue, when it is closed, its reason changed, listed and reopened by its reference, then each says what it did and exits 0 (UC-63)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
    await mosaic(['issue', 'create', 'app', '--title', 'Fix the login'], services);

    // Act
    const closed = await mosaic(['issue', 'close', 'app#1'], services);
    const changed = await mosaic(['issue', 'close', 'APP#1', '--not-planned', '--json'], services);
    const shown = await mosaic(['issue', 'show', 'app#1'], services);
    const listed = await mosaic(['task', 'list', '--project', 'app', '--json'], services);
    const reopened = await mosaic(['issue', 'reopen', 'app#1'], services);
    const missing = await mosaic(['issue', 'close', 'app#9', '--json'], services);

    // Assert
    expect([closed, changed, shown, listed, reopened].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
    expect(closed.stdout).toBe('Closed issue app#1 as completed, in Closed, and uploaded it.\n');
    expect(JSON.parse(changed.stdout)).toMatchObject({
      issue: { reference: 'app#1', done: true, closeReason: 'NotPlanned', column: { name: 'Closed' } },
      action: 'closed',
      changed: true,
      from: { column: { name: 'Closed' }, closeReason: 'Completed' },
      synced: true,
    });
    expect(shown.stdout).toContain('Fix the login\nIssue app#1\nClosed — not planned\n');
    expect(JSON.parse(listed.stdout)).toMatchObject({ tasks: [{ reference: 'app#1', closeReason: 'NotPlanned' }] });
    expect(reopened.stdout).toBe('Reopened issue app#1, in To do, and uploaded it.\n');
    expect(missing.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(missing.stderr)).toMatchObject({ error: { code: 'issue-not-found' } });
  });

  it.each<[string, string[], string]>([
    ['no change', ['issue', 'edit', 'app#1'], 'usage'],
    ['a reference no issue has', ['issue', 'edit', 'app#9', '--title', 'Fix'], 'issue-not-found'],
    ['a task given as an issue', ['issue', 'show', 'TASK'], 'issue-not-found'],
    ['a normal project to move to', ['issue', 'edit', 'app#1', '--project', 'inbox'], 'issue-project-not-issue'],
    ['a due time without a due date', ['issue', 'edit', 'app#1', '--due-time', '18:00'], 'task-due-date-required'],
    [
      'a start after the due date',
      ['issue', 'edit', 'app#1', '--start', '2026-12-21', '--due', '2026-12-20'],
      'task-start-after-due',
    ],
    ['an empty title', ['issue', 'edit', 'app#1', '--title', ' '], 'task-title-required'],
    ['a subtask number past the last', ['issue', 'subtask', 'check', 'app#1', '9'], 'subtask-not-found'],
  ])(
    'given %s, when an issue command runs with --json, then it fails as a usage error saying why (UC-62 AF-01)',
    async (_case, argv, code) => {
      // Arrange
      const { services } = await projectServices();
      await makeInbox(services, () => undefined);
      await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
      await mosaic(['issue', 'create', 'app', '--title', 'Fix the login'], services);
      const created = await mosaic(['task', 'create', 'Paint', '--json'], services);
      const id = (JSON.parse(created.stdout) as { task: TaskReport }).task.id;

      // Act
      const result = await mosaic([...argv.map((arg) => (arg === 'TASK' ? id : arg)), '--json'], services);

      // Assert
      expect(result.exitCode).toBe(EXIT_CODES.usage);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
    },
  );

  it('given issue comment, its edit and delete, and issue comments --help, when run, then they list their options and examples (UC-64)', async () => {
    // Act
    const group = await mosaic(['issue', '--help']);
    const comment = await mosaic(['issue', 'comment', '--help']);
    const edit = await mosaic(['issue', 'comment', 'edit', '--help']);
    const remove = await mosaic(['issue', 'comment', 'delete', '--help']);
    const list = await mosaic(['issue', 'comments', '--help']);

    // Assert
    expect([group, comment, edit, remove, list].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0]);
    expect(group.stdout).toContain('comment');
    expect(group.stdout).toContain('comments');
    expect(comment.stdout).toContain('--body-file <path>');
    expect(comment.stdout).toContain('--stdin');
    expect(comment.stdout).toContain('mosaic issue comment app#12 "I can take this."');
    expect(edit.stdout).toContain('mosaic issue comment edit 3f2a91c4 "I can take this tomorrow."');
    expect(remove.stdout).toContain('--yes');
    expect(remove.stdout).toContain('mosaic issue comment delete 3f2a91c4 --yes --json --no-input');
    expect(list.stdout).toContain('mosaic issue comments app#12 --json');
  });

  it('given an issue, when a comment is written, listed, edited and deleted, then each says what it did and exits 0 (UC-64)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
    await mosaic(['issue', 'create', 'app', '--title', 'Fix the login'], services);

    // Act
    const written = await mosaic(['issue', 'comment', 'app#1', 'I can take this.', '--json'], services);
    const id = (JSON.parse(written.stdout) as { comment: { id: string } }).comment.id;
    const second = await mosaic(['issue', 'comment', 'APP#1', 'Thanks.\n\n- one\n- two'], services);
    const listed = await mosaic(['issue', 'comments', 'app#1'], services);
    const edited = await mosaic(['issue', 'comment', 'edit', id.slice(0, 8), 'I can take this tomorrow.'], services);
    const same = await mosaic(['issue', 'comment', 'edit', id, 'I can take this tomorrow.', '--json'], services);
    const deleted = await mosaic(['issue', 'comment', 'delete', id.slice(0, 8), '--yes'], services);
    const after = await mosaic(['issue', 'comments', 'app#1', '--json'], services);

    // Assert
    expect([written, second, listed, edited, same, deleted, after].map((result) => result.exitCode)).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(JSON.parse(written.stdout)).toMatchObject({
      issue: { reference: 'app#1', title: 'Fix the login' },
      comment: { body: 'I can take this.', device: { current: true, agent: false }, editedAt: null, mayChange: true },
      synced: true,
    });
    expect(second.stdout).toMatch(/^Commented on issue app#1 \(comment [0-9a-f]{8}\), and uploaded it\.\n$/u);
    expect(listed.stdout).toContain('Issue app#1, Fix the login: 2 comments.\n');
    expect(listed.stdout).toContain(`\n${id.slice(0, 8)}  another device, `);
    expect(listed.stdout).toContain('\n    I can take this.\n');
    expect(listed.stdout).toContain('\n    Thanks.\n\n    - one\n    - two\n');
    expect(edited.stdout).toBe(`Edited comment ${id.slice(0, 8)}, and uploaded it.\n`);
    expect(JSON.parse(same.stdout)).toMatchObject({ changed: false, comment: { body: 'I can take this tomorrow.' } });
    expect(deleted.stdout).toBe(
      `Deleted comment ${id.slice(0, 8)}: its text stays in the issue’s history, and the deletion is uploaded.\n`,
    );
    expect(JSON.parse(after.stdout)).toMatchObject({ comments: [{ body: 'Thanks.\n\n- one\n- two' }] });
  });

  it.each<[string, string[], string]>([
    ['no text', ['issue', 'comment', 'app#1'], 'usage'],
    ['text two ways', ['issue', 'comment', 'app#1', 'Hello', '--stdin'], 'usage'],
    ['an empty comment', ['issue', 'comment', 'app#1', ' '], 'comment-body-required'],
    ['a comment over 65,536 characters', ['issue', 'comment', 'app#1', 'LONG'], 'comment-body-too-long'],
    ['a task given as an issue', ['issue', 'comment', 'TASK', 'Hello'], 'issue-not-found'],
    ['an id no comment has', ['issue', 'comment', 'edit', 'abcdef', 'Hello'], 'comment-not-found'],
    ['a deletion without --yes and no terminal', ['issue', 'comment', 'delete', 'COMMENT'], 'usage'],
    ['a list of an issue that is not there', ['issue', 'comments', 'app#9'], 'issue-not-found'],
  ])(
    'given %s, when a comment command runs with --json, then it fails as a usage error saying why (UC-64 AF-01)',
    async (_case, argv, code) => {
      // Arrange
      const { services } = await projectServices();
      await makeInbox(services, () => undefined);
      await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
      await mosaic(['issue', 'create', 'app', '--title', 'Fix the login'], services);
      const created = await mosaic(['task', 'create', 'Paint', '--json'], services);
      const task = (JSON.parse(created.stdout) as { task: TaskReport }).task.id;
      const written = await mosaic(['issue', 'comment', 'app#1', 'Kept', '--json'], services);
      const comment = (JSON.parse(written.stdout) as { comment: { id: string } }).comment.id;
      const given = (arg: string) =>
        arg === 'TASK' ? task : arg === 'COMMENT' ? comment : arg === 'LONG' ? 'x'.repeat(65_537) : arg;

      // Act
      const result = await mosaic([...argv.map(given), '--json'], services);

      // Assert
      expect(result.exitCode).toBe(EXIT_CODES.usage);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
      expect(JSON.parse((await mosaic(['issue', 'comments', 'app#1', '--json'], services)).stdout)).toMatchObject({
        comments: [{ body: 'Kept' }],
      });
    },
  );

  it('given history and its commands --help, when run, then they list their options and examples (UC-69)', async () => {
    // Act
    const commands = ['task', 'issue', 'milestone', 'project', 'view', 'device', 'undo'];
    const group = await mosaic(['history', '--help']);
    const helps = await Promise.all(commands.map((command) => mosaic(['history', command, '--help'])));

    // Assert
    expect([group, ...helps].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    for (const command of commands) {
      expect(group.stdout).toContain(command);
    }
    const [task, issue, , , view, device, undo] = helps.map((result) => result.stdout);
    expect(task).toContain('--limit <n>');
    expect(issue).toContain('each saying which comment');
    expect(view).toContain('mosaic history view app Board');
    expect(device).toContain('mosaic history device Laptop');
    expect(undo).toContain('--anyway');
    expect(undo).toContain('exit 8 (`history-changed-since`)');
    expect(undo).toContain('exit 8 (`agent-device-refused`)');
  });

  it('given a task, an issue project and its view, when their history is listed and a change undone, then each says what it did and exits 0 (UC-69)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
    await mosaic(['issue', 'create', 'app', '--title', 'Fix the login'], services);
    await mosaic(['issue', 'edit', 'app#1', '--title', 'Fix the login page'], services);
    const task = JSON.parse((await mosaic(['task', 'create', 'Paint', '--json'], services)).stdout) as {
      task: TaskReport;
    };

    // Act
    const issue = await mosaic(['history', 'issue', 'app#1', '--json'], services);
    const [edit] = (JSON.parse(issue.stdout) as { entries: { id: string }[] }).entries;
    const project = await mosaic(['history', 'project', 'app'], services);
    const view = await mosaic(['history', 'view', 'app', 'board', '--json'], services);
    const ofTask = await mosaic(['history', 'task', task.task.id.slice(0, 8)], services);
    const undone = await mosaic(['history', 'undo', edit?.id.slice(0, 8) ?? '', '--json'], services);
    const shown = await mosaic(['issue', 'show', 'app#1', '--json'], services);

    // Assert
    expect([issue, project, view, ofTask, undone, shown].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(project.stdout).toMatch(/^The history of project "Mosaic app", newest first:\n\n[0-9a-f]{8} {2}/u);
    expect(JSON.parse(view.stdout)).toMatchObject({ item: { kind: 'view', name: 'Board' } });
    expect(ofTask.stdout).toContain('    Title: none → Paint');
    expect(JSON.parse(undone.stdout)).toMatchObject({
      undone: { id: edit?.id, undoneBy: { device: { current: true } } },
      synced: true,
    });
    expect((JSON.parse(shown.stdout) as { issue: TaskReport }).issue.title).toBe('Fix the login');
  });

  it('given milestone and its commands --help, when run, then they list their options and examples (UC-65)', async () => {
    // Act
    const group = await mosaic(['milestone', '--help']);
    const helps = await Promise.all(
      ['list', 'create', 'edit', 'close', 'reopen', 'delete'].map((command) =>
        mosaic(['milestone', command, '--help']),
      ),
    );
    const issueCreate = await mosaic(['issue', 'create', '--help']);
    const issueEdit = await mosaic(['issue', 'edit', '--help']);

    // Assert
    expect([group, ...helps].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    for (const command of ['list', 'create', 'edit', 'close', 'reopen', 'delete']) {
      expect(group.stdout).toContain(command);
    }
    const [list, create, edit, close, reopen, remove] = helps.map((result) => result.stdout);
    expect(list).toContain('mosaic milestone list app --json');
    expect(create).toContain('--description-file <path>');
    expect(create).toContain('mosaic milestone create app --title "Beta" --due 2027-01-15');
    expect(edit).toContain('--no-due');
    expect(edit).toContain('mosaic milestone edit app beta --title "Beta 1"');
    expect(close).toContain('mosaic milestone close app Beta');
    expect(reopen).toContain('mosaic milestone reopen app Beta --json');
    expect(remove).toContain('device is refused, exit 8');
    expect(issueCreate.stdout).toContain('--milestone <milestone>');
    expect(issueEdit.stdout).toContain('--no-milestone');
    expect(issueEdit.stdout).not.toContain('comes with milestones');
  });

  it('given an issue project, when a milestone is created, listed, set on an issue, closed, reopened, edited and deleted, then each says what it did and exits 0 (UC-65)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);

    // Act
    const created = await mosaic(
      ['milestone', 'create', 'app', '--title', 'Beta', '--due', '2027-01-15', '--description', 'First cut'],
      services,
    );
    const issue = await mosaic(
      ['issue', 'create', 'app', '--title', 'Fix the login', '--milestone', 'beta', '--json'],
      services,
    );
    const shown = await mosaic(['issue', 'show', 'app#1'], services);
    await mosaic(['issue', 'close', 'app#1'], services);
    const listed = await mosaic(['milestone', 'list', 'app'], services);
    const closed = await mosaic(['milestone', 'close', 'app', 'Beta', '--json'], services);
    const again = await mosaic(['milestone', 'close', 'app', 'Beta'], services);
    const reopened = await mosaic(['milestone', 'reopen', 'app', 'BETA'], services);
    const edited = await mosaic(['milestone', 'edit', 'app', 'beta', '--title', 'Beta 1', '--no-due'], services);
    const cleared = await mosaic(['issue', 'edit', 'app#1', '--no-milestone', '--json'], services);
    const deleted = await mosaic(['milestone', 'delete', 'app', 'Beta 1'], services);
    const empty = await mosaic(['milestone', 'list', 'app', '--json'], services);

    // Assert
    expect(
      [created, issue, shown, listed, closed, again, reopened, edited, cleared, deleted, empty].map(
        (result) => result.exitCode,
      ),
    ).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(created.stdout).toBe('Created the milestone Beta in Mosaic app (key app), and uploaded it.\n');
    const made = (JSON.parse(issue.stdout) as { workItem: TaskReport }).workItem;
    expect(made.milestone).toMatchObject({ title: 'Beta', closed: false });
    expect(shown.stdout).toContain('\nMilestone Beta\n');
    expect(listed.stdout).toMatch(
      /^Milestones of Mosaic app \(key app\):\n {2}[0-9a-f]{8} {2}open {2}due 2027-01-15 {2}1 of 1 issue closed {2}Beta\n$/u,
    );
    expect(JSON.parse(closed.stdout)).toMatchObject({
      action: 'closed',
      changed: true,
      milestone: { title: 'Beta', closed: true, progress: { closed: 1, total: 1 } },
      synced: true,
    });
    expect(again.stdout).toBe('The milestone Beta is closed already.\n');
    expect(reopened.stdout).toBe('Reopened the milestone Beta, and uploaded it.\n');
    expect(edited.stdout).toBe('Changed the milestone Beta 1 in Mosaic app (key app), and uploaded it.\n');
    expect((JSON.parse(cleared.stdout) as { issue: TaskReport }).issue.milestone).toBeNull();
    expect(deleted.stdout).toBe('Moved the milestone Beta 1 to the Trash; uploaded the change.\n');
    expect(JSON.parse(empty.stdout)).toMatchObject({ project: { key: 'app' }, milestones: [] });
  });

  it.each<[string, string[], string]>([
    ['no title', ['milestone', 'create', 'app', '--title', ' '], 'milestone-title-required'],
    ['a title over 200 characters', ['milestone', 'create', 'app', '--title', 'LONG'], 'milestone-title-too-long'],
    ['a title taken, ignoring case', ['milestone', 'create', 'app', '--title', 'BETA'], 'milestone-title-taken'],
    [
      'a due date that is no date',
      ['milestone', 'create', 'app', '--title', 'Gamma', '--due', '2027-02-30'],
      'milestone-date-invalid',
    ],
    ['a normal project', ['milestone', 'list', 'inbox'], 'milestone-project-not-issue'],
    ['a milestone no title names', ['milestone', 'close', 'app', 'Gamma'], 'milestone-not-found'],
    ['nothing to change', ['milestone', 'edit', 'app', 'Beta'], 'usage'],
    [
      'an issue given a milestone it has not',
      ['issue', 'edit', 'app#1', '--milestone', 'Gamma'],
      'milestone-not-found',
    ],
    ['a task given a milestone', ['task', 'edit', 'TASK', '--milestone', 'Beta'], 'usage'],
  ])(
    'given %s, when a milestone command runs with --json, then it fails as a usage error saying why (UC-65 AF-01)',
    async (_case, argv, code) => {
      // Arrange
      const { services } = await projectServices();
      await makeInbox(services, () => undefined);
      await mosaic(['project', 'create', '--kind', 'issue', 'Mosaic app', '--key', 'app'], services);
      await mosaic(['milestone', 'create', 'app', '--title', 'Beta'], services);
      await mosaic(['issue', 'create', 'app', '--title', 'Fix the login'], services);
      const created = await mosaic(['task', 'create', 'Paint', '--json'], services);
      const task = (JSON.parse(created.stdout) as { task: TaskReport }).task.id;
      const given = (arg: string) => (arg === 'TASK' ? task : arg === 'LONG' ? 'x'.repeat(201) : arg);

      // Act
      const result = await mosaic([...argv.map(given), '--json'], services);

      // Assert
      expect(result.exitCode).toBe(EXIT_CODES.usage);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
    },
  );

  it('given view and its commands --help, when run, then they list their options, the filter syntax and examples (UC-66)', async () => {
    // Act
    const commands = ['list', 'add', 'rename', 'type', 'edit', 'show', 'delete'];
    const group = await mosaic(['view', '--help']);
    const helps = await Promise.all(commands.map((command) => mosaic(['view', command, '--help'])));

    // Assert
    expect([group, ...helps].map((result) => result.exitCode)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    for (const command of commands) {
      expect(group.stdout).toContain(command);
    }
    const [list, add, rename, type, edit, show, remove] = helps.map((result) => result.stdout);
    expect(list).toContain('mosaic view list home');
    expect(add).toContain('mosaic view add home --name "Due soon" --type list');
    expect(rename).toContain('mosaic view rename home "Due soon" "This week"');
    expect(type).toContain('mosaic view type home "Due soon" table');
    expect(edit).toContain('--no-filter');
    expect(edit).toContain('start:FROM..TO');
    expect(edit).toContain('milestone:<m>,...|none');
    expect(edit).toContain('mosaic view edit home "Due soon" --filter "state:open due:..2026-12-31" --sort due');
    expect(show).toContain('mosaic view show app Sheet --json');
    expect(remove).toContain('device is refused, exit 8');
  });

  it('given a project, when a view is added, edited, shown, renamed, retyped and deleted, then each says what it did and exits 0 (UC-66)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'normal', 'Home', '--key', 'home'], services);
    await mosaic(['task', 'create', 'Paint', '--project', 'home', '--due', '2026-12-20', '--tag', 'home'], services);
    await mosaic(['task', 'create', 'Shop', '--project', 'home'], services);

    // Act
    const added = await mosaic(['view', 'add', 'home', '--name', 'Due soon', '--type', 'list'], services);
    const edited = await mosaic(
      ['view', 'edit', 'home', 'due soon', '--filter', 'tag:home due:..2026-12-31', '--sort', 'due:desc', '--json'],
      services,
    );
    const shown = await mosaic(['view', 'show', 'home', 'Due soon', '--json'], services);
    const renamed = await mosaic(['view', 'rename', 'home', 'Due soon', 'This week'], services);
    const retyped = await mosaic(['view', 'type', 'home', 'this week', 'table'], services);
    const table = await mosaic(['view', 'show', 'home'], services);
    const listed = await mosaic(['view', 'list', 'home'], services);
    const deleted = await mosaic(['view', 'delete', 'home', 'This week'], services);
    const left = await mosaic(['view', 'list', 'home', '--json'], services);

    // Assert
    expect(
      [added, edited, shown, renamed, retyped, table, listed, deleted, left].map((result) => result.exitCode),
    ).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(added.stdout).toBe('Added the list view Due soon to Home (key home), and uploaded it.\n');
    expect(JSON.parse(edited.stdout)).toMatchObject({
      action: 'edited',
      changed: true,
      view: { filter: 'tag:home due:..2026-12-31', sorting: { field: 'due', direction: 'desc' } },
    });
    expect(JSON.parse(shown.stdout)).toMatchObject({
      view: { name: 'Due soon', type: 'List' },
      groups: [{ name: null, workItems: [{ title: 'Paint', dueDate: '2026-12-20' }] }],
      undated: null,
      fields: null,
      count: 1,
    });
    expect(renamed.stdout).toBe('Renamed the view Due soon of Home (key home) to This week, and uploaded it.\n');
    expect(retyped.stdout).toContain('is a table now, its filters, sorting and grouping kept');
    expect(table.stdout).toContain('This week, a table of Home (key home): 1 work item');
    expect(table.stdout).toContain(
      '  Title  State  Column  Start  Due         Tags\n  Paint  open   To do   -      2026-12-20  home',
    );
    expect(listed.stdout).toMatch(
      /This week \(filter tag:home due:\.\.2026-12-31; sorted by due desc\) {2}\(opens here\)\n$/u,
    );
    expect(deleted.stdout).toBe('Deleted the view This week of Home (key home), and uploaded it.\n');
    expect(JSON.parse(left.stdout)).toMatchObject({ views: [{ name: 'Board', type: 'Board' }] });
  });

  it.each<[string, string[], string]>([
    ['a name taken, ignoring case', ['view', 'add', 'home', '--name', 'BOARD', '--type', 'list'], 'view-name-taken'],
    ['a type there is not', ['view', 'add', 'home', '--name', 'Kanban', '--type', 'kanban'], 'view-type-invalid'],
    ['the last view deleted', ['view', 'delete', 'home', 'Board'], 'view-minimum-reached'],
    ['a view no name names', ['view', 'show', 'home', 'Nope'], 'view-not-found'],
    ['a filter key there is not', ['view', 'edit', 'home', 'Board', '--filter', 'colour:red'], 'usage'],
    ['nothing to change', ['view', 'edit', 'home', 'Board'], 'usage'],
  ])(
    'given %s, when a view command runs with --json, then it fails as a usage error saying why (UC-66 AF-01 to AF-03)',
    async (_case, argv, code) => {
      // Arrange
      const { services } = await projectServices();
      await makeInbox(services, () => undefined);
      await mosaic(['project', 'create', '--kind', 'normal', 'Home', '--key', 'home'], services);

      // Act
      const result = await mosaic([...argv, '--json'], services);

      // Assert
      expect(result.exitCode).toBe(EXIT_CODES.usage);
      expect(JSON.parse(result.stderr)).toMatchObject({ error: { code } });
    },
  );

  it('given task move, done and reopen --help, when run, then they list their options and examples (UC-34)', async () => {
    // Act
    const group = await mosaic(['task', '--help']);
    const move = await mosaic(['task', 'move', '--help']);
    const done = await mosaic(['task', 'done', '--help']);
    const reopen = await mosaic(['task', 'reopen', '--help']);

    // Assert
    expect([group, move, done, reopen].map((result) => result.exitCode)).toEqual([0, 0, 0, 0]);
    for (const command of ['move', 'done', 'reopen']) {
      expect(group.stdout).toContain(command);
    }
    expect(move.stdout).toContain('--column <name>');
    expect(move.stdout).toContain('--to <position>');
    expect(move.stdout).toContain('mosaic task move 3f2a91c4 --column Doing --to 1');
    expect(done.stdout).toContain('mosaic task done 3f2a91c4');
    expect(reopen.stdout).toContain('mosaic task reopen 3f2a91c4 --json');
  });

  it('given a task, when moved, done and reopened, then each says what it did and exits 0 (UC-34)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);
    const created = await mosaic(['task', 'create', 'Paint', '--project', 'home', '--json'], services);
    const short = (JSON.parse(created.stdout) as { task: TaskReport }).task.id.slice(0, 8);

    // Act
    const moved = await mosaic(['task', 'move', short, '--column', 'doing'], services);
    const done = await mosaic(['task', 'done', short, '--json'], services);
    const reopened = await mosaic(['task', 'reopen', short], services);
    const nothing = await mosaic(['task', 'move', short, '--json'], services);

    // Assert
    expect([moved, done, reopened].map((result) => result.exitCode)).toEqual([0, 0, 0]);
    expect(moved.stdout).toBe('Moved the task to Doing, place 1 of 1, and uploaded it.\n');
    expect(JSON.parse(done.stdout)).toMatchObject({
      action: 'done',
      changed: true,
      task: { column: { name: 'Done' }, done: true },
      from: { column: { name: 'Doing' }, place: 1, done: false },
      place: 1,
      of: 1,
      synced: true,
    });
    expect(reopened.stdout).toBe('Reopened the task, in To do, and uploaded it.\n');
    expect(nothing.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(nothing.stderr)).toMatchObject({ error: { code: 'usage' } });
  });

  it('given task repeat --help, when run, then it lists its options and examples (UC-35)', async () => {
    // Act
    const group = await mosaic(['task', '--help']);
    const repeat = await mosaic(['task', 'repeat', '--help']);

    // Assert
    expect([group, repeat].map((result) => result.exitCode)).toEqual([0, 0]);
    expect(group.stdout).toContain('repeat');
    for (const option of [
      '--weekdays <days>',
      '--day-of-month <day>',
      '--every <n>',
      '--unit <unit>',
      '--after-completion <days>',
      '--stop',
    ]) {
      expect(repeat.stdout).toContain(option);
    }
    expect(repeat.stdout).toContain('mosaic task repeat 3f2a91c4 --weekdays mon,wed');
    expect(repeat.stdout).toContain('mosaic task repeat 3f2a91c4 --stop');
  });

  it('given a task, when made to repeat, shown and stopped, then each says what it did and exits 0 (UC-35)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);
    const created = await mosaic(
      ['task', 'create', 'Water the plants', '--project', 'home', '--due', '2026-12-18', '--json'],
      services,
    );
    const short = (JSON.parse(created.stdout) as { task: TaskReport }).task.id.slice(0, 8);

    // Act
    const repeated = await mosaic(['task', 'repeat', short, '--every', '2', '--unit', 'weeks'], services);
    const shown = await mosaic(['task', 'show', short], services);
    const stopped = await mosaic(['task', 'repeat', short, '--stop', '--json'], services);
    const nothing = await mosaic(['task', 'repeat', short, '--json'], services);
    const both = await mosaic(['task', 'repeat', short, '--stop', '--day-of-month', '3', '--json'], services);
    const zero = await mosaic(['task', 'repeat', short, '--after-completion', '0', '--json'], services);

    // Assert
    expect([repeated, shown, stopped].map((result) => result.exitCode)).toEqual([0, 0, 0]);
    expect(repeated.stdout).toBe('Made the task repeat every 2 weeks, and uploaded it.\n');
    expect(shown.stdout).toContain('Repeats every 2 weeks');
    expect(JSON.parse(stopped.stdout)).toMatchObject({
      action: 'stopped',
      changed: true,
      dueDateSet: null,
      task: { dueDate: '2026-12-18', recurrence: null },
      synced: true,
    });
    expect([nothing, both, zero].map((result) => result.exitCode)).toEqual([
      EXIT_CODES.usage,
      EXIT_CODES.usage,
      EXIT_CODES.usage,
    ]);
    expect(JSON.parse(nothing.stderr)).toMatchObject({ error: { code: 'usage' } });
    expect(JSON.parse(both.stderr)).toMatchObject({ error: { code: 'usage' } });
    expect(JSON.parse(zero.stderr)).toMatchObject({ error: { code: 'recurrence-days-invalid' } });
  });

  it('given task reschedule --help, when run, then it says what it does and gives examples (UC-42)', async () => {
    // Act
    const group = await mosaic(['task', '--help']);
    const help = await mosaic(['task', 'reschedule', '--help']);

    // Assert
    expect([group, help].map((result) => result.exitCode)).toEqual([0, 0]);
    expect(group.stdout).toContain('reschedule');
    expect(help.stdout).toContain('<date>');
    expect(help.stdout).toContain('mosaic task reschedule 3f2a91c4 2026-12-10');
    expect(help.stdout).toContain('mosaic task edit --due');
  });

  it('given a task due at a time, when rescheduled, then it says where it went, keeps its time and exits 0; a task without a due date is a usage error (UC-42)', async () => {
    // Arrange
    const { services } = await projectServices();
    await makeInbox(services, () => undefined);
    await mosaic(['project', 'create', '--kind', 'normal', 'Home'], services);
    const created = await mosaic(
      ['task', 'create', 'Pay rent', '--project', 'home', '--due', '2026-12-09', '--due-time', '18:30', '--json'],
      services,
    );
    const undated = await mosaic(['task', 'create', 'Someday', '--project', 'home', '--json'], services);
    const short = (JSON.parse(created.stdout) as { task: TaskReport }).task.id.slice(0, 8);
    const none = (JSON.parse(undated.stdout) as { task: TaskReport }).task.id.slice(0, 8);

    // Act
    const moved = await mosaic(['task', 'reschedule', short, '2026-12-10'], services);
    const again = await mosaic(['task', 'reschedule', short, '2026-12-11', '--json'], services);
    const refused = await mosaic(['task', 'reschedule', none, '2026-12-11', '--json'], services);

    // Assert
    expect([moved.exitCode, again.exitCode]).toEqual([0, 0]);
    expect(moved.stdout).toBe('Moved the task to 2026-12-10 at 18:30, and uploaded it.\n');
    expect(JSON.parse(again.stdout)).toMatchObject({
      task: { dueDate: '2026-12-11', dueTime: '18:30' },
      from: '2026-12-10',
      changed: true,
      synced: true,
    });
    expect(refused.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(refused.stderr)).toMatchObject({ error: { code: 'task-not-due' } });
  });

  it('given an estimate of 0, when created with --json, then it fails as a usage error saying why (AF-03)', async () => {
    // Arrange
    const { services } = await projectServices();

    // Act
    const result = await mosaic(['task', 'create', 'Call', '--estimate', '0', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.usage);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'task-estimate-invalid' } });
  });
});

/** A server's services, as a command that needs the vault or the account reaches them, never answering. */
const SERVER_REACHED: Partial<Services> = {
  sessions: () => ({ renewSession: () => Promise.reject(new Error('renewed')) }),
  vaultRemote: () => new MemoryRemote(),
  signedIn: () => ({
    signOut: () => Promise.reject(new Error('signed out')),
    account: () => Promise.reject(new Error('account')),
    closeAccount: () => Promise.reject(new Error('closed')),
  }),
};

describe('mosaic dropbox (UC-57)', () => {
  it('given dropbox --help, when run, then lists connect and disconnect', async () => {
    // Act
    const result = await mosaic(['dropbox', '--help']);
    const connect = await mosaic(['dropbox', 'connect', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('connect');
    expect(result.stdout).toContain('disconnect');
    expect(connect.stdout).toContain('--code <code>');
  });

  it('given a build without the Dropbox app key, when dropbox connect runs, then it exits 3 naming the build', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const services = createFakeServices({
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    });

    // Act
    const result = await mosaic(['dropbox', 'connect', '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain('dropbox-not-configured');
  });

  it('given --json and no terminal, when dropbox connect runs, then it prints the address and how to finish', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const fake = new FakeDropbox();
    const services = createFakeServices({
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
      dropbox: { appKey: fake.appKey, fetch: fake.fetch },
    });

    // Act
    const result = await mosaic(['dropbox', 'connect', '--json', '--no-input'], services);
    const report = JSON.parse(result.stdout) as { connected: boolean; url: string; next: string[] };
    const code = fake.authorizeUrl(report.url).code;
    const finished = await mosaic(['dropbox', 'connect', '--code', code], services);
    const disconnected = await mosaic(['dropbox', 'disconnect'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(report).toMatchObject({ connected: false, next: ['mosaic dropbox connect --code <code>'] });
    expect(result.stderr).toContain('dropbox-connect');
    expect(finished).toMatchObject({
      exitCode: 0,
      stdout: 'Dropbox is connected: the next command syncs through it.\n',
    });
    expect(disconnected.exitCode).toBe(0);
    expect(disconnected.stdout).toContain('Dropbox is disconnected');
  });
});

describe('mosaic init and a CLI with no vault (UC-54)', () => {
  it('given init --help, when run, then lists --keep, --server and the exit codes', async () => {
    // Act
    const result = await mosaic(['init', '--help']);

    // Assert
    expect(result.exitCode).toBe(0);
    for (const text of ['--keep <where>', '--server <url>', '--no-input', 'exits 9']) {
      expect(result.stdout).toContain(text);
    }
  });

  it('given init --keep device --json, when run, then prints where the data is kept and exits 0', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const { store, close } = await createMemoryRecordStore();
    const services = createFakeServices({
      keeping: null,
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
      openDataFolder: () =>
        Promise.resolve({
          dataDir: '/home/user/.local/share/mosaic-cli',
          store,
          vault: new MemoryVaultStore(),
          trash: new MemoryVaultStore(),
          migration: { applied: 0, schemaVersion: 1 },
          close: () => undefined,
        }),
    });

    // Act
    const result = await mosaic(['init', '--keep', 'device', '--json', '--no-input'], services);
    close();

    // Assert
    expect(result).toEqual({
      exitCode: 0,
      stdout: `${JSON.stringify({ keeping: { kind: 'device' }, joined: true, next: [] })}\n`,
      stderr: '',
    });
  });

  it('given nothing answered and no session, when a command needs the vault, then it says to run mosaic init and exits 9', async () => {
    // Arrange
    const services = createFakeServices({
      ...SERVER_REACHED,
      keeping: null,
      chooseSecureStorage: () =>
        Promise.resolve({ keychain: 'available', backend: 'keychain', storage: new MemorySecureStorage() }),
    });

    // Act
    const result = await mosaic(['sync', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(EXIT_CODES.noVault);
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'no-vault',
        message: 'There is no vault on this computer yet: run `mosaic init` to choose where to keep the data.',
      },
    });
  });

  it('given a server kept and no session, when a command needs the vault, then it says to sign in and exits 7', async () => {
    // Arrange
    const services = createFakeServices({
      ...SERVER_REACHED,
      chooseSecureStorage: () =>
        Promise.resolve({ keychain: 'available', backend: 'keychain', storage: new MemorySecureStorage() }),
    });

    // Act
    const result = await mosaic(['sync', '--json'], services);

    // Assert
    expect(result.exitCode).toBe(7);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'not-signed-in' } });
  });

  it.each([
    [
      ['sync'],
      'This CLI keeps its vault on this computer only: it does not sync. Move it to a server with `mosaic move --keep server`.',
    ],
    [
      ['sign-in', '--email', 'ada@example.com', '--password-stdin'],
      'This CLI keeps its vault on this computer only: there is no account to sign in to. Move it to a server with `mosaic move --keep server`.',
    ],
    [
      ['pair', '--code', '7KQM-4WXD'],
      'This CLI keeps its vault on this computer only: it joins no other vault. Move it to a server with `mosaic move --keep server`.',
    ],
    [
      ['account'],
      'This CLI keeps its vault on this computer only: there is no account. Move it to a server with `mosaic move --keep server`.',
    ],
  ])('given the vault kept on this computer, when %o runs, then it says so and exits 3', async (argv, message) => {
    // Arrange
    const services = createFakeServices({
      ...signInServices(),
      ...SERVER_REACHED,
      keeping: { kind: 'device' },
    });

    // Act
    const result = await mosaic([...argv, '--json', '--no-input'], services);

    // Assert
    expect(result.exitCode).toBe(3);
    expect(JSON.parse(result.stderr)).toEqual({ error: { code: 'kept-on-device', message } });
  });

  it('given nothing answered, when the CLI signs in, then the server it signed in to is kept as the answer', async () => {
    // Arrange
    const kept: unknown[] = [];
    const services = createFakeServices({
      ...signInServices(),
      keeping: null,
      keepKeeping: (keeping) => {
        kept.push(keeping);
        return Promise.resolve();
      },
    });

    // Act
    const result = await mosaic(['sign-in', '--json', '--email', 'ada@example.com', '--password-stdin'], services);

    // Assert
    expect(result.exitCode).toBe(0);
    expect(kept).toEqual([{ kind: 'server', url: 'https://mosaic-api.example.net' }]);
  });
});

describe('mosaic move (UC-55)', () => {
  /** A CLI whose vault the sync found moved to `address`, whose new server is reached with `serverAt`. */
  async function movedCli(serverAt: Services['serverAt']) {
    const { store } = await createMemoryRecordStore();
    await new MovedVaultRecord(store).save({
      kind: 'Server',
      address: 'https://mosaic.example.org',
      movedAt: new Date('2026-12-13T10:00:00Z'),
      deviceId: 'laptop',
      deviceName: 'Laptop',
    });
    const storage = new MemorySecureStorage();
    return createFakeServices({
      chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
      openDataFolder: () =>
        Promise.resolve({
          dataDir: '/home/user/.local/share/mosaic-cli',
          store,
          vault: new MemoryVaultStore(),
          trash: new MemoryVaultStore(),
          migration: { applied: 0, schemaVersion: 14 },
          close: () => undefined,
        }),
      serverAt,
      terminal: {
        interactive: false,
        ask: () => Promise.reject(new Error('Asked.')),
        readStdin: () => Promise.resolve('pw\n'),
      },
    });
  }

  it('given move follow with its email and password, when run, then they reach the follow, not the move', async () => {
    // Arrange
    const emails: string[] = [];
    const services = await movedCli(() => ({
      accounts: () =>
        ({
          signIn: (request: { email: string }) => {
            emails.push(request.email);
            return Promise.reject(new Error('Stopped here.'));
          },
        }) as unknown as ReturnType<ReturnType<Services['serverAt']>['accounts']>,
      signedIn: () => {
        throw new Error('Not expected.');
      },
      vaultRemote: () => {
        throw new Error('Not expected.');
      },
    }));

    // Act
    await mosaic(
      ['move', 'follow', '--email', 'ada@example.org', '--password-stdin', '--json', '--no-input'],
      services,
    );

    // Assert
    expect(emails).toEqual(['ada@example.org']);
  });

  it('given a move under way and move cancel --yes with no terminal, when run, then --yes reaches the cancel', async () => {
    // Arrange
    const services = await movedCli(() => {
      throw new Error('Not expected.');
    });
    const folder = await services.openDataFolder();
    await new MoveRecords(folder.store).save({
      destination: { kind: 'server', address: 'https://mosaic.example.org' },
      source: { kind: 'server', address: 'https://mosaic-api.example.net' },
      startedAt: 0,
    });

    // Act
    const result = await mosaic(['move', 'cancel', '--yes', '--json', '--no-input'], services);

    // Assert: past the confirmation, on to the server this fake has none of.
    expect(result.stderr).not.toContain('"code":"usage"');
    expect(result.stderr).toContain('"code":"no-server"');
  });
});

/** Every command's path, as `mosaic <path>` runs it, and whether it runs anything itself or only holds others. */
function commandPaths(): { path: string[]; runs: boolean }[] {
  const streams = { stdout: () => undefined, stderr: () => undefined };
  const program = createProgram(createFakeServices(), new Output(streams, false), streams);
  const found: { path: string[]; runs: boolean }[] = [];
  const walk = (command: (typeof program.commands)[number], path: string[]) => {
    found.push({ path, runs: command.commands.length === 0 || runsItself(command) });
    for (const sub of command.commands) {
      walk(sub, [...path, sub.name()]);
    }
  };
  walk(program, []);
  return found;
}

function runsItself(command: object): boolean {
  return (command as { _actionHandler: unknown })._actionHandler !== null;
}

describe('mosaic help on every command (FR-CL-03, NFR-24, UC-70)', () => {
  const paths = commandPaths();

  it('given the command tree, when walked, then every command that runs something documents its JSON shape, and no shape names a command that is not there', () => {
    // Arrange
    const running = paths.filter((each) => each.runs && each.path.length > 0).map((each) => each.path.join(' '));

    // Act
    const undocumented = running.filter((path) => COMMAND_DOCS[path] === undefined);
    const stray = Object.keys(COMMAND_DOCS).filter((path) => !running.includes(path));

    // Assert
    expect(undocumented).toEqual([]);
    expect(stray).toEqual([]);
  });

  it.each(paths.map((each) => [each.path.join(' ') || '(mosaic)', each] as const))(
    'given %s --help, when run, then prints its examples, and for a command that runs something its JSON shape and the error shape',
    async (_name, { path, runs }) => {
      // Act
      const result = await mosaic([...path, '--help']);

      // Assert
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('Examples:');
      if (runs && path.length > 0) {
        const doc = COMMAND_DOCS[path.join(' ')];
        expect(result.stdout).toContain('JSON (--json):');
        expect(result.stdout.replace(/\n {4}/gu, '')).toContain(doc?.json);
        expect(result.stdout).toContain('{"error":{"code","message"}}');
      }
    },
  );

  it.each(paths.filter((each) => each.path.length > 0).map((each) => [each.path.join(' '), each.path] as const))(
    'given mosaic help %s, when run, then prints the same help as its --help',
    async (_name, path) => {
      // Act
      const help = await mosaic(['help', ...path]);
      const option = await mosaic([...path, '--help']);

      // Assert
      expect(help).toEqual(option);
    },
  );

  it('given a read in JSON mode, when its help is printed, then it says the result carries outOfDate', async () => {
    // Act
    const result = await mosaic(['task', 'list', '--help']);

    // Assert
    expect(result.stdout).toContain('"outOfDate"');
  });
});
