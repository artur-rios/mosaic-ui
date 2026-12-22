import {
  ChallengeExpiredError,
  CredentialsWrongError,
  DEVICE_KEYS_SECRET,
  DeviceSessionStore,
  GoogleSignInCancelledError,
  InviteOnlyError,
  PENDING_CHALLENGE_SECRET,
  PendingChallengeStore,
  RemoteUnavailableError,
  TooManyAttemptsError,
  type GoogleSignIn,
  type TwoFactorChallenge,
  SignInRefusedError,
  TwoFactorCodeWrongError,
  type ChallengeAnswer,
  type DeviceSession,
  type SignIn,
  type SignInResult,
  type SignedIn,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import type { GoogleSignInSource, SignInAccounts } from '../services';
import { createFakeServices } from '../testing';
import { formatSignIn, signIn, type SignInOptions } from './sign-in';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const SIGNED_IN: SignedIn = { kind: 'signed-in', session, hasVault: false };

const CHALLENGE: SignInResult = { kind: 'challenge', challengeToken: 'challenge', methods: ['App', 'Email'] };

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
  interactive?: boolean;
  answers?: string[];
  stdin?: string;
  result?: SignInResult;
  accounts?: Partial<SignInAccounts>;
  google?: GoogleSignInSource | null;
}

function setup({
  interactive = false,
  answers = [],
  stdin = '',
  result = SIGNED_IN,
  accounts = {},
  google = (_nonce, show) => {
    show('https://accounts.google.com/o/oauth2/v2/auth?client_id=c&redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2F');
    return Promise.resolve('google.id.token');
  },
}: Setup = {}) {
  const storage = new MemorySecureStorage();
  const { terminal, asked } = fakeTerminal(interactive, answers, stdin);
  const fake = {
    signIn: vi.fn<(signIn: SignIn) => Promise<SignInResult>>(() => Promise.resolve(result)),
    verifyTwoFactor: vi.fn<(answer: ChallengeAnswer) => Promise<SignedIn>>(() => Promise.resolve(SIGNED_IN)),
    resendTwoFactorCode: vi.fn<(challengeToken: string) => Promise<void>>(() => Promise.resolve()),
    signInWithGoogle: vi.fn<(signIn: GoogleSignIn) => Promise<SignedIn>>(() => Promise.resolve(SIGNED_IN)),
  };
  const services = createFakeServices({
    accounts: () => ({ ...fake, ...accounts }),
    google: google === null ? null : vi.fn(google),
    terminal,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
  });
  const warnings: string[] = [];
  const messages: string[] = [];
  const run = (options: Partial<SignInOptions>) =>
    signIn(services, { input: true, ...options }, (code, message) => {
      warnings.push(code);
      messages.push(message);
    });
  return { run, fake, storage, asked, warnings, messages, terminal, services };
}

const OPTIONS: Partial<SignInOptions> = { email: 'ada@example.com', passwordStdin: true };

