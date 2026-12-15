import {
  ChallengeExpiredError,
  CredentialsWrongError,
  RemoteUnavailableError,
  SignInRefusedError,
  TooManyAttemptsError,
  TwoFactorCodeWrongError,
  type ChallengeAnswer,
  type DeviceSession,
  type SignIn,
  type SignInResult,
  type SignedIn,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createSignInStore, type SignInProblem, type SignInStatus, type SignInStoreOptions } from './sign-in-store';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const keys = { encryptionPublicKey: new Uint8Array(32).fill(1), signingPublicKey: new Uint8Array(32).fill(2) };

const CREDENTIALS = { email: 'ada@example.com', password: 'an old password' };

const SIGNED_IN: SignedIn = { kind: 'signed-in', session, hasVault: false };

const CHALLENGE: SignInResult = { kind: 'challenge', challengeToken: 'challenge', methods: ['App', 'Email'] };

function setup(overrides: Partial<SignInStoreOptions> = {}, result: SignInResult = SIGNED_IN) {
  const signIn = vi.fn<(signIn: SignIn) => Promise<SignInResult>>(() => Promise.resolve(result));
  const verifyTwoFactor = vi.fn<(answer: ChallengeAnswer) => Promise<SignedIn>>(() => Promise.resolve(SIGNED_IN));
  const resendTwoFactorCode = vi.fn<(challengeToken: string) => Promise<void>>(() => Promise.resolve());
  const saveSession = vi.fn<(session: DeviceSession) => Promise<void>>(() => Promise.resolve());
  const deviceKeys = vi.fn(() => Promise.resolve(keys));
  const store = createSignInStore({
    accounts: () => ({ signIn, verifyTwoFactor, resendTwoFactorCode }),
    deviceKeys,
    saveSession,
    device: { name: 'Firefox on Linux', platform: 'Web' },
    ...overrides,
  });
  return { store, signIn, verifyTwoFactor, resendTwoFactorCode, saveSession, deviceKeys };
}

async function atChallenge(overrides: Partial<SignInStoreOptions> = {}) {
  const parts = setup(overrides, CHALLENGE);
  await parts.store.getState().submit(CREDENTIALS);
  return parts;
}

describe('sign-in store: the credentials', () => {
  it('given no server, when made, then says there is no server to sign in to', () => {
    // Act
    const { store } = setup({ accounts: null });

    // Assert
    expect(store.getState().status).toEqual({ state: 'no-server' });
  });

  it('given a server, when made, then asks for the credentials', () => {
    // Act
    const { store } = setup();

    // Assert
    expect(store.getState().status).toEqual({
      state: 'credentials',
      submitting: false,
      fieldErrors: {},
      problem: null,
    });
  });

  it('given the right credentials, when submitted, then signs this device in with its public keys and keeps the session', async () => {
    // Arrange
    const { store, signIn, saveSession } = setup();

    // Act
    await store.getState().submit(CREDENTIALS);

    // Assert
    expect(signIn).toHaveBeenCalledWith({
      email: 'ada@example.com',
      password: 'an old password',
      device: { name: 'Firefox on Linux', platform: 'Web', client: 'App', ...keys },
    });
    expect(saveSession).toHaveBeenCalledWith(session);
    expect(store.getState().status).toEqual({ state: 'signed-in', hasVault: false });
  });

  it('given an account that has a vault, when signed in, then says so, so the app goes on to unlock it', async () => {
    // Arrange
    const { store } = setup({}, { ...SIGNED_IN, hasVault: true });

    // Act
    await store.getState().submit(CREDENTIALS);

    // Assert
    expect(store.getState().status).toEqual({ state: 'signed-in', hasVault: true });
  });

  it('given a sign-in under way, when asked, then says it is submitting and ignores another submit', async () => {
    // Arrange
    const { store, signIn } = setup();
    signIn.mockImplementation(() => new Promise<SignInResult>(() => undefined));

    // Act
    void store.getState().submit(CREDENTIALS);
    await Promise.resolve();
    await store.getState().submit(CREDENTIALS);

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'credentials', submitting: true });
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'wrong credentials, a locked identity or another scope (AF-02, AF-03, AF-04)',
      new CredentialsWrongError(),
      { kind: 'credentials-wrong' },
    ],
    ['too many attempts (AF-07)', new TooManyAttemptsError(30), { kind: 'too-many-attempts', retryAfterSeconds: 30 }],
    ['an unavailable server (AF-06)', new RemoteUnavailableError(), { kind: 'unavailable' }],
    ['an unexpected failure', new Error('boom'), { kind: 'unavailable' }],
  ])('given %s, when submitted, then says so and keeps no session', async (_case, error, problem) => {
    // Arrange
    const { store, saveSession } = setup({
      accounts: () => ({ signIn: () => Promise.reject(error), verifyTwoFactor: vi.fn(), resendTwoFactorCode: vi.fn() }),
    });

    // Act
    await store.getState().submit(CREDENTIALS);

    // Assert
    expect(store.getState().status).toEqual({ state: 'credentials', submitting: false, fieldErrors: {}, problem });
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('given refused fields, when submitted, then names them', async () => {
    // Arrange
    const error = new SignInRefusedError({ email: 'Enter a valid email address.' });
    const { store } = setup({
      accounts: () => ({ signIn: () => Promise.reject(error), verifyTwoFactor: vi.fn(), resendTwoFactorCode: vi.fn() }),
    });

    // Act
    await store.getState().submit(CREDENTIALS);

    // Assert
    expect(store.getState().status).toEqual({
      state: 'credentials',
      submitting: false,
      fieldErrors: { email: 'Enter a valid email address.' },
      problem: null,
    });
  });

  it('given no server, when submitted, then asks nothing', async () => {
    // Arrange
    const deviceKeys = vi.fn(() => Promise.resolve(keys));
    const { store } = setup({ accounts: null, deviceKeys });

    // Act
    await store.getState().submit(CREDENTIALS);

    // Assert
    expect(deviceKeys).not.toHaveBeenCalled();
    expect(store.getState().status).toEqual({ state: 'no-server' });
  });
});

