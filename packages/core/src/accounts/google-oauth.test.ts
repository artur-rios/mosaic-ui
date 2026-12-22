import { describe, expect, it } from 'vitest';

import { RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import type { FetchLike } from '../remotes/server/server-client';
import { GoogleSignInCancelledError, GoogleSignInFailedError } from './errors';
import {
  exchangeGoogleCode,
  GOOGLE_AUTHORIZATION_ENDPOINT,
  GOOGLE_TOKEN_ENDPOINT,
  googleCodeRequestUrl,
  googleIdTokenRequestUrl,
  obtainGoogleIdTokenWithCode,
  pkceChallenge,
  randomToken,
  readCodeAnswer,
  readIdTokenAnswer,
} from './google-oauth';

const request = { clientId: 'client.apps.googleusercontent.com', nonce: 'the-nonce', state: 'the-state' };

describe('randomToken', () => {
  it('given two calls, when made, then each is 43 URL-safe characters and they differ', () => {
    // Act
    const first = randomToken();
    const second = randomToken();

    // Assert
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(first).not.toBe(second);
  });
});

describe('pkceChallenge', () => {
  it("given RFC 7636's example verifier, when hashed, then is its S256 challenge", async () => {
    // Act
    const challenge = await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk');

    // Assert
    expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('googleIdTokenRequestUrl', () => {
  it('given a web client, when made, then asks Google for an ID token in the fragment, bound to the nonce and state', () => {
    // Act
    const url = new URL(
      googleIdTokenRequestUrl({ ...request, redirectUri: 'https://mosaic.example.net/sign-in/google' }),
    );

    // Assert
    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTHORIZATION_ENDPOINT);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client.apps.googleusercontent.com',
      redirect_uri: 'https://mosaic.example.net/sign-in/google',
      response_type: 'id_token',
      scope: 'openid email profile',
      nonce: 'the-nonce',
      state: 'the-state',
      prompt: 'select_account',
    });
  });
});

describe('googleCodeRequestUrl', () => {
  it('given a desktop client, when made, then asks Google for a code with the PKCE challenge, nonce and state', () => {
    // Act
    const url = new URL(
      googleCodeRequestUrl({ ...request, codeChallenge: 'the-challenge', redirectUri: 'http://127.0.0.1:5000/' }),
    );

    // Assert
    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTHORIZATION_ENDPOINT);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client.apps.googleusercontent.com',
      redirect_uri: 'http://127.0.0.1:5000/',
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge: 'the-challenge',
      code_challenge_method: 'S256',
      nonce: 'the-nonce',
      state: 'the-state',
      prompt: 'select_account',
    });
  });

  it('given no redirect address, when made, then leaves it for the loopback listener to add', () => {
    // Act
    const url = new URL(googleCodeRequestUrl({ ...request, codeChallenge: 'the-challenge' }));

    // Assert
    expect(url.searchParams.has('redirect_uri')).toBe(false);
  });
});

describe('readIdTokenAnswer', () => {
  it('given the fragment Google redirected back with, when read, then answers the ID token', () => {
    // Act
    const token = readIdTokenAnswer('#state=the-state&id_token=a.b.c&authuser=0', 'the-state');

    // Assert
    expect(token).toBe('a.b.c');
  });

  it('given the person said no to Google (AF-03), when read, then the sign-in was cancelled', () => {
    // Act
    const read = () => readIdTokenAnswer('#error=access_denied&state=the-state', 'the-state');

    // Assert
    expect(read).toThrow(GoogleSignInCancelledError);
  });

  it.each([
    ['another state', '#state=another&id_token=a.b.c'],
    ['no state', '#id_token=a.b.c'],
    ['no token', '#state=the-state'],
    ['an error of Google', '#error=server_error&state=the-state'],
    ['nothing', ''],
  ])('given %s, when read, then the sign-in failed', (_why, fragment) => {
    // Act
    const read = () => readIdTokenAnswer(fragment, 'the-state');

    // Assert
    expect(read).toThrow(GoogleSignInFailedError);
  });
});

describe('readCodeAnswer', () => {
  it('given the query Google redirected back with, when read, then answers the code', () => {
    // Act
    const code = readCodeAnswer('?state=the-state&code=4%2F0Abc&scope=openid', 'the-state');

    // Assert
    expect(code).toBe('4/0Abc');
  });

  it('given the person said no to Google (AF-03), when read, then the sign-in was cancelled', () => {
    // Act
    const read = () => readCodeAnswer('error=access_denied&state=the-state', 'the-state');

    // Assert
    expect(read).toThrow(GoogleSignInCancelledError);
  });

  it.each([
    ['another state', 'state=another&code=c'],
    ['no code', 'state=the-state'],
    ['an error of Google', 'error=invalid_request&state=the-state'],
  ])('given %s, when read, then the sign-in failed', (_why, query) => {
    // Act
    const read = () => readCodeAnswer(query, 'the-state');

    // Assert
    expect(read).toThrow(GoogleSignInFailedError);
  });
});

