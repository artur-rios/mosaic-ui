import { googleIdTokenRequestUrl, randomToken } from '@mosaic/core';

import type { PreferenceStorage } from '../../stores/theme-store';
import { GOOGLE_CALLBACK_PATH, type GoogleAttempt, type GoogleIdentity } from '../google-identity';

/** Where the attempt waits for Google's redirect, in the tab's session storage. */
export const GOOGLE_ATTEMPT_KEY = 'mosaic.google-sign-in';

export interface WebGoogleIdentityOptions {
  /** The web client's id (VITE_GOOGLE_CLIENT_ID). */
  clientId: string;
  /** The page's origin: Google redirects back to GOOGLE_CALLBACK_PATH on it. */
  origin: string;
  /** The tab's session storage: it outlives the redirect, and no other tab or visit sees it. */
  storage: PreferenceStorage & { removeItem(key: string): void };
  /** Sends the page to Google. */
  assign: (url: string) => void;
}

function isAttempt(value: unknown): value is GoogleAttempt {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { nonce, state, invitationCode, returnTo, purpose } = value as Record<string, unknown>;
  return (
    (purpose === undefined || purpose === 'close-account') &&
    typeof nonce === 'string' &&
    typeof state === 'string' &&
    (invitationCode === null || typeof invitationCode === 'string') &&
    typeof returnTo === 'string' &&
    returnTo.startsWith('/')
  );
}

/**
 * Google Sign-In in the web version (UC-03 step 1): the page goes to Google's own page, which asks for the Google
 * account and redirects back with the ID token in the URL's fragment, which never reaches a server. The attempt's
 * nonce, state and invitation code wait in the tab's session storage, and are removed when read.
 */
export function createWebGoogleIdentity({
  clientId,
  origin,
  storage,
  assign,
}: WebGoogleIdentityOptions): GoogleIdentity {
  return {
    kind: 'redirect',
    begin(attempt) {
      const state = randomToken();
      storage.setItem(GOOGLE_ATTEMPT_KEY, JSON.stringify({ ...attempt, state }));
      assign(
        googleIdTokenRequestUrl({
          clientId,
          nonce: attempt.nonce,
          state,
          redirectUri: `${origin}${GOOGLE_CALLBACK_PATH}`,
        }),
      );
    },
    takeAttempt() {
      const stored = storage.getItem(GOOGLE_ATTEMPT_KEY);
      storage.removeItem(GOOGLE_ATTEMPT_KEY);
      if (stored === null) {
        return null;
      }
      try {
        const attempt: unknown = JSON.parse(stored);
        return isAttempt(attempt) ? attempt : null;
      } catch {
        return null;
      }
    },
  };
}