describe('sign-in store: the two-factor challenge (AF-01)', () => {
  it('given a challenge, when the credentials are submitted, then asks for the code by the methods offered', async () => {
    // Act
    const { store, saveSession } = await atChallenge();

    // Assert
    expect(store.getState().status).toEqual({
      state: 'challenge',
      methods: ['App', 'Email'],
      submitting: false,
      fieldErrors: {},
      problem: null,
      codeResent: false,
    });
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('given the right code, when verified, then answers the challenge with the same device and keeps the session', async () => {
    // Arrange
    const { store, verifyTwoFactor, saveSession } = await atChallenge();

    // Act
    await store.getState().verify({ code: ' 123 456 ', recovery: false });

    // Assert
    expect(verifyTwoFactor).toHaveBeenCalledWith({
      challengeToken: 'challenge',
      code: '123456',
      device: { name: 'Firefox on Linux', platform: 'Web', client: 'App', ...keys },
    });
    expect(saveSession).toHaveBeenCalledWith(session);
    expect(store.getState().status).toEqual({ state: 'signed-in', hasVault: false });
  });

  it("given the owner's sign-in, when its challenge is answered, then both say they are the owner's (UC-77)", async () => {
    // Arrange
    const { store, signIn, verifyTwoFactor } = setup({}, CHALLENGE);
    await store.getState().submit({ ...CREDENTIALS, owner: true });

    // Act
    await store.getState().verify({ code: '123456', recovery: false });

    // Assert
    expect(signIn).toHaveBeenCalledWith(expect.objectContaining({ owner: true }));
    expect(verifyTwoFactor).toHaveBeenCalledWith(expect.objectContaining({ challengeToken: 'challenge', owner: true }));
  });

  it('given a recovery code, when verified, then sends it as a recovery code', async () => {
    // Arrange
    const { store, verifyTwoFactor } = await atChallenge();

    // Act
    await store.getState().verify({ code: ' ABCD-EFGH-IJKL-MNOP ', recovery: true });

    // Assert
    expect(verifyTwoFactor).toHaveBeenCalledWith(
      expect.objectContaining({ challengeToken: 'challenge', recoveryCode: 'ABCD-EFGH-IJKL-MNOP' }),
    );
  });

  it('given no code, when verified, then asks for it without asking the server', async () => {
    // Arrange
    const { store, verifyTwoFactor } = await atChallenge();

    // Act
    await store.getState().verify({ code: '  ', recovery: false });

    // Assert
    expect(verifyTwoFactor).not.toHaveBeenCalled();
    expect(store.getState().status).toMatchObject({
      state: 'challenge',
      fieldErrors: { code: 'Enter the code, or one of your recovery codes.' },
    });
  });

  it.each<[string, Error, SignInProblem]>([
    ['a wrong code (AF-05)', new TwoFactorCodeWrongError(), { kind: 'code-wrong' }],
    ['too many attempts (AF-07)', new TooManyAttemptsError(9), { kind: 'too-many-attempts', retryAfterSeconds: 9 }],
    ['an unavailable server (AF-06)', new RemoteUnavailableError(), { kind: 'unavailable' }],
  ])('given %s, when verified, then stays at the challenge and says so', async (_case, error, problem) => {
    // Arrange
    const { store } = await atChallenge({
      accounts: () => ({
        signIn: () => Promise.resolve(CHALLENGE),
        verifyTwoFactor: () => Promise.reject(error),
        resendTwoFactorCode: vi.fn(),
      }),
    });

    // Act
    await store.getState().verify({ code: '000000', recovery: false });

    // Assert
    expect(store.getState().status).toMatchObject({ state: 'challenge', submitting: false, problem });
  });

  it.each<[string, Error, SignInProblem]>([
    ['an expired challenge (AF-05)', new ChallengeExpiredError(), { kind: 'challenge-expired' }],
    ['an identity no longer signed in', new CredentialsWrongError(), { kind: 'credentials-wrong' }],
  ])('given %s, when verified, then returns to the credentials and says so', async (_case, error, problem) => {
    // Arrange
    const verifyTwoFactor = vi.fn(() => Promise.reject(error));
    const { store } = await atChallenge({
      accounts: () => ({ signIn: () => Promise.resolve(CHALLENGE), verifyTwoFactor, resendTwoFactorCode: vi.fn() }),
    });

    // Act
    await store.getState().verify({ code: '000000', recovery: false });
    await store.getState().verify({ code: '000000', recovery: false });

    // Assert
    expect(store.getState().status).toEqual({ state: 'credentials', submitting: false, fieldErrors: {}, problem });
    expect(verifyTwoFactor).toHaveBeenCalledTimes(1);
  });

  it('given a challenge by email, when a new code is asked for, then asks the server and says one may be on its way', async () => {
    // Arrange
    const { store, resendTwoFactorCode } = await atChallenge();

    // Act
    await store.getState().resend();

    // Assert
    expect(resendTwoFactorCode).toHaveBeenCalledWith('challenge');
    expect(store.getState().status).toMatchObject({ state: 'challenge', codeResent: true, problem: null });
  });

  it.each<[string, Error, Partial<SignInStatus>]>([
    [
      'too many attempts',
      new TooManyAttemptsError(5),
      { state: 'challenge', problem: { kind: 'too-many-attempts', retryAfterSeconds: 5 } },
    ],
    ['an unavailable server', new RemoteUnavailableError(), { state: 'challenge', problem: { kind: 'unavailable' } }],
    [
      'an expired challenge',
      new ChallengeExpiredError(),
      { state: 'credentials', problem: { kind: 'challenge-expired' } },
    ],
  ])('given %s, when a new code is asked for, then says so', async (_case, error, status) => {
    // Arrange
    const { store } = await atChallenge({
      accounts: () => ({
        signIn: () => Promise.resolve(CHALLENGE),
        verifyTwoFactor: vi.fn(),
        resendTwoFactorCode: () => Promise.reject(error),
      }),
    });

    // Act
    await store.getState().resend();

    // Assert
    expect(store.getState().status).toMatchObject(status);
  });

  it('given a challenge, when started over, then returns to the credentials and forgets the challenge', async () => {
    // Arrange
    const { store, verifyTwoFactor } = await atChallenge();

    // Act
    store.getState().restart();
    await store.getState().verify({ code: '123456', recovery: false });
    await store.getState().resend();

    // Assert
    expect(store.getState().status).toEqual({
      state: 'credentials',
      submitting: false,
      fieldErrors: {},
      problem: null,
    });
    expect(verifyTwoFactor).not.toHaveBeenCalled();
  });
});
