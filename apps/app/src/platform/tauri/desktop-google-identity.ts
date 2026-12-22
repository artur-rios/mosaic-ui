import {
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  obtainGoogleIdTokenWithCode,
  type FetchLike,
  type LoopbackAuthorization,
} from '@mosaic/core';

import type { GoogleIdentity } from '../google-identity';
import type { Invoke } from './invoke';

export interface DesktopGoogleIdentityOptions {
  /** The desktop client's id and secret (VITE_GOOGLE_DESKTOP_CLIENT_ID, VITE_GOOGLE_DESKTOP_CLIENT_SECRET). */
  clientId: string;
  clientSecret: string;
  invoke: Invoke;
  /** The HTTP plugin's fetch, which reaches Google's token endpoint. */
  fetch: FetchLike;
}

function isAuthorization(value: unknown): value is LoopbackAuthorization {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { redirectUri, query } = value as Record<string, unknown>;
  return typeof redirectUri === 'string' && typeof query === 'string';
}

/**
 * Google Sign-In in the Windows and Linux apps (UC-03 step 1): Mosaic's `google_authorize` command (src-tauri) opens
 * Google's page in the system browser with a loopback redirect and answers the query Google redirects back with; the
 * code it holds is exchanged for the ID token, proven with PKCE (RFC 8252). The command answers a failure as a code:
 * `timed-out` when the person never came back, which reads as cancelled (AF-03).
 */
export function createDesktopGoogleIdentity({
  clientId,
  clientSecret,
  invoke,
  fetch,
}: DesktopGoogleIdentityOptions): GoogleIdentity {
  async function authorize(authorizationUrl: string): Promise<LoopbackAuthorization> {
    let authorization: unknown;
    try {
      authorization = await invoke('google_authorize', { authorizationUrl });
    } catch (error) {
      throw error === 'timed-out' ? new GoogleSignInCancelledError() : new GoogleSignInFailedError();
    }
    if (!isAuthorization(authorization)) {
      throw new GoogleSignInFailedError();
    }
    return authorization;
  }

  return {
    kind: 'prompt',
    obtainIdToken: (nonce) => obtainGoogleIdTokenWithCode({ clientId, clientSecret, nonce, fetch, authorize }),
  };
}