describe('exchangeGoogleCode', () => {
  const exchange = {
    clientId: 'desktop.apps.googleusercontent.com',
    clientSecret: 'desktop-client-secret',
    code: '4/0Abc',
    codeVerifier: 'the-verifier',
    redirectUri: 'http://127.0.0.1:5000/',
  };

  function google(answer: () => Promise<Response>) {
    const requests: { url: string; init: RequestInit }[] = [];
    const fetch: FetchLike = (url, init) => {
      requests.push({ url, init });
      return answer();
    };
    return { fetch, requests };
  }

  it("given Google's answer, when the code is exchanged, then posts it with the verifier and answers the ID token", async () => {
    // Arrange
    const { fetch, requests } = google(() =>
      Promise.resolve(Response.json({ access_token: 'access', id_token: 'a.b.c', token_type: 'Bearer' })),
    );

    // Act
    const token = await exchangeGoogleCode(fetch, exchange);

    // Assert
    expect(token).toBe('a.b.c');
    expect(requests[0]?.url).toBe(GOOGLE_TOKEN_ENDPOINT);
    expect(requests[0]?.init.method).toBe('POST');
    expect(new Headers(requests[0]?.init.headers).get('Content-Type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(requests[0]?.init.body as string))).toEqual({
      grant_type: 'authorization_code',
      code: '4/0Abc',
      code_verifier: 'the-verifier',
      client_id: 'desktop.apps.googleusercontent.com',
      client_secret: 'desktop-client-secret',
      redirect_uri: 'http://127.0.0.1:5000/',
    });
  });

  it.each([
    ['a refusal', () => Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }))],
    ['an answer without an ID token', () => Promise.resolve(Response.json({ access_token: 'access' }))],
    ['an answer that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
  ])('given %s, when the code is exchanged, then the sign-in failed', async (_why, answer) => {
    // Arrange
    const { fetch } = google(answer);

    // Act
    const error = await exchangeGoogleCode(fetch, exchange).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(GoogleSignInFailedError);
  });

  it('given Google out of reach, when the code is exchanged, then it is unavailable', async () => {
    // Arrange
    const { fetch } = google(() => Promise.reject(new TypeError('fetch failed')));

    // Act
    const error = await exchangeGoogleCode(fetch, exchange).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteUnavailableError);
  });

  it('given Google too slow, when the code is exchanged, then it timed out', async () => {
    // Arrange
    const { fetch } = google(() => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError')));

    // Act
    const error = await exchangeGoogleCode(fetch, exchange).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(RemoteTimeoutError);
  });
});

describe('obtainGoogleIdTokenWithCode', () => {
  it("given the person signs in to Google, when a token is obtained, then the code from the redirect is exchanged with the attempt's verifier", async () => {
    // Arrange
    const urls: URL[] = [];
    const forms: URLSearchParams[] = [];
    const fetch: FetchLike = (_url, init) => {
      forms.push(new URLSearchParams(init.body as string));
      return Promise.resolve(Response.json({ id_token: 'a.b.c' }));
    };

    // Act
    const token = await obtainGoogleIdTokenWithCode({
      clientId: 'desktop.apps.googleusercontent.com',
      clientSecret: 'desktop-client-secret',
      nonce: 'the-nonce',
      fetch,
      authorize: (authorizationUrl) => {
        const url = new URL(authorizationUrl);
        urls.push(url);
        return Promise.resolve({
          redirectUri: 'http://127.0.0.1:5000/',
          query: `state=${url.searchParams.get('state') ?? ''}&code=4%2F0Abc`,
        });
      },
    });

    // Assert
    expect(token).toBe('a.b.c');
    expect(urls[0]?.searchParams.get('nonce')).toBe('the-nonce');
    expect(urls[0]?.searchParams.has('redirect_uri')).toBe(false);
    const verifier = forms[0]?.get('code_verifier') ?? '';
    expect(urls[0]?.searchParams.get('code_challenge')).toBe(await pkceChallenge(verifier));
    expect(forms[0]?.get('redirect_uri')).toBe('http://127.0.0.1:5000/');
    expect(forms[0]?.get('code')).toBe('4/0Abc');
  });
});
