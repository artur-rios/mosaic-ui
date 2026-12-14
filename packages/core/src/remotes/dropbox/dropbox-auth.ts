import { DropboxAuth, DropboxResponseError } from 'dropbox';

import { pkceChallenge, randomToken } from '../../accounts/google-oauth';
import { MosaicError } from '../../errors';
import { systemClock, type Clock } from '../../platform/clock';
import { RemoteUnavailableError } from '../errors';
import type { FetchLike } from '../server/server-client';
import { DROPBOX_SCOPES, type DropboxClient, type DropboxTokens, type DropboxTokenStore } from './dropbox-client';

// Connecting Dropbox (UC-57 step 1, FR-RM-03): OAuth 2.0 with PKCE (S256) and no secret, asking for the app folder's
// files and the account's space only (the app's permission type in Dropbox's console is App folder), with offline access,
// so Dropbox answers a refresh token beside the access token. Each client sends the person to Dropbox's page its own way:
//
//   the web version   redirects the page there and back to /dropbox/callback (DROPBOX_CALLBACK_PATH)
//   the installed apps open it in the system browser, which Dropbox redirects to the loopback address
//                     DROPBOX_LOOPBACK_REDIRECT, where the app's Rust backend listens (Dropbox matches a redirect address
//                     exactly, its port included, so the port is fixed and registered)
//   the CLI           prints it without a redirect address: Dropbox shows the code, which the person pastes
//
// The code is exchanged here for the tokens, which the device keeps in its secure storage only. Disconnecting revokes
// them at Dropbox when it can, and removes them from the device in any case (AF-04, FR-RM-07).

/** Dropbox's consent page. */
export const DROPBOX_AUTHORIZE_URL = 'https://www.dropbox.com/oauth2/authorize';

/** The web version's route Dropbox redirects back to, with the code and the state in the query. */
export const DROPBOX_CALLBACK_PATH = '/dropbox/callback';

/** The loopback port the installed apps listen on for Dropbox's redirect, registered in Dropbox's console. */
export const DROPBOX_LOOPBACK_PORT = 53917;

/** The installed apps' redirect address (RFC 8252 §7.3: the IP literal). */
export const DROPBOX_LOOPBACK_REDIRECT = `http://127.0.0.1:${DROPBOX_LOOPBACK_PORT}/`;

/** The build names no Dropbox app key (VITE_DROPBOX_APP_KEY): Dropbox is offered as not configured in it. */
export class DropboxNotConfiguredError extends MosaicError {
  constructor() {
    super('dropbox-not-configured', 'This build of Mosaic has no Dropbox app key: Dropbox is not configured in it.');
  }
}

/** The person cancelled, closed Dropbox's page, or never came back (UC-57 step 1). */
export class DropboxSignInCancelledError extends MosaicError {
  constructor() {
    super('dropbox-sign-in-cancelled', 'Connecting Dropbox was cancelled.');
  }
}

/** Dropbox's answer could not be used: a code refused or expired, or an answer to another attempt. */
export class DropboxSignInFailedError extends MosaicError {
  constructor(options?: ErrorOptions) {
    super('dropbox-sign-in-failed', 'Dropbox did not accept the sign-in: try connecting again.', options);
  }
}

/** The installed app could not listen for Dropbox's answer on its port: another program holds it. */
export class DropboxPortTakenError extends MosaicError {
  constructor() {
    super(
      'dropbox-port-taken',
      `Mosaic could not listen for Dropbox's answer on 127.0.0.1:${DROPBOX_LOOPBACK_PORT}: another program uses that port. Close it, then connect Dropbox again.`,
    );
  }
}

/** One sign-in under way: what proves the code is this attempt's, kept until Dropbox answers (the web: across its redirect). */
export interface DropboxAttempt {
  /** The PKCE code verifier. */
  verifier: string;
  /** Ties Dropbox's redirect to this attempt; null for the CLI, which Dropbox never redirects. */
  state: string | null;
  /** The redirect address Dropbox was given, which the exchange names again; null for the CLI. */
  redirectUri: string | null;
}

