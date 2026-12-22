import { GoogleSignInCancelledError, GoogleSignInFailedError } from '@mosaic/core';

import type { GoogleIdentity } from '../google-identity';
import type { Invoke } from './invoke';

/** A Kotlin plugin's `invoke.reject(message, code)`, as the page receives it: its code alone is read. */
function codeOf(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

/**
 * Google Sign-In in the Android app (UC-03 step 1): Mosaic's Kotlin plugin (src-tauri/plugins/mosaic-google) shows
 * Credential Manager's Google account sheet and answers the ID token, issued for the web client (the server client
 * whose tokens the server's Heimdall accepts) and bound to the attempt's nonce. It rejects with the code `cancelled`
 * when the person closed the sheet (AF-03).
 */
export function createAndroidGoogleIdentity({
  webClientId,
  invoke,
}: {
  webClientId: string;
  invoke: Invoke;
}): GoogleIdentity {
  return {
    kind: 'prompt',
    async obtainIdToken(nonce) {
      let answer: unknown;
      try {
        answer = await invoke('plugin:mosaic-google|sign_in', { serverClientId: webClientId, nonce });
      } catch (error) {
        throw codeOf(error) === 'cancelled' ? new GoogleSignInCancelledError() : new GoogleSignInFailedError();
      }
      const idToken = (answer as { idToken?: unknown } | null)?.idToken;
      if (typeof idToken !== 'string' || idToken === '') {
        throw new GoogleSignInFailedError();
      }
      return idToken;
    },
  };
}
