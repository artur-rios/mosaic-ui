import {
  GoogleEmailHasPasswordError,
  GoogleEmailUnverifiedError,
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  InviteOnlyError,
  RemoteUnavailableError,
  TooManyAttemptsError,
  type DeviceSession,
  type GoogleSignIn,
  type SignedIn,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import type { GoogleAttempt, GoogleIdentity } from '../platform/google-identity';
import { createGoogleSignInStore, type GoogleSignInStoreOptions } from './google-sign-in-store';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const keys = { encryptionPublicKey: new Uint8Array(32).fill(1), signingPublicKey: new Uint8Array(32).fill(2) };

const SIGNED_IN: SignedIn = { kind: 'signed-in', session, hasVault: true };

function promptIdentity(obtain: (nonce: string) => Promise<string> = () => Promise.resolve('google.id.token')) {
  const obtainIdToken = vi.fn(obtain);
  const identity: GoogleIdentity = { kind: 'prompt', obtainIdToken };
  return { identity, obtainIdToken };
}

function redirectIdentity(attempt: GoogleAttempt | null = null) {
  let waiting = attempt;
  const begin = vi.fn<(attempt: Omit<GoogleAttempt, 'state'>) => void>((started) => {
    waiting = { ...started, state: 'the-state' };
  });
  const identity: GoogleIdentity = {
    kind: 'redirect',
    begin,
    takeAttempt: () => {
      const taken = waiting;
      waiting = null;
      return taken;
    },
  };
  return { identity, begin };
}

function setup(
  overrides: Partial<GoogleSignInStoreOptions> = {},
  answer: () => Promise<SignedIn> = () => Promise.resolve(SIGNED_IN),
) {
  const signInWithGoogle = vi.fn<(signIn: GoogleSignIn) => Promise<SignedIn>>(answer);
  const saveSession = vi.fn<(session: DeviceSession) => Promise<void>>(() => Promise.resolve());
  const { identity, obtainIdToken } = promptIdentity();
  const store = createGoogleSignInStore({
    identity,
    accounts: () => ({ signInWithGoogle }),
    deviceKeys: () => Promise.resolve(keys),
    saveSession,
    device: { name: 'Mosaic on Linux', platform: 'Linux' },
    ...overrides,
  });
  return { store, signInWithGoogle, saveSession, obtainIdToken };
}

describe('Google sign-in store: availability', () => {
  it('given no Google identity or no server, when made, then Google sign-in is unavailable', () => {
    // Act
    const noIdentity = setup({ identity: null }).store.getState().status;
    const noServer = setup({ accounts: null }).store.getState().status;

    // Assert
    expect(noIdentity).toEqual({ state: 'unavailable' });
    expect(noServer).toEqual({ state: 'unavailable' });
  });

  it('given both, when made, then it waits for the person to choose Google', () => {
    // Act
    const { status } = setup().store.getState();

    // Assert
    expect(status).toEqual({ state: 'idle', problem: null });
  });
});

describe('Google sign-in store: the installed apps', () => {
  it("given the person signs in to Google, when started, then the device signs in with the token, the attempt's nonce and its keys, and the session is kept (steps 1–6)", async () => {
    // Arrange
    const { store, signInWithGoogle, saveSession, obtainIdToken } = setup();

    // Act
    await store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(store.getState().status).toEqual({ state: 'signed-in', hasVault: true });
    const nonce = obtainIdToken.mock.calls[0]?.[0];
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(signInWithGoogle).toHaveBeenCalledWith({
      idToken: 'google.id.token',
      nonce,
      invitationCode: null,
      device: {
        name: 'Mosaic on Linux',
        platform: 'Linux',
        client: 'App',
        encryptionPublicKey: keys.encryptionPublicKey,
        signingPublicKey: keys.signingPublicKey,
      },
    });
    expect(saveSession).toHaveBeenCalledWith(session);
  });

  it('given an invitation, when started, then its code goes with the token (step 2)', async () => {
    // Arrange
    const { store, signInWithGoogle } = setup();

    // Act
    await store.getState().start({ invitationCode: 'ABCD-EFGH', returnTo: '/invitation?code=ABCD-EFGH' });

    // Assert
    expect(signInWithGoogle.mock.calls[0]?.[0].invitationCode).toBe('ABCD-EFGH');
  });

  it('given the person is with Google, when started, then the status says the app is waiting', () => {
    // Arrange
    const { store } = setup({ identity: promptIdentity(() => new Promise(() => undefined)).identity });

    // Act
    void store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(store.getState().status).toEqual({ state: 'waiting' });
  });

  it('given a retry, when started again, then Google is asked for a new token with a new nonce (FR-GO-21)', async () => {
    // Arrange
    const { store, obtainIdToken } = setup({}, () => Promise.reject(new GoogleSignInFailedError()));
    await store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Act
    await store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(obtainIdToken).toHaveBeenCalledTimes(2);
    expect(obtainIdToken.mock.calls[0]?.[0]).not.toBe(obtainIdToken.mock.calls[1]?.[0]);
  });

  it('given the person cancelled with Google (AF-03), when started, then it goes back with no problem and nothing is sent', async () => {
    // Arrange
    const { store, signInWithGoogle } = setup({
      identity: promptIdentity(() => Promise.reject(new GoogleSignInCancelledError())).identity,
    });

    // Act
    await store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('given the person cancels in the app while Google is open, when Google answers later, then the answer is ignored', async () => {
    // Arrange
    let answer: (token: string) => void = () => undefined;
    const { identity } = promptIdentity(() => new Promise<string>((resolve) => (answer = resolve)));
    const { store, signInWithGoogle } = setup({ identity });
    const started = store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Act
    store.getState().cancel();
    answer('google.id.token');
    await started;

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it.each<[string, Error, object]>([
    ['Google could not be used', new GoogleSignInFailedError(), { kind: 'try-again' }],
    ['an invite-only scope without a usable code (AF-01)', new InviteOnlyError(), { kind: 'invite-only' }],
    ['an email that has a password account', new GoogleEmailHasPasswordError(), { kind: 'email-has-password' }],
    ['an unverified Google email', new GoogleEmailUnverifiedError(), { kind: 'email-unverified' }],
    ['too many attempts', new TooManyAttemptsError(42), { kind: 'too-many-attempts', retryAfterSeconds: 42 }],
    ['the server or Heimdall unavailable (AF-02)', new RemoteUnavailableError(), { kind: 'unavailable' }],
  ])('given %s, when signed in, then the problem is said and nothing is kept', async (_why, error, problem) => {
    // Arrange
    const { store, saveSession } = setup({}, () => Promise.reject(error));

    // Act
    await store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem });
    expect(saveSession).not.toHaveBeenCalled();
  });

  it('given Google out of reach, when started, then sign-in is unavailable', async () => {
    // Arrange
    const { store } = setup({
      identity: promptIdentity(() => Promise.reject(new RemoteUnavailableError())).identity,
    });

    // Act
    await store.getState().start({ invitationCode: null, returnTo: '/sign-in' });

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: { kind: 'unavailable' } });
  });
});

describe('Google sign-in store: the web version', () => {
  it("given the web version, when started, then the attempt's nonce, code and return route go with the redirect", async () => {
    // Arrange
    const { identity, begin } = redirectIdentity();
    const { store } = setup({ identity });

    // Act
    await store.getState().start({ invitationCode: 'ABCD-EFGH', returnTo: '/invitation?code=ABCD-EFGH' });

    // Assert
    expect(begin).toHaveBeenCalledWith({
      nonce: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/u) as string,
      invitationCode: 'ABCD-EFGH',
      returnTo: '/invitation?code=ABCD-EFGH',
    });
    expect(store.getState().status).toEqual({ state: 'waiting' });
  });

  it("given Google's redirect back, when completed, then the device signs in with the token and the attempt's nonce and code", async () => {
    // Arrange
    const { identity } = redirectIdentity({
      nonce: 'the-nonce',
      state: 'the-state',
      invitationCode: 'ABCD-EFGH',
      returnTo: '/invitation?code=ABCD-EFGH',
    });
    const { store, signInWithGoogle, saveSession } = setup({ identity });

    // Act
    const returnTo = await store.getState().complete('#state=the-state&id_token=google.id.token');

    // Assert
    expect(returnTo).toBe('/invitation?code=ABCD-EFGH');
    expect(store.getState().status).toEqual({ state: 'signed-in', hasVault: true });
    expect(signInWithGoogle.mock.calls[0]?.[0]).toMatchObject({
      idToken: 'google.id.token',
      nonce: 'the-nonce',
      invitationCode: 'ABCD-EFGH',
    });
    expect(saveSession).toHaveBeenCalledWith(session);
  });

  it("given Google's redirect back for closing the account, when completed, then the token goes to the closure and no device signs in (UC-08)", async () => {
    // Arrange
    const { identity } = redirectIdentity({
      nonce: 'the-nonce',
      state: 'the-state',
      invitationCode: null,
      returnTo: '/account/close',
      purpose: 'close-account',
    });
    const closeAccount = vi.fn<(answer: { idToken: string; nonce: string }) => Promise<void>>(() => Promise.resolve());
    const { store, signInWithGoogle, saveSession } = setup({ identity, closeAccount });

    // Act
    const returnTo = await store.getState().complete('#state=the-state&id_token=google.id.token');

    // Assert
    expect(returnTo).toBe('/account/close');
    expect(closeAccount).toHaveBeenCalledExactlyOnceWith({ idToken: 'google.id.token', nonce: 'the-nonce' });
    expect(signInWithGoogle).not.toHaveBeenCalled();
    expect(saveSession).not.toHaveBeenCalled();
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
  });

  it("given Google's redirect back for closing the account with no token, when completed, then nothing is sent and it goes back to closing", async () => {
    // Arrange
    const { identity } = redirectIdentity({
      nonce: 'n',
      state: 'the-state',
      invitationCode: null,
      returnTo: '/account/close',
      purpose: 'close-account',
    });
    const closeAccount = vi.fn<(answer: { idToken: string; nonce: string }) => Promise<void>>(() => Promise.resolve());
    const { store } = setup({ identity, closeAccount });

    // Act
    const returnTo = await store.getState().complete('#error=access_denied&state=the-state');

    // Assert
    expect(returnTo).toBe('/account/close');
    expect(closeAccount).not.toHaveBeenCalled();
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
  });

  it('given the person said no to Google (AF-03), when completed, then it goes back where it began with no problem', async () => {
    // Arrange
    const { identity } = redirectIdentity({
      nonce: 'n',
      state: 'the-state',
      invitationCode: null,
      returnTo: '/sign-in',
    });
    const { store, signInWithGoogle } = setup({ identity });

    // Act
    const returnTo = await store.getState().complete('#error=access_denied&state=the-state');

    // Assert
    expect(returnTo).toBe('/sign-in');
    expect(store.getState().status).toEqual({ state: 'idle', problem: null });
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('given a redirect for another attempt, when completed, then the sign-in failed and nothing is sent', async () => {
    // Arrange
    const { identity } = redirectIdentity({
      nonce: 'n',
      state: 'the-state',
      invitationCode: null,
      returnTo: '/sign-in',
    });
    const { store, signInWithGoogle } = setup({ identity });

    // Act
    await store.getState().complete('#state=another&id_token=google.id.token');

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle', problem: { kind: 'try-again' } });
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });

  it('given no attempt waiting, as when the page is reloaded, when completed, then the sign-in failed and goes to the sign-in screen', async () => {
    // Arrange
    const { store, signInWithGoogle } = setup({ identity: redirectIdentity().identity });

    // Act
    const returnTo = await store.getState().complete('#state=the-state&id_token=google.id.token');

    // Assert
    expect(returnTo).toBe('/sign-in');
    expect(store.getState().status).toEqual({ state: 'idle', problem: { kind: 'try-again' } });
    expect(signInWithGoogle).not.toHaveBeenCalled();
  });
});
