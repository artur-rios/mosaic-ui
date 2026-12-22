/* eslint-disable @typescript-eslint/prefer-promise-reject-errors -- a plugin or a command rejects with what it answers */
import {
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  GOOGLE_TOKEN_ENDPOINT,
  type FetchLike,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createDesktopGoogleIdentity } from './desktop-google-identity';
import type { Invoke } from './invoke';

const REDIRECT = 'http://127.0.0.1:53682/';

/** The command as Google would answer it: the code, with the state of the URL it was given. */
function authorizing(query: (state: string) => string = (state) => `state=${state}&code=4%2F0Abc`): Invoke {
  return vi.fn<Invoke>((_command, args) => {
    const url = new URL(String(args?.authorizationUrl));
    return Promise.resolve({ redirectUri: REDIRECT, query: query(url.searchParams.get('state') ?? '') });
  });
}

function setup(invoke: Invoke = authorizing()) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = (url, init) => {
    requests.push({ url, init });
    return Promise.resolve(Response.json({ id_token: 'google.id.token' }));
  };
  const identity = createDesktopGoogleIdentity({
    clientId: 'desktop.apps.googleusercontent.com',
    clientSecret: 'desktop-secret',
    invoke,
    fetch,
  });
  if (identity.kind !== 'prompt') {
    throw new Error('The desktop apps wait for the token.');
  }
  return { identity, invoke, requests };
}

describe('desktop Google identity', () => {
  it("given the person signs in to Google in the browser, when a token is obtained, then the code is exchanged with the attempt's verifier for the ID token", async () => {
    // Arrange
    const { identity, invoke, requests } = setup();

    // Act
    const token = await identity.obtainIdToken('the-nonce');

    // Assert
    expect(token).toBe('google.id.token');
    expect(invoke).toHaveBeenCalledWith('google_authorize', { authorizationUrl: expect.any(String) as string });
    const url = new URL(String(vi.mocked(invoke).mock.calls[0]?.[1]?.authorizationUrl));
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('client_id')).toBe('desktop.apps.googleusercontent.com');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('nonce')).toBe('the-nonce');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.has('redirect_uri')).toBe(false);
    expect(requests[0]?.url).toBe(GOOGLE_TOKEN_ENDPOINT);
    const form = new URLSearchParams(requests[0]?.init.body as string);
    expect(form.get('code')).toBe('4/0Abc');
    expect(form.get('redirect_uri')).toBe(REDIRECT);
    expect(form.get('client_secret')).toBe('desktop-secret');
    expect(form.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it('given each attempt, when tokens are obtained, then each has its own state', async () => {
    // Arrange
    const { identity, invoke } = setup();

    // Act
    await identity.obtainIdToken('first');
    await identity.obtainIdToken('second');

    // Assert
    const states = vi
      .mocked(invoke)
      .mock.calls.map(([, args]) => new URL(String(args?.authorizationUrl)).searchParams.get('state'));
    expect(new Set(states).size).toBe(2);
  });

  it('given the person said no to Google (AF-03), when a token is obtained, then it was cancelled', async () => {
    // Arrange
    const { identity, requests } = setup(authorizing((state) => `error=access_denied&state=${state}`));

    // Act
    const error = await identity.obtainIdToken('the-nonce').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInCancelledError);
    expect(requests).toEqual([]);
  });

  it('given the person never came back from the browser, when a token is obtained, then it was cancelled', async () => {
    // Arrange
    const { identity } = setup(vi.fn<Invoke>(() => Promise.reject('timed-out')));

    // Act
    const error = await identity.obtainIdToken('the-nonce').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInCancelledError);
  });

  it.each([
    ['the command failing', vi.fn<Invoke>(() => Promise.reject('failed'))],
    ['an answer of another shape', vi.fn<Invoke>(() => Promise.resolve({ query: 1 }))],
    ['a redirect for another attempt', authorizing(() => 'state=another&code=c')],
  ])('given %s, when a token is obtained, then the sign-in failed', async (_why, invoke) => {
    // Arrange
    const { identity } = setup(invoke);

    // Act
    const error = await identity.obtainIdToken('the-nonce').catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInFailedError);
  });
});
