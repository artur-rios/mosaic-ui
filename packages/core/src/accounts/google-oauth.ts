import { RemoteTimeoutError, RemoteUnavailableError } from '../remotes/errors';
import type { FetchLike } from '../remotes/server/server-client';
import { GoogleSignInCancelledError, GoogleSignInFailedError } from './errors';

// How the apps and the CLI obtain a Google ID token for UC-03 without loading any of Google's code (NFR-19): Google's
// OAuth 2.0 endpoints, reached by the browser and by Mosaic's own requests. The web version asks for the ID token
// itself, in the fragment of its redirect (OpenID Connect's implicit flow, bound to a nonce); the installed desktop
// apps and the CLI ask for an authorization code through a loopback redirect, proven with PKCE, and exchange it for
// the ID token. Every value here is for one attempt only: the server accepts each Google token once.

export const GOOGLE_AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';

/** Who the person is, and nothing else: the server needs the ID token's subject and verified email. */
const SCOPES = 'openid email profile';

/** How long Google may take to exchange a code. */
const EXCHANGE_TIMEOUT_MS = 30_000;

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

/** 32 random bytes, base64url-encoded (43 characters): a nonce, a state, or a PKCE code verifier. */
export function randomToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** The PKCE code challenge of a verifier (RFC 7636, S256). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** What every request to Google names: Mosaic's client, the nonce the ID token will carry, and the state to check. */
export interface GoogleRequest {
  clientId: string;
  nonce: string;
  state: string;
}

function authorizationUrl(parameters: Record<string, string>): string {
  const url = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
  for (const [name, value] of Object.entries(parameters)) {
    url.searchParams.set(name, value);
  }
  // Lets a person with several Google accounts choose, rather than signing in the one the browser last used.
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

/** The web version's request: the ID token itself, in the fragment of the redirect back to `redirectUri`. */
export function googleIdTokenRequestUrl({
  clientId,
  nonce,
  state,
  redirectUri,
}: GoogleRequest & { redirectUri: string }) {
  return authorizationUrl({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'id_token',
    scope: SCOPES,
    nonce,
    state,
  });
}

/**
 * The installed apps' and the CLI's request: an authorization code, proven with the PKCE challenge, sent to the
 * loopback address `redirectUri`. Without it, the loopback listener adds its own address.
 */
export function googleCodeRequestUrl({
  clientId,
  nonce,
  state,
  codeChallenge,
  redirectUri,
}: GoogleRequest & { codeChallenge: string; redirectUri?: string }): string {
  return authorizationUrl({
    client_id: clientId,
    ...(redirectUri === undefined ? {} : { redirect_uri: redirectUri }),
    response_type: 'code',
    scope: SCOPES,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    nonce,
    state,
  });
}

/** The value Google answered under `name`, once the answer is known to be for this attempt and not an error. */
function readAnswer(parameters: URLSearchParams, state: string, name: string): string {
  const error = parameters.get('error');
  if (error === 'access_denied') {
    throw new GoogleSignInCancelledError();
  }
  const value = parameters.get(name);
  if (error !== null || parameters.get('state') !== state || value === null || value === '') {
    throw new GoogleSignInFailedError();
  }
  return value;
}

/**
 * The ID token in the fragment Google redirected the web version back with, when its state is this attempt's.
 * Throws GoogleSignInCancelledError when the person said no (UC-03 AF-03), GoogleSignInFailedError otherwise.
 */
export function readIdTokenAnswer(fragment: string, state: string): string {
  return readAnswer(new URLSearchParams(fragment.replace(/^#/u, '')), state, 'id_token');
}

/** The authorization code in the query Google redirected to the loopback address with; throws as readIdTokenAnswer. */
export function readCodeAnswer(query: string, state: string): string {
  return readAnswer(new URLSearchParams(query.replace(/^\?/u, '')), state, 'code');
}

export interface GoogleCodeExchange {
  clientId: string;
  /** The desktop client's secret, which Google issues to installed apps without treating it as a secret. */
  clientSecret: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
}

/**
 * Exchanges an authorization code for the ID token at Google's token endpoint. Google out of reach is
 * RemoteUnavailableError (or RemoteTimeoutError); any refusal or unusable answer is GoogleSignInFailedError. Neither
 * the code nor the answer is ever logged or kept.
 */
export async function exchangeGoogleCode(fetch: FetchLike, exchange: GoogleCodeExchange): Promise<string> {
  let response: Response;
  try {
    response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: exchange.code,
        code_verifier: exchange.codeVerifier,
        client_id: exchange.clientId,
        client_secret: exchange.clientSecret,
        redirect_uri: exchange.redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
    });
  } catch (error) {
    throw error instanceof DOMException && error.name === 'TimeoutError'
      ? new RemoteTimeoutError({ cause: error })
      : new RemoteUnavailableError({ cause: error });
  }
  let answer: unknown;
  try {
    answer = await response.json();
  } catch (error) {
    throw new GoogleSignInFailedError({ cause: error });
  }
  const idToken = (answer as { id_token?: unknown } | null)?.id_token;
  if (!response.ok || typeof idToken !== 'string' || idToken === '') {
    throw new GoogleSignInFailedError();
  }
  return idToken;
}

/** What Google redirected the loopback address with, and that address. */
export interface LoopbackAuthorization {
  redirectUri: string;
  /** The redirect's query: the code and the state, or Google's error. */
  query: string;
}

export interface CodeSignIn {
  /** The desktop client's id and secret. */
  clientId: string;
  clientSecret: string;
  /** The attempt's nonce, which the ID token carries. */
  nonce: string;
  /** Reaches Google's token endpoint. */
  fetch: FetchLike;
  /**
   * Sends the person to `authorizationUrl` with a loopback redirect added, and answers what Google redirected it
   * with. Throws GoogleSignInCancelledError when the person never came back.
   */
  authorize: (authorizationUrl: string) => Promise<LoopbackAuthorization>;
}

/**
 * The installed desktop apps' and the CLI's way to a Google ID token (RFC 8252): an authorization code through a
 * loopback redirect, for this attempt's state and PKCE verifier, exchanged for the ID token. Throws as
 * readCodeAnswer and exchangeGoogleCode do.
 */
export async function obtainGoogleIdTokenWithCode({
  clientId,
  clientSecret,
  nonce,
  fetch,
  authorize,
}: CodeSignIn): Promise<string> {
  const state = randomToken();
  const codeVerifier = randomToken();
  const authorization = await authorize(
    googleCodeRequestUrl({ clientId, nonce, state, codeChallenge: await pkceChallenge(codeVerifier) }),
  );
  const code = readCodeAnswer(authorization.query, state);
  return exchangeGoogleCode(fetch, {
    clientId,
    clientSecret,
    code,
    codeVerifier,
    redirectUri: authorization.redirectUri,
  });
}
