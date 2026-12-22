import {
  AccountEmailUnknownError,
  AgentDeviceRefusedError,
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  ReauthenticationFailedError,
  RemoteTimeoutError,
  RemoteUnavailableError,
  SessionEndedError,
  SERVER_MESSAGES,
  TooManyAttemptsError,
  type CloseAccountResult,
  type CloseReauthentication,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { GoogleAttempt, GoogleIdentity } from '../platform/google-identity';
import { CLOSE_ACCOUNT_PATH } from '../screens/paths';
import { createCloseAccountStore, type CloseAccountStoreOptions } from './close-account-store';

const CHALLENGE: CloseAccountResult = { kind: 'challenge', challengeToken: 'challenge', methods: ['App', 'Email'] };

function setup(
  answers: (() => Promise<CloseAccountResult>)[] = [() => Promise.resolve({ kind: 'closed' })],
  overrides: Partial<CloseAccountStoreOptions> = {},
) {
  const close = vi.fn<(reauth: CloseReauthentication) => Promise<CloseAccountResult>>(() => {
    const next = answers.shift();
    return next === undefined ? Promise.resolve({ kind: 'closed' }) : next();
  });
  const onClosed = vi.fn<() => void>();
  const store = createCloseAccountStore({
    closeAccount: () => Promise.resolve({ close }),
    identity: null,
    onClosed,
    ...overrides,
  });
  return { store, close, onClosed };
}

function offline(): Promise<never> {
  return Promise.reject(new RemoteUnavailableError({ cause: new TypeError('Failed to fetch') }));
}

describe('createCloseAccountStore', () => {
  it('given a new store, when read, then it explains and waits for the re-authentication (step 1)', () => {
    // Act
    const { store } = setup();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
  });

  it('given a password, when the User asks to close, then the app asks to confirm and nothing is sent yet (step 2)', () => {
    // Arrange
    const { store, close } = setup();

    // Act
    store.getState().ask('password');

    // Assert
    expect(store.getState().status).toEqual({ state: 'confirming', method: 'password' });
    expect(close).not.toHaveBeenCalled();
  });

  it('given the confirmation, when the User cancels, then nothing is sent and nothing deleted (AF-02)', () => {
    // Arrange
    const { store, close, onClosed } = setup();
    store.getState().ask('password');

    // Act
    store.getState().cancel();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
    expect(close).not.toHaveBeenCalled();
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('given the confirmation, when the User confirms with the password, then the account is closed and the app told (main flow)', async () => {
    // Arrange
    const { store, close, onClosed } = setup();
    store.getState().ask('password');

    // Act
    await store.getState().closeWithPassword('correct horse battery');

    // Assert
    expect(close).toHaveBeenCalledExactlyOnceWith({ password: 'correct horse battery' });
    expect(store.getState().status).toEqual({ state: 'closed' });
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it('given an identity with two-factor authentication, when the password is sent, then the code is asked for and then closes the account', async () => {
    // Arrange
    const { store, close, onClosed } = setup([() => Promise.resolve(CHALLENGE)]);
    await store.getState().closeWithPassword('correct horse battery');
    const asked = store.getState().status;

    // Act
    await store.getState().answerChallenge(' 246 810 ');

    // Assert
    expect(asked).toEqual({ state: 'challenge', methods: ['App', 'Email'], problem: null });
    expect(close).toHaveBeenLastCalledWith({ challengeToken: 'challenge', code: '246810' });
    expect(store.getState().status).toEqual({ state: 'closed' });
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it('given a challenge, when a recovery code is typed, then it is sent as one', async () => {
    // Arrange
    const { store, close } = setup([() => Promise.resolve(CHALLENGE)]);
    await store.getState().closeWithPassword('correct horse battery');

    // Act
    await store.getState().answerChallenge(' ABCD-1234 ');

    // Assert
    expect(close).toHaveBeenLastCalledWith({ challengeToken: 'challenge', recoveryCode: 'ABCD-1234' });
  });

  it('given a wrong code, when the challenge is answered, then the code is asked for again with the reason (AF-01)', async () => {
    // Arrange
    const wrong = new ReauthenticationFailedError('code-wrong', SERVER_MESSAGES.closeCodeWrong);
    const { store, onClosed } = setup([() => Promise.resolve(CHALLENGE), () => Promise.reject(wrong)]);
    await store.getState().closeWithPassword('correct horse battery');

    // Act
    await store.getState().answerChallenge('000000');

    // Assert
    expect(store.getState().status).toEqual({
      state: 'challenge',
      methods: ['App', 'Email'],
      problem: { kind: 'reauthentication', reason: 'code-wrong', message: SERVER_MESSAGES.closeCodeWrong },
    });
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('given an expired challenge, when it is answered, then the password is asked for again', async () => {
    // Arrange
    const expired = new ReauthenticationFailedError('challenge-expired', SERVER_MESSAGES.closeChallengeExpired);
    const { store } = setup([() => Promise.resolve(CHALLENGE), () => Promise.reject(expired)]);
    await store.getState().closeWithPassword('correct horse battery');

    // Act
    await store.getState().answerChallenge('246810');

    // Assert
    expect(store.getState().status).toEqual({
      state: 'idle',
      problem: {
        kind: 'reauthentication',
        reason: 'challenge-expired',
        message: SERVER_MESSAGES.closeChallengeExpired,
      },
    });
  });

  it.each([
    [
      'a wrong password (AF-01)',
      new ReauthenticationFailedError('password-wrong', SERVER_MESSAGES.closePasswordWrong),
      { kind: 'reauthentication', reason: 'password-wrong', message: SERVER_MESSAGES.closePasswordWrong },
    ],
    ['an agent device', new AgentDeviceRefusedError(SERVER_MESSAGES.agentDeviceCannotClose), { kind: 'agent-device' }],
    ['an account whose email is not known yet', new AccountEmailUnknownError(), { kind: 'email-unknown' }],
    ['too many attempts', new TooManyAttemptsError(30), { kind: 'too-many-attempts', retryAfterSeconds: 30 }],
    ['Heimdall or the server unable to close it now (AF-03)', new RemoteUnavailableError(), { kind: 'unavailable' }],
    ['a session that has ended', new SessionEndedError(), { kind: 'not-signed-in' }],
    ['something unexpected', new Error('boom'), { kind: 'unavailable' }],
  ])(
    'given %s, when the account is closed, then nothing is deleted and the app says why',
    async (_, error, problem) => {
      // Arrange
      const { store, onClosed } = setup([() => Promise.reject(error)]);

      // Act
      await store.getState().closeWithPassword('correct horse battery');

      // Assert
      expect(store.getState().status).toEqual({ state: 'idle', problem });
      expect(onClosed).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['unreachable', offline],
    ['too slow', () => Promise.reject(new RemoteTimeoutError())],
  ])(
    'given the server %s, when the account is closed, then the app says closing needs a connection (AF-04)',
    async (_, answer) => {
      // Arrange
      const { store } = setup([answer]);

      // Act
      await store.getState().closeWithPassword('correct horse battery');

      // Assert
      expect(store.getState().status).toEqual({ state: 'idle', problem: { kind: 'offline' } });
    },
  );

  it('given no server, when the account is closed, then it says so and nothing is sent', async () => {
    // Arrange
    const { store } = setup([], { closeAccount: null });

    // Act
    await store.getState().closeWithPassword('correct horse battery');

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: { kind: 'no-server' } });
  });

  it('given a closure under way, when another is asked for, then only one is sent', async () => {
    // Arrange
    const { store, close } = setup();

    // Act
    await Promise.all([store.getState().closeWithPassword('a'), store.getState().closeWithPassword('a')]);

    // Assert
    expect(close).toHaveBeenCalledOnce();
  });

  it('given a closed account, when the notice is dismissed, then the store starts over', async () => {
    // Arrange
    const { store } = setup();
    await store.getState().closeWithPassword('correct horse battery');

    // Act
    store.getState().dismiss();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
  });
});

describe('createCloseAccountStore with Google', () => {
  function prompt(obtain: (nonce: string) => Promise<string> = () => Promise.resolve('google.id.token')) {
    const obtainIdToken = vi.fn(obtain);
    const identity: GoogleIdentity = { kind: 'prompt', obtainIdToken };
    return { identity, obtainIdToken };
  }

  it('given an installed app, when the User confirms with Google, then a new Google token bound to a new nonce closes the account', async () => {
    // Arrange
    const { identity, obtainIdToken } = prompt();
    const { store, close } = setup(undefined, { identity });
    store.getState().ask('google');

    // Act
    await store.getState().closeWithGoogle();

    // Assert
    const nonce = obtainIdToken.mock.calls[0]?.[0];
    expect(nonce).toMatch(/.{16,}/u);
    expect(close).toHaveBeenCalledExactlyOnceWith({ idToken: 'google.id.token', nonce });
    expect(store.getState().status).toEqual({ state: 'closed' });
  });

  it('given the User cancels Google, when confirming with it, then nothing is sent and nothing said (AF-02)', async () => {
    // Arrange
    const { identity } = prompt(() => Promise.reject(new GoogleSignInCancelledError()));
    const { store, close } = setup(undefined, { identity });

    // Act
    await store.getState().closeWithGoogle();

    // Assert
    expect(close).not.toHaveBeenCalled();
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
  });

  it("given Google's answer cannot be used, when confirming with it, then it says Google sign-in did not work", async () => {
    // Arrange
    const { identity } = prompt(() => Promise.reject(new GoogleSignInFailedError()));
    const { store } = setup(undefined, { identity });

    // Act
    await store.getState().closeWithGoogle();

    // Assert
    expect(store.getState().status).toEqual({
      state: 'idle',
      problem: { kind: 'reauthentication', reason: 'google-failed', message: SERVER_MESSAGES.closeGoogleFailed },
    });
  });

  it('given the web version, when the User confirms with Google, then the page goes to Google to come back to closing', async () => {
    // Arrange
    const begin = vi.fn<(attempt: Omit<GoogleAttempt, 'state'>) => void>();
    const identity: GoogleIdentity = { kind: 'redirect', begin, takeAttempt: () => null };
    const { store, close } = setup(undefined, { identity });

    // Act
    await store.getState().closeWithGoogle();

    // Assert
    expect(begin).toHaveBeenCalledExactlyOnceWith({
      nonce: expect.stringMatching(/.{16,}/u) as string,
      invitationCode: null,
      returnTo: CLOSE_ACCOUNT_PATH,
      purpose: 'close-account',
    });
    expect(store.getState().status).toEqual({ state: 'waiting-for-google' });
    expect(close).not.toHaveBeenCalled();
  });

  it("given the web version back from Google, when the token is handed over, then it closes the account with the attempt's nonce", async () => {
    // Arrange
    const { store, close } = setup();

    // Act
    await store.getState().completeGoogle({ idToken: 'google.id.token', nonce: 'the-nonce' });

    // Assert
    expect(close).toHaveBeenCalledExactlyOnceWith({ idToken: 'google.id.token', nonce: 'the-nonce' });
    expect(store.getState().status).toEqual({ state: 'closed' });
  });
});
