import {
  AgentDeviceRefusedError,
  DEVICE_KEYS_SECRET,
  DEVICE_SESSION_SECRET,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  ReauthenticationFailedError,
  RecordStoreAccountCache,
  RemoteUnavailableError,
  SERVER_MESSAGES,
  SessionEndedError,
  type CloseAccountResult,
  type CloseReauthentication,
  type DeviceSession,
} from '@mosaic/core';
import { createMemoryRecordStore, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import type { GoogleSignInSource, SessionTokens, SignedInAccounts } from '../services';
import { createFakeServices } from '../testing';
import {
  CLOSE_EXPLANATION,
  closeAccount,
  CloseAccountCancelledError,
  formatCloseAccount,
  type CloseAccountOptions,
} from './close-account';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

const CHALLENGE: CloseAccountResult = { kind: 'challenge', challengeToken: 'challenge', methods: ['App', 'Email'] };

const DETAILS = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  createdAt: '2026-12-01T09:30:00+00:00',
  plan: null,
  storage: { storedBytes: 0, quotaBytes: null, itemBytes: null },
};

function fakeTerminal(interactive: boolean, answers: string[] = [], stdin = '') {
  const asked: { question: string; hidden: boolean }[] = [];
  const terminal: Terminal = {
    interactive,
    ask: (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(answers.shift() ?? '');
    },
    readStdin: vi.fn(() => Promise.resolve(stdin)),
  };
  return { terminal, asked };
}

interface Setup {
  stored?: DeviceSession | null;
  answers?: (() => Promise<CloseAccountResult>)[];
  interactive?: boolean;
  typed?: string[];
  stdin?: string;
  server?: boolean;
  google?: GoogleSignInSource | null;
}

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function setup({
  stored = STORED,
  answers = [],
  interactive = false,
  typed = [],
  stdin = 'correct horse battery\n',
  server = true,
  google = (_nonce, show) => {
    show('https://accounts.google.com/o/oauth2/v2/auth?client_id=c');
    return Promise.resolve('google.id.token');
  },
}: Setup = {}) {
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  await loadOrCreateDeviceKeys(storage);
  const records = await createMemoryRecordStore();
  closers.push(records.close);
  await new RecordStoreAccountCache(records.store).save({
    accountId: 'account',
    details: DETAILS,
    fetchedAt: '2026-12-03T08:00:00.000Z',
  });
  const tokens: (string | null)[] = [];
  const close = vi.fn<(reauth: CloseReauthentication, session: SessionTokens) => Promise<CloseAccountResult>>(
    async (_reauth, session) => {
      tokens.push(await session.accessToken());
      const next = answers.shift();
      return next === undefined ? { kind: 'closed' } : next();
    },
  );
  const signedIn = (session: SessionTokens): SignedInAccounts => ({
    signOut: () => Promise.reject(new Error('Not expected.')),
    account: () => Promise.reject(new Error('Not expected.')),
    closeAccount: (reauth) => close(reauth, session),
  });
  const { terminal, asked } = fakeTerminal(interactive, typed, stdin);
  const services = createFakeServices({
    signedIn: server ? signedIn : null,
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    terminal,
    google,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store: records.store,
        vault: new MemoryVaultStore(),
        trash: new MemoryVaultStore(),
        migration: { applied: 0, schemaVersion: 1 },
        close: () => undefined,
      }),
  });
  return { services, storage, close, tokens, asked, terminal, records: records.store };
}

function options(changes: Partial<CloseAccountOptions> = {}): CloseAccountOptions {
  return { input: false, yes: true, passwordStdin: true, ...changes };
}

const warn = () => undefined;

async function holdsTheAccount(
  storage: MemorySecureStorage,
  records: Awaited<ReturnType<typeof setup>>['records'],
  held: boolean,
) {
  expect((await storage.get(DEVICE_SESSION_SECRET)) !== null).toBe(held);
  expect((await storage.get(DEVICE_KEYS_SECRET)) !== null).toBe(held);
  expect((await new RecordStoreAccountCache(records).load()) !== null).toBe(held);
}