/** Dropbox's consent page for a new attempt, and the attempt to keep until it answers. */
export async function beginDropboxSignIn({
  appKey,
  redirectUri,
}: {
  appKey: string;
  redirectUri: string | null;
}): Promise<{ url: string; attempt: DropboxAttempt }> {
  const verifier = randomToken();
  const state = redirectUri === null ? null : randomToken();
  const url = new URL(DROPBOX_AUTHORIZE_URL);
  url.searchParams.set('client_id', appKey);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('token_access_type', 'offline');
  url.searchParams.set('scope', DROPBOX_SCOPES.join(' '));
  url.searchParams.set('code_challenge', await pkceChallenge(verifier));
  url.searchParams.set('code_challenge_method', 'S256');
  if (redirectUri !== null && state !== null) {
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
  }
  return { url: url.toString(), attempt: { verifier, state, redirectUri } };
}

/**
 * The code of Dropbox's redirect, its query given (without `?`): checked against the attempt's state.
 * DropboxSignInCancelledError when the person denied access, DropboxSignInFailedError for anything else.
 */
export function dropboxCodeOf(query: string, attempt: DropboxAttempt): string {
  const params = new URLSearchParams(query);
  if (params.get('error') === 'access_denied') {
    throw new DropboxSignInCancelledError();
  }
  const code = params.get('code');
  if (code === null || code === '' || params.get('state') !== attempt.state) {
    throw new DropboxSignInFailedError();
  }
  return code;
}

/** Exchanges the code for the tokens (PKCE: the verifier proves it), and keeps them in secure storage. */
export async function finishDropboxSignIn({
  appKey,
  fetch,
  attempt,
  code,
  tokens,
  clock = systemClock,
}: {
  appKey: string;
  fetch: FetchLike;
  attempt: DropboxAttempt;
  code: string;
  tokens: DropboxTokenStore;
  clock?: Clock;
}): Promise<DropboxTokens> {
  const auth = new DropboxAuth({ clientId: appKey, fetch });
  auth.setCodeVerifier(attempt.verifier);
  let result: unknown;
  try {
    ({ result } = await auth.getAccessTokenFromCode(
      // The SDK leaves the redirect address out when there is none, as the CLI's attempt has.
      attempt.redirectUri ?? (undefined as unknown as string),
      code.trim(),
    ));
  } catch (error) {
    if (error instanceof DropboxResponseError && error.status < 500) {
      throw new DropboxSignInFailedError({ cause: error });
    }
    throw new RemoteUnavailableError({ cause: error });
  }
  const { access_token, expires_in, refresh_token, account_id } = (result ?? {}) as Record<string, unknown>;
  if (
    typeof access_token !== 'string' ||
    typeof expires_in !== 'number' ||
    typeof refresh_token !== 'string' ||
    typeof account_id !== 'string'
  ) {
    throw new DropboxSignInFailedError();
  }
  const kept: DropboxTokens = {
    accessToken: access_token,
    expiresAt: clock.now().getTime() + expires_in * 1000,
    refreshToken: refresh_token,
    accountId: account_id,
  };
  await tokens.save(kept);
  return kept;
}

/**
 * Disconnects Dropbox (AF-04, FR-RM-07): revokes the tokens at Dropbox when it answers, and removes them from the device
 * in any case. Answers whether Dropbox revoked them.
 */
export async function disconnectDropbox(client: DropboxClient, tokens: DropboxTokenStore): Promise<boolean> {
  let revoked = false;
  try {
    await client.call((dropbox) => dropbox.authTokenRevoke());
    revoked = true;
  } catch {
    // Offline, or the tokens were refused already: they go from the device all the same.
  }
  await tokens.clear();
  client.forget();
  return revoked;
}