describe('sign-in: the main flow', () => {
  it('given the email and the password on standard input, when run, then signs in as a full CLI device and keeps its session and keys', async () => {
    // Arrange
    const { run, fake, storage } = setup({ stdin: 'an old password\n' });

    // Act
    const report = await run(OPTIONS);

    // Assert
    expect(report).toEqual({ accountId: 'account', deviceId: 'device', hasVault: false });
    expect(fake.signIn).toHaveBeenCalledWith({
      email: 'ada@example.com',
      password: 'an old password',
      device: expect.objectContaining({ name: 'Mosaic CLI on Linux', platform: 'Linux', client: 'Cli' }) as unknown,
    });
    expect(await new DeviceSessionStore(storage).load()).toEqual(session);
    expect(await storage.get(DEVICE_KEYS_SECRET)).not.toBeNull();
  });

  it('given a password on standard input that ends with a Windows line break, when read, then keeps the password without it', async () => {
    // Arrange
    const { run, fake } = setup({ stdin: 'an old password\r\n' });

    // Act
    await run(OPTIONS);

    // Assert
    expect(fake.signIn.mock.calls[0]?.[0].password).toBe('an old password');
  });

  it('given a terminal and nothing passed, when run, then asks for the email and the password, hiding the password', async () => {
    // Arrange
    const { run, fake, asked } = setup({ interactive: true, answers: [' ada@example.com ', 'an old password'] });

    // Act
    await run({});

    // Assert
    expect(asked).toEqual([
      { question: 'Email: ', hidden: false },
      { question: 'Password: ', hidden: true },
    ]);
    expect(fake.signIn).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ada@example.com', password: 'an old password' }),
    );
  });

  it('given an account with a vault, when signed in, then says so', async () => {
    // Arrange
    const { run } = setup({ stdin: 'pw', result: { ...SIGNED_IN, hasVault: true } });

    // Act
    const report = await run(OPTIONS);

    // Assert
    expect(report.hasVault).toBe(true);
  });

  it('given no server, when run, then fails saying how to name one', async () => {
    // Arrange
    const services = createFakeServices({ accounts: null });

    // Act
    const act = signIn(services, { input: true, ...OPTIONS }, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given no secure storage, when run, then fails before asking anything', async () => {
    // Arrange
    const { terminal, asked } = fakeTerminal(true, ['ada@example.com', 'pw']);
    const signInCall = vi.fn();
    const services = createFakeServices({
      terminal,
      accounts: () => ({
        signIn: signInCall,
        verifyTwoFactor: vi.fn(),
        resendTwoFactorCode: vi.fn(),
        signInWithGoogle: vi.fn(),
      }),
    });

    // Act
    const act = signIn(services, { input: true }, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
    expect(asked).toEqual([]);
    expect(signInCall).not.toHaveBeenCalled();
  });
});

describe('sign-in: missing values without a terminal (FR-CL-10)', () => {
  it.each([
    ['no terminal', false, true],
    ['--no-input', true, false],
  ])('given %s and no email, when run, then fails naming --email without asking', async (_case, interactive, input) => {
    // Arrange
    const { run, asked } = setup({ interactive });

    // Act
    const act = run({ input, passwordStdin: true });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage', message: expect.stringContaining('--email') as unknown });
    expect(asked).toEqual([]);
  });

  it('given no terminal and no password, when run, then fails naming --password-stdin', async () => {
    // Arrange
    const { run } = setup();

    // Act
    const act = run({ email: 'ada@example.com' });

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringContaining('--password-stdin') as unknown,
    });
  });

  it('given an empty password on standard input, when run, then fails naming --password-stdin', async () => {
    // Arrange
    const { run, fake } = setup({ stdin: '\n' });

    // Act
    const act = run(OPTIONS);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage' });
    expect(fake.signIn).not.toHaveBeenCalled();
  });

  it('given both --code and --recovery-code, when run, then fails as a usage error', async () => {
    // Arrange
    const { run } = setup({ stdin: 'pw' });

    // Act
    const act = run({ ...OPTIONS, code: '123456', recoveryCode: 'ABCD' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage' });
  });
});

describe('sign-in: the two-factor challenge (AF-01)', () => {
  it('given --code, when challenged, then answers with it on the same command', async () => {
    // Arrange
    const { run, fake } = setup({ stdin: 'pw', result: CHALLENGE });

    // Act
    await run({ ...OPTIONS, code: ' 123 456 ' });

    // Assert
    expect(fake.verifyTwoFactor).toHaveBeenCalledWith({
      challengeToken: 'challenge',
      code: '123456',
      device: expect.objectContaining({ client: 'Cli' }) as unknown,
    });
  });

  it('given --recovery-code, when challenged, then answers with it as a recovery code', async () => {
    // Arrange
    const { run, fake } = setup({ stdin: 'pw', result: CHALLENGE });

    // Act
    await run({ ...OPTIONS, recoveryCode: 'ABCD-EFGH' });

    // Assert
    expect(fake.verifyTwoFactor).toHaveBeenCalledWith(expect.objectContaining({ recoveryCode: 'ABCD-EFGH' }));
  });

  it.each<[string, SignInResult, string]>([
    [
      'the authenticator app or email',
      CHALLENGE,
      'This account asks for a second factor, and this sign-in waits for it on this device: run `mosaic sign-in --code <code>` with the code from your authenticator app or the one just emailed to you, or `--recovery-code <code>`. `mosaic sign-in --resend-code` emails a new code.',
    ],
    [
      'the email only',
      { kind: 'challenge', challengeToken: 'challenge', methods: ['Email'] },
      'This account asks for a second factor, and this sign-in waits for it on this device: run `mosaic sign-in --code <code>` with the code just emailed to you, or `--recovery-code <code>`. `mosaic sign-in --resend-code` emails a new code.',
    ],
    [
      'the authenticator app only',
      { kind: 'challenge', challengeToken: 'challenge', methods: ['App'] },
      'This account asks for a second factor, and this sign-in waits for it on this device: run `mosaic sign-in --code <code>` with the code from your authenticator app, or `--recovery-code <code>`.',
    ],
  ])(
    'given no code and no terminal to ask, when challenged by %s, then the challenge is kept, its token in no message, and it exits 2 naming the commands that answer it',
    async (_methods, challenge, message) => {
      // Arrange
      const { run, storage } = setup({ stdin: 'pw', result: challenge });

      // Act
      const error: unknown = await run(OPTIONS).catch((caught: unknown) => caught);

      // Assert
      expect(error).toMatchObject({ code: 'two-factor-code-needed', message });
      expect((error as Error).message).not.toContain('challenge-token');
      expect(exitCodeFor('two-factor-code-needed')).toBe(2);
      expect(await new PendingChallengeStore(storage).load()).toEqual(challenge);
      expect(await new DeviceSessionStore(storage).load()).toBeNull();
    },
  );

  it('given the password on standard input, when challenged without a code, then fails naming --code: standard input is spent', async () => {
    // Arrange
    const { run, asked } = setup({ interactive: true, stdin: 'pw', result: CHALLENGE });

    // Act
    const act = run(OPTIONS);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'two-factor-code-needed',
      message: expect.stringContaining('--code') as unknown,
    });
    expect(asked).toEqual([]);
  });

  it.each([
    ['123 456', { code: '123456' }],
    ['RECO-VERY-CODE', { recoveryCode: 'RECO-VERY-CODE' }],
  ])('given a terminal, when challenged, then asks for the code and reads %o as such', async (typed, sent) => {
    // Arrange
    const { run, fake, asked } = setup({
      interactive: true,
      answers: ['ada@example.com', 'pw', typed],
      result: CHALLENGE,
    });

    // Act
    await run({});

    // Assert
    expect(asked[2]?.question).toMatch(/code/u);
    expect(fake.verifyTwoFactor).toHaveBeenCalledWith(expect.objectContaining(sent));
  });

  it('given a terminal, when Enter is pressed without a code, then emails a new one and asks again', async () => {
    // Arrange
    const { run, fake, warnings } = setup({
      interactive: true,
      answers: ['ada@example.com', 'pw', '', '123456'],
      result: CHALLENGE,
    });

    // Act
    await run({});

    // Assert
    expect(fake.resendTwoFactorCode).toHaveBeenCalledWith('challenge');
    expect(warnings).toEqual(['code-resent']);
    expect(fake.verifyTwoFactor).toHaveBeenCalledOnce();
  });

  it('given a terminal, when a wrong code is typed, then says so and asks again', async () => {
    // Arrange
    const verifyTwoFactor = vi
      .fn<(answer: ChallengeAnswer) => Promise<SignedIn>>()
      .mockRejectedValueOnce(new TwoFactorCodeWrongError())
      .mockResolvedValueOnce(SIGNED_IN);
    const { run, warnings } = setup({
      interactive: true,
      answers: ['ada@example.com', 'pw', '000000', '123456'],
      result: CHALLENGE,
      accounts: { verifyTwoFactor },
    });

    // Act
    const report = await run({});

    // Assert
    expect(report.deviceId).toBe('device');
    expect(warnings).toEqual(['two-factor-code-wrong']);
  });

  it('given a terminal, when three wrong codes are typed, then fails as a wrong code', async () => {
    // Arrange
    const verifyTwoFactor = vi.fn(() => Promise.reject(new TwoFactorCodeWrongError()));
    const { run } = setup({
      interactive: true,
      answers: ['ada@example.com', 'pw', '1', '2', '3', '4'],
      result: CHALLENGE,
      accounts: { verifyTwoFactor },
    });

    // Act
    const act = run({});

    // Assert
    await expect(act).rejects.toBeInstanceOf(TwoFactorCodeWrongError);
    expect(verifyTwoFactor).toHaveBeenCalledTimes(3);
  });

  it('given an expired challenge, when answered, then fails saying to sign in again', async () => {
    // Arrange
    const { run } = setup({
      stdin: 'pw',
      result: CHALLENGE,
      accounts: { verifyTwoFactor: () => Promise.reject(new ChallengeExpiredError()) },
    });

    // Act
    const act = run({ ...OPTIONS, code: '123456' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(ChallengeExpiredError);
  });
});

describe("sign-in: the server's owner (UC-77)", () => {
  it("given --owner, when run, then the sign-in says it is the owner's and the device keeps its session", async () => {
    // Arrange
    const { run, fake, storage } = setup({ stdin: 'pw' });

    // Act
    await run({ ...OPTIONS, owner: true });

    // Assert
    expect(fake.signIn).toHaveBeenCalledWith(expect.objectContaining({ email: 'ada@example.com', owner: true }));
    expect(await new DeviceSessionStore(storage).load()).toEqual(session);
  });

  it("given no --owner, when run, then the sign-in is a User's and never says owner", async () => {
    // Arrange
    const { run, fake } = setup({ stdin: 'pw' });

    // Act
    await run(OPTIONS);

    // Assert
    expect(fake.signIn.mock.calls[0]?.[0]).not.toHaveProperty('owner');
  });

  it("given --owner and a challenge kept, when a later --code answers it, then the answer is the owner's too", async () => {
    // Arrange
    const { run, fake, storage } = setup({ stdin: 'pw', result: CHALLENGE });
    await expect(run({ ...OPTIONS, owner: true })).rejects.toThrow();

    // Act
    await run({ code: '123456' });

    // Assert
    expect(await new PendingChallengeStore(storage).load()).toBeNull();
    expect(fake.verifyTwoFactor).toHaveBeenCalledWith(
      expect.objectContaining({ challengeToken: 'challenge', code: '123456', owner: true }),
    );
  });

  it.each([[{ google: true }], [{ resendCode: true }]])(
    'given --owner with %o, when run, then it is a usage error: the owner signs in with a password',
    async (given) => {
      // Arrange
      const { run, fake } = setup({ stdin: 'pw' });

      // Act
      const act = run({ owner: true, ...given });

      // Assert
      await expect(act).rejects.toThrow(/--owner without --google or --resend-code/u);
      expect(fake.signIn).not.toHaveBeenCalled();
    },
  );
});

describe('sign-in: a challenge kept between commands (UC-02 AF-01, UC-70)', () => {
  const KEPT: TwoFactorChallenge = { kind: 'challenge', challengeToken: 'kept-token', methods: ['App', 'Email'] };

  async function waiting(accounts: Partial<SignInAccounts> = {}, interactive = false) {
    const env = setup({ accounts, interactive, stdin: 'pw' });
    await new PendingChallengeStore(env.storage).save(KEPT);
    return env;
  }

  it.each([
    ['--code', { code: '123 456' }, { code: '123456' }],
    ['--recovery-code', { recoveryCode: 'RECO-VERY' }, { recoveryCode: 'RECO-VERY' }],
  ])(
    'given a kept challenge, when %s alone answers it, then the device signs in, keeps its session and the challenge is gone',
    async (_option, given, sent) => {
      // Arrange
      const { run, fake, storage } = await waiting();

      // Act
      const report = await run(given);

      // Assert
      expect(fake.signIn).not.toHaveBeenCalled();
      expect(fake.verifyTwoFactor).toHaveBeenCalledWith(
        expect.objectContaining({ challengeToken: 'kept-token', ...sent }),
      );
      expect(report).toEqual({ accountId: 'account', deviceId: 'device', hasVault: false });
      expect(await new DeviceSessionStore(storage).load()).toEqual(session);
      expect(await new PendingChallengeStore(storage).load()).toBeNull();
    },
  );

  it('given a kept challenge, when --resend-code runs, then a new code is emailed for it, it stays kept, and the report holds no token', async () => {
    // Arrange
    const { run, fake, storage } = await waiting();

    // Act
    const report = await run({ resendCode: true });

    // Assert
    expect(fake.resendTwoFactorCode).toHaveBeenCalledWith('kept-token');
    expect(report).toEqual({ resent: true });
    expect(JSON.stringify(report)).not.toContain('kept-token');
    expect(formatSignIn(report)).toBe(
      'If this sign-in is still waiting for a code, a new one is on its way to your email: answer it with `mosaic sign-in --code <code>`.',
    );
    expect(await new PendingChallengeStore(storage).load()).toEqual(KEPT);
  });

  it('given a kept challenge, when a wrong code answers it, then it fails as a wrong code, exit 8, and the challenge stays kept to try again', async () => {
    // Arrange
    const { run, storage } = await waiting({ verifyTwoFactor: () => Promise.reject(new TwoFactorCodeWrongError()) });

    // Act
    const act = run({ code: '000000' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'two-factor-code-wrong' });
    expect(exitCodeFor('two-factor-code-wrong')).toBe(8);
    expect(await new PendingChallengeStore(storage).load()).toEqual(KEPT);
  });

  it('given a kept challenge and the server unreachable, when answered, then it fails as unreachable and the challenge stays kept', async () => {
    // Arrange
    const { run, storage } = await waiting({ verifyTwoFactor: () => Promise.reject(new RemoteUnavailableError()) });

    // Act
    const act = run({ code: '123456' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(await new PendingChallengeStore(storage).load()).toEqual(KEPT);
  });

  it.each<[string, Partial<SignInAccounts>, Partial<SignInOptions>, string]>([
    [
      'expired or replaced, answered',
      { verifyTwoFactor: () => Promise.reject(new ChallengeExpiredError()) },
      { code: '1' },
      'sign-in-ended',
    ],
    [
      'expired or replaced, resent',
      { resendTwoFactorCode: () => Promise.reject(new ChallengeExpiredError()) },
      { resendCode: true },
      'sign-in-ended',
    ],
    [
      'refused',
      { verifyTwoFactor: () => Promise.reject(new TooManyAttemptsError(60)) },
      { code: '1' },
      'too-many-attempts',
    ],
  ])(
    'given a kept challenge %s, when the server ends it, then it fails, exit 8, and the challenge is gone',
    async (_case, accounts, given, code) => {
      // Arrange
      const { run, storage } = await waiting(accounts);

      // Act
      const error: unknown = await run(given).catch((caught: unknown) => caught);

      // Assert
      expect(error).toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(8);
      expect(await new PendingChallengeStore(storage).load()).toBeNull();
    },
  );

  it('given an ended kept challenge, when answered, then the message says to sign in again', async () => {
    // Arrange
    const { run } = await waiting({ verifyTwoFactor: () => Promise.reject(new ChallengeExpiredError()) });

    // Act
    const act = run({ code: '123456' });

    // Assert
    await expect(act).rejects.toMatchObject({
      message:
        'This sign-in has expired, or a newer sign-in replaced it: sign in again with `mosaic sign-in --email <email>`.',
    });
  });

  it('given a kept challenge, when a new sign-in starts, then the old challenge is gone, replaced by the new one when it is challenged too', async () => {
    // Arrange
    const signedIn = await waiting();
    const challenged = await waiting();
    const newer: TwoFactorChallenge = { kind: 'challenge', challengeToken: 'newer', methods: ['Email'] };
    challenged.fake.signIn.mockResolvedValue(newer);

    // Act
    await signedIn.run({ ...OPTIONS });
    await challenged.run({ ...OPTIONS }).catch(() => undefined);

    // Assert
    expect(await new PendingChallengeStore(signedIn.storage).load()).toBeNull();
    expect(await new PendingChallengeStore(challenged.storage).load()).toEqual(newer);
  });

  it('given a terminal, when challenged and answered there, then nothing is ever kept', async () => {
    // Arrange
    const { run, storage } = setup({
      interactive: true,
      answers: ['ada@example.com', 'pw', '123456'],
      result: CHALLENGE,
    });
    const set = vi.spyOn(storage, 'set');

    // Act
    await run({});

    // Assert
    expect(set.mock.calls.map(([name]) => name)).not.toContain(PENDING_CHALLENGE_SECRET);
  });

  it.each<[string, Partial<SignInOptions>]>([
    ['--resend-code with no challenge kept', { resendCode: true }],
    ['--resend-code with --code', { resendCode: true, code: '1' }],
    ['--resend-code with --email', { resendCode: true, email: 'ada@example.com' }],
  ])('given %s, when run, then it is a usage error, exit 2', async (_case, given) => {
    // Arrange
    const { run } = setup();

    // Act
    const error: unknown = await run(given).catch((caught: unknown) => caught);

    // Assert
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it('given a kept challenge emailed to nobody, when --resend-code runs, then it is a usage error naming the codes that answer it', async () => {
    // Arrange
    const { run, fake, storage } = setup();
    await new PendingChallengeStore(storage).save({ kind: 'challenge', challengeToken: 't', methods: ['App'] });

    // Act
    const act = run({ resendCode: true });

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'usage',
      message: expect.stringContaining('authenticator app') as string,
    });
    expect(fake.resendTwoFactorCode).not.toHaveBeenCalled();
  });
});

describe('sign-in: refusals', () => {
  it('given wrong credentials, when run, then fails as such and keeps no session (AF-02 to AF-04)', async () => {
    // Arrange
    const { run, storage } = setup({
      stdin: 'pw',
      accounts: { signIn: () => Promise.reject(new CredentialsWrongError()) },
    });

    // Act
    const act = run(OPTIONS);

    // Assert
    await expect(act).rejects.toBeInstanceOf(CredentialsWrongError);
    expect(await new DeviceSessionStore(storage).load()).toBeNull();
  });

  it('given refused fields, when run, then fails with their messages', async () => {
    // Arrange
    const { run } = setup({
      stdin: 'pw',
      accounts: { signIn: () => Promise.reject(new SignInRefusedError({ email: 'Enter a valid email address.' })) },
    });

    // Act
    const act = run(OPTIONS);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'sign-in-refused', message: 'Enter a valid email address.' });
  });
});

describe('sign-in --google (UC-03)', () => {
  it('given a person at a terminal, when run, then shows the address to open, and signs in with the token, its nonce and the keys', async () => {
    // Arrange
    const { run, fake, storage, warnings, messages, services } = setup({ interactive: true });

    // Act
    const report = await run({ google: true });

    // Assert
    expect(report).toEqual({ accountId: 'account', deviceId: 'device', hasVault: false });
    expect(warnings).toEqual(['open-in-browser']);
    expect(messages[0]).toContain('https://accounts.google.com/o/oauth2/v2/auth?');
    const nonce = vi.mocked(services.google)?.mock.calls[0]?.[0];
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(fake.signInWithGoogle).toHaveBeenCalledWith({
      idToken: 'google.id.token',
      nonce,
      invitationCode: null,
      device: expect.objectContaining({ name: 'Mosaic CLI on Linux', platform: 'Linux', client: 'Cli' }) as unknown,
    });
    expect(fake.signIn).not.toHaveBeenCalled();
    expect(await new DeviceSessionStore(storage).load()).toEqual(session);
  });

  it("given an invitation's code, when run, then it goes with the token", async () => {
    // Arrange
    const { run, fake } = setup({ interactive: true });

    // Act
    await run({ google: true, invitationCode: ' ABCD-EFGH ' });

    // Assert
    expect(fake.signInWithGoogle.mock.calls[0]?.[0].invitationCode).toBe('ABCD-EFGH');
  });

  it('given two runs, when each signs in, then each asks Google with its own nonce (FR-GO-21)', async () => {
    // Arrange
    const { run, services } = setup({ interactive: true });

    // Act
    await run({ google: true });
    await run({ google: true });

    // Assert
    const nonces = vi.mocked(services.google)?.mock.calls.map(([nonce]) => nonce);
    expect(new Set(nonces).size).toBe(2);
  });

  it.each([
    ['--no-input', { interactive: true }, { input: false }],
    ['no terminal', { interactive: false }, {}],
  ])(
    'given %s, when run, then fails saying a person has to be at a browser (FR-CL-10)',
    async (_why, given, options) => {
      // Arrange
      const { run, fake, services } = setup(given);

      // Act
      const act = run({ google: true, ...options });

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'usage', message: expect.stringMatching(/browser/u) as string });
      expect(services.google).not.toHaveBeenCalled();
      expect(fake.signInWithGoogle).not.toHaveBeenCalled();
    },
  );

  it('given a build without a Google client, when run, then fails saying to sign in with a password', async () => {
    // Arrange
    const { run } = setup({ interactive: true, google: null });

    // Act
    const act = run({ google: true });

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'google-not-configured',
      message: 'This CLI was built without a Google client: sign in with --email and a password instead.',
    });
  });

  it.each([
    ['--email', { email: 'ada@example.com' }],
    ['--password-stdin', { passwordStdin: true }],
    ['--code', { code: '123456' }],
    ['--recovery-code', { recoveryCode: 'r' }],
  ])(
    'given %s with --google, when run, then fails naming the options that do not go together',
    async (_why, options) => {
      // Arrange
      const { run } = setup({ interactive: true });

      // Act
      const act = run({ google: true, ...options });

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'usage', message: expect.stringMatching(/--google/u) as string });
    },
  );

  it('given an invitation code without --google, when run, then fails saying it goes with --google', async () => {
    // Arrange
    const { run } = setup({ stdin: 'pw' });

    // Act
    const act = run({ ...OPTIONS, invitationCode: 'ABCD' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage', message: 'Pass --invitation-code with --google.' });
  });

  it.each([
    [
      'the person never came back (AF-03)',
      () => Promise.reject(new GoogleSignInCancelledError()),
      'google-sign-in-cancelled',
    ],
  ])('given %s, when run, then fails with its code and keeps nothing', async (_why, google, code) => {
    // Arrange
    const { run, storage } = setup({ interactive: true, google });

    // Act
    const act = run({ google: true });

    // Assert
    await expect(act).rejects.toMatchObject({ code });
    expect(await new DeviceSessionStore(storage).load()).toBeNull();
  });

  it('given an invite-only scope without a usable code (AF-01), when run, then fails saying so', async () => {
    // Arrange
    const { run } = setup({
      interactive: true,
      accounts: { signInWithGoogle: () => Promise.reject(new InviteOnlyError()) },
    });

    // Act
    const act = run({ google: true });

    // Assert
    await expect(act).rejects.toBeInstanceOf(InviteOnlyError);
  });
});

describe('formatSignIn', () => {
  it.each([
    [
      false,
      'This account has no vault yet: create it in the Mosaic app, then join it from here with `mosaic vault unlock`.',
    ],
    [true, 'This account has a vault: unlock it on this device with `mosaic vault unlock`.'],
  ])('given a sign-in (vault: %s), when formatted, then names the device and what comes next', (hasVault, next) => {
    // Act
    const text = formatSignIn({ accountId: 'account', deviceId: 'device', hasVault });

    // Assert
    expect(text).toContain('Signed in: this device is device in account account.');
    expect(text).toContain(next);
  });
});