describe('closeAccount', () => {
  it('given --yes and the password on standard input, when run, then closes the account with the access token and removes the session, keys and kept details (main flow)', async () => {
    // Arrange
    const { services, storage, close, tokens, records } = await setup();

    // Act
    const report = await closeAccount(services, options(), warn);

    // Assert
    expect(report).toEqual({ closed: true });
    expect(close).toHaveBeenCalledExactlyOnceWith({ password: 'correct horse battery' }, expect.anything());
    expect(tokens).toEqual(['access-1']);
    await holdsTheAccount(storage, records, false);
  });

  it('given a terminal, when run without --yes, then explains, asks to confirm and then the password without echo', async () => {
    // Arrange
    const { services, close, asked } = await setup({ interactive: true, typed: ['y', 'correct horse battery'] });

    // Act
    await closeAccount(services, { input: true }, warn);

    // Assert
    expect(asked).toEqual([
      { question: `${CLOSE_EXPLANATION}\nClose the account? [y/N] `, hidden: false },
      { question: 'Password: ', hidden: true },
    ]);
    expect(close).toHaveBeenCalledExactlyOnceWith({ password: 'correct horse battery' }, expect.anything());
  });

  it.each(['', 'n', 'no', 'whatever'])(
    'given the person answers %j, when asked to confirm, then nothing is sent or removed (AF-02)',
    async (answer) => {
      // Arrange
      const { services, storage, close, records } = await setup({ interactive: true, typed: [answer] });

      // Act
      const act = closeAccount(services, { input: true }, warn);

      // Assert
      await expect(act).rejects.toBeInstanceOf(CloseAccountCancelledError);
      expect(close).not.toHaveBeenCalled();
      await holdsTheAccount(storage, records, true);
    },
  );

  it.each([
    ['--no-input', { input: false }, true],
    ['no terminal', { input: true }, false],
  ])(
    'given %s and no --yes, when run, then fails naming --yes and sends nothing (FR-CL-10)',
    async (_, given, interactive) => {
      // Arrange
      const { services, close } = await setup({ interactive });

      // Act
      const act = closeAccount(services, { ...given, passwordStdin: true }, warn);

      // Assert
      await expect(act).rejects.toEqual(new UsageError(`${CLOSE_EXPLANATION} Pass --yes to close the account.`));
      expect(close).not.toHaveBeenCalled();
    },
  );

  it('given no terminal and no password, when run, then fails naming --password-stdin', async () => {
    // Arrange
    const { services, close } = await setup();

    // Act
    const act = closeAccount(services, options({ passwordStdin: false }), warn);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringMatching(/--password-stdin/u) as string,
    });
    expect(close).not.toHaveBeenCalled();
  });

  it('given --code, when the password is challenged, then answers with it on the same command', async () => {
    // Arrange
    const { services, close } = await setup({ answers: [() => Promise.resolve(CHALLENGE)] });

    // Act
    await closeAccount(services, options({ code: '246 810' }), warn);

    // Assert
    expect(close).toHaveBeenLastCalledWith({ challengeToken: 'challenge', code: '246810' }, expect.anything());
  });

  it('given --recovery-code, when the password is challenged, then answers with it as a recovery code', async () => {
    // Arrange
    const { services, close } = await setup({ answers: [() => Promise.resolve(CHALLENGE)] });

    // Act
    await closeAccount(services, options({ recoveryCode: ' ABCD-1234 ' }), warn);

    // Assert
    expect(close).toHaveBeenLastCalledWith(
      { challengeToken: 'challenge', recoveryCode: 'ABCD-1234' },
      expect.anything(),
    );
  });

  it('given the password on standard input, when challenged without a code, then fails naming --code and keeps everything', async () => {
    // Arrange
    const { services, storage, records } = await setup({
      interactive: true,
      answers: [() => Promise.resolve(CHALLENGE)],
    });

    // Act
    const act = closeAccount(services, options({ input: true }), warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage', message: expect.stringMatching(/--code/u) as string });
    await holdsTheAccount(storage, records, true);
  });

  it('given a terminal, when a wrong code is typed, then says so and asks again', async () => {
    // Arrange
    const wrong = new ReauthenticationFailedError('code-wrong', SERVER_MESSAGES.closeCodeWrong);
    const { services, close, asked } = await setup({
      interactive: true,
      typed: ['correct horse battery', '000000', '246810'],
      answers: [() => Promise.resolve(CHALLENGE), () => Promise.reject(wrong)],
    });
    const warnings: string[] = [];

    // Act
    await closeAccount(services, { input: true, yes: true }, (code, message) => warnings.push(`${code}: ${message}`));

    // Assert
    expect(asked.map((question) => question.question)).toEqual([
      'Password: ',
      'Code from your authenticator app or email, or a recovery code: ',
      'Code from your authenticator app or email, or a recovery code: ',
    ]);
    expect(warnings).toEqual([`reauthentication-failed: ${SERVER_MESSAGES.closeCodeWrong} Try again.`]);
    expect(close).toHaveBeenLastCalledWith({ challengeToken: 'challenge', code: '246810' }, expect.anything());
  });

  it.each<[string, Error]>([
    ['a wrong password (AF-01)', new ReauthenticationFailedError('password-wrong', SERVER_MESSAGES.closePasswordWrong)],
    ['an agent device', new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotClose)],
    ['Heimdall unavailable or the server unreachable (AF-03, AF-04)', new RemoteUnavailableError()],
  ])('given %s, when run, then fails as such and keeps everything', async (_, error) => {
    // Arrange
    const { services, storage, records } = await setup({ answers: [() => Promise.reject(error)] });

    // Act
    const act = closeAccount(services, options(), warn);

    // Assert
    await expect(act).rejects.toBe(error);
    await holdsTheAccount(storage, records, true);
  });

  it('given --google at a terminal, when run, then shows the address to open and closes with a new token and its nonce', async () => {
    // Arrange
    const nonces: string[] = [];
    const { services, close } = await setup({
      interactive: true,
      google: (nonce, show) => {
        nonces.push(nonce);
        show('https://accounts.google.com/o/oauth2/v2/auth?client_id=c');
        return Promise.resolve('google.id.token');
      },
    });
    const warnings: string[] = [];

    // Act
    await closeAccount(services, { input: true, yes: true, google: true }, (code) => warnings.push(code));

    // Assert
    expect(warnings).toEqual(['open-in-browser']);
    expect(close).toHaveBeenCalledExactlyOnceWith({ idToken: 'google.id.token', nonce: nonces[0] }, expect.anything());
  });

  it('given --google with --no-input, when run, then fails naming the password instead (FR-CL-10)', async () => {
    // Arrange
    const { services, close } = await setup({ interactive: true });

    // Act
    const act = closeAccount(services, { input: false, yes: true, google: true }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringMatching(/--password-stdin/u) as string,
    });
    expect(close).not.toHaveBeenCalled();
  });

  it('given a build without a Google client, when --google is run, then fails saying to use the password', async () => {
    // Arrange
    const { services } = await setup({ interactive: true, google: null });

    // Act
    const act = closeAccount(services, { input: true, yes: true, google: true }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'google-not-configured' });
  });

  it.each([
    [{ code: '1', recoveryCode: 'r' }, 'Pass --code or --recovery-code, not both.'],
    [{ google: true, passwordStdin: true }, 'Pass --google without --password-stdin, --code or --recovery-code.'],
    [
      { google: true, code: '1', passwordStdin: false },
      'Pass --google without --password-stdin, --code or --recovery-code.',
    ],
  ])('given %j, when run, then fails as a usage error', async (given, message) => {
    // Arrange
    const { services, close } = await setup();

    // Act
    const act = closeAccount(services, options(given), warn);

    // Assert
    await expect(act).rejects.toEqual(new UsageError(message));
    expect(close).not.toHaveBeenCalled();
  });

  it('given a CLI that is not signed in, when run, then fails asking to sign in without asking anything', async () => {
    // Arrange
    const { services, close, asked } = await setup({ stored: null, interactive: true });

    // Act
    const act = closeAccount(services, { input: true }, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'not-signed-in' });
    expect(asked).toEqual([]);
    expect(close).not.toHaveBeenCalled();
  });

  it('given no server, when run, then fails naming the setting', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = closeAccount(services, options(), warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given the closure, when formatted, then says what is gone and what stays', () => {
    // Act
    const text = formatCloseAccount();

    // Assert
    expect(text).toMatch(/^The account is closed/u);
    expect(text).toMatch(/data folder stays/u);
  });
});
