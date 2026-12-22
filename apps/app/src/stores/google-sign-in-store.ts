import {
  GoogleEmailHasPasswordError,
  GoogleEmailUnverifiedError,
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  InviteOnlyError,
  randomToken,
  readIdTokenAnswer,
  TooManyAttemptsError,
  type AccountsClient,
  type DeviceKeys,
  type DeviceSession,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { DeviceIdentity } from '../platform/device';
import type { GoogleIdentity } from '../platform/google-identity';

/** Where a web sign-in goes back to when its attempt is gone, as after a reload of the callback. */
const SIGN_IN_ROUTE = '/sign-in';

/** Why the Google sign-in could not go on, in the terms the screens speak. */
export type GoogleSignInProblem =
  /** Google's answer could not be used: try again (each try asks Google for a new token). */
  | { kind: 'try-again' }
  /** UC-03 AF-01: the scope is invite-only and there is no usable invitation. */
  | { kind: 'invite-only' }
  /** The Google account's email already has a Mosaic account with a password: sign in with it (UC-02). */
  | { kind: 'email-has-password' }
  /** Google has not verified the account's email. */
  | { kind: 'email-unverified' }
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** AF-02: the server, Heimdall or Google is unavailable, or Google sign-in is off for the scope; try later. */
  | { kind: 'unavailable' };

export type GoogleSignInStatus =
  /** The build names no Google client for this platform, or there is no server: Google is not offered. */
  | { state: 'unavailable' }
  | { state: 'idle'; problem: GoogleSignInProblem | null }
  /** Step 1: the person is with Google, in this page, the browser or the system's sheet. */
  | { state: 'waiting' }
  /** Steps 3–5: the token is with the server. */
  | { state: 'signing-in' }
  /** Step 6: on to unlocking the vault (UC-10) or creating it (UC-09). */
  | { state: 'signed-in'; hasVault: boolean };

export interface GoogleStart {
  /** The invitation's code, when the person came through an invitation link. */
  invitationCode: string | null;
  /** The route the web version comes back to when the person cancels or the sign-in fails. */
  returnTo: string;
}

export interface GoogleSignInState {
  status: GoogleSignInStatus;
  /** Signs in with Google (UC-03); in the web version, sends the page to Google, which comes back to complete(). */
  start: (start: GoogleStart) => Promise<void>;
  /**
   * The web version's return from Google, with the URL's fragment: signs in with the token it holds, and answers
   * the route the attempt began on, to go back to when it did not sign in.
   */
  complete: (fragment: string) => Promise<string>;
  /** Stops waiting for Google: a later answer is ignored. */
  cancel: () => void;
}

export interface GoogleSignInStoreOptions {
  /** How this platform obtains a Google ID token; null when the build names no Google client for it. */
  identity: GoogleIdentity | null;
  /** The configured server's account endpoints, or null when no server is configured. */
  accounts: (() => Pick<AccountsClient, 'signInWithGoogle'>) | null;
  deviceKeys: () => Promise<Pick<DeviceKeys, 'encryptionPublicKey' | 'signingPublicKey'>>;
  saveSession: (session: DeviceSession) => Promise<void>;
  device: DeviceIdentity;
  /**
   * Takes the web version's token when its attempt was to close the account (UC-08), not to sign in: the closure sends
   * it, and says how that went on its own screen.
   */
  closeAccount?: (answer: { idToken: string; nonce: string }) => Promise<void>;
}

const IDLE: GoogleSignInStatus = { state: 'idle', problem: null };

/** The problem an error says, or null when the person cancelled (AF-03). */
function problemOf(error: unknown): GoogleSignInProblem | null {
  if (error instanceof GoogleSignInCancelledError) {
    return null;
  }
  if (error instanceof GoogleSignInFailedError) {
    return { kind: 'try-again' };
  }
  if (error instanceof InviteOnlyError) {
    return { kind: 'invite-only' };
  }
  if (error instanceof GoogleEmailHasPasswordError) {
    return { kind: 'email-has-password' };
  }
  if (error instanceof GoogleEmailUnverifiedError) {
    return { kind: 'email-unverified' };
  }
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  // Unavailable, timed out, a refused address, an answer outside the contract: all say "try later".
  return { kind: 'unavailable' };
}

/**
 * The Google sign-in's store (UC-03), shared by the sign-in screen, the invitation screen and the web version's
 * callback: obtains a Google ID token the platform's way, with a new nonce for each attempt, and sends it to the
 * server with this device's public keys and the invitation's code, then keeps the new session in secure storage.
 * The token goes to the server once and is never kept: a retry asks Google for a new one (FR-GO-21).
 */
export function createGoogleSignInStore({
  identity,
  accounts,
  deviceKeys,
  saveSession,
  device,
  closeAccount,
}: GoogleSignInStoreOptions): StoreApi<GoogleSignInState> {
  // Each attempt's number: an answer for an attempt that is no longer the latest is ignored.
  let attempt = 0;

  return createStore<GoogleSignInState>()((set, get) => {
    async function signIn(current: number, idToken: string, nonce: string, invitationCode: string | null) {
      if (accounts === null || current !== attempt) {
        return;
      }
      set({ status: { state: 'signing-in' } });
      const keys = await deviceKeys();
      const result = await accounts().signInWithGoogle({
        idToken,
        nonce,
        invitationCode,
        device: {
          name: device.name,
          platform: device.platform,
          client: 'App',
          encryptionPublicKey: keys.encryptionPublicKey,
          signingPublicKey: keys.signingPublicKey,
        },
      });
      await saveSession(result.session);
      if (current === attempt) {
        set({ status: { state: 'signed-in', hasVault: result.hasVault } });
      }
    }

    function failed(current: number, error: unknown) {
      if (current === attempt) {
        set({ status: { state: 'idle', problem: problemOf(error) } });
      }
    }

    const available = identity !== null && accounts !== null;

    return {
      status: available ? IDLE : { state: 'unavailable' },

      async start({ invitationCode, returnTo }) {
        const { status } = get();
        if (identity === null || accounts === null || (status.state !== 'idle' && status.state !== 'waiting')) {
          return;
        }
        const current = ++attempt;
        const nonce = randomToken();
        set({ status: { state: 'waiting' } });
        if (identity.kind === 'redirect') {
          identity.begin({ nonce, invitationCode, returnTo });
          return;
        }
        try {
          const idToken = await identity.obtainIdToken(nonce);
          await signIn(current, idToken, nonce, invitationCode);
        } catch (error) {
          failed(current, error);
        }
      },

      async complete(fragment) {
        if (identity?.kind !== 'redirect' || accounts === null) {
          return SIGN_IN_ROUTE;
        }
        const current = ++attempt;
        const waiting = identity.takeAttempt();
        if (waiting === null) {
          set({ status: { state: 'idle', problem: { kind: 'try-again' } } });
          return SIGN_IN_ROUTE;
        }
        if (waiting.purpose === 'close-account') {
          // The closure says on its own screen why it did not close: this store's sign-in stays as it was.
          set({ status: IDLE });
          let idToken: string | null = null;
          try {
            idToken = readIdTokenAnswer(fragment, waiting.state);
          } catch {
            // The person said no to Google, or the answer cannot be used: nothing to send.
          }
          if (idToken !== null) {
            await closeAccount?.({ idToken, nonce: waiting.nonce });
          }
          return waiting.returnTo;
        }
        try {
          const idToken = readIdTokenAnswer(fragment, waiting.state);
          await signIn(current, idToken, waiting.nonce, waiting.invitationCode);
        } catch (error) {
          failed(current, error);
        }
        return waiting.returnTo;
      },

      cancel() {
        if (available) {
          attempt++;
          set({ status: IDLE });
        }
      },
    };
  });
}
