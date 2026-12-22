import {
  AccountEmailUnknownError,
  AgentDeviceRefusedError,
  GoogleSignInCancelledError,
  GoogleSignInFailedError,
  NotSignedInError,
  randomToken,
  ReauthenticationFailedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  SERVER_MESSAGES,
  SessionEndedError,
  TooManyAttemptsError,
  type CloseAccount,
  type CloseReauthentication,
  type ReauthenticationFailure,
  type TwoFactorMethod,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { GoogleIdentity } from '../platform/google-identity';
import { CLOSE_ACCOUNT_PATH } from '../screens/paths';

/** Why the account was not closed, in the terms the screen speaks; nothing was deleted in any of them. */
export type CloseAccountProblem =
  /** AF-01: the re-authentication failed; the server's message says why. */
  | { kind: 'reauthentication'; reason: ReauthenticationFailure; message: string }
  | { kind: 'agent-device' }
  /** The server does not know the account's email yet: signing in again copies it. */
  | { kind: 'email-unknown' }
  | { kind: 'too-many-attempts'; retryAfterSeconds: number }
  /** AF-03: Heimdall or the server cannot close it now. */
  | { kind: 'unavailable' }
  /** AF-04: the device cannot reach the server; closing needs a connection. */
  | { kind: 'offline' }
  /** The device's session has ended, or it holds none. */
  | { kind: 'not-signed-in' }
  | { kind: 'no-server' };

export type CloseAccountStatus =
  /** Step 1: the explanation, and the re-authentication to give; `problem` says why the last attempt failed. */
  | { state: 'idle'; problem: CloseAccountProblem | null }
  /** Step 2: the User is asked to confirm, with the password typed or with Google next. */
  | { state: 'confirming'; method: 'password' | 'google' }
  /** The web version's page is with Google, to come back to CLOSE_ACCOUNT_PATH. */
  | { state: 'waiting-for-google' }
  /** Steps 3-4: the server re-authenticates and closes the account. */
  | { state: 'closing' }
  /** The password asks for a second factor: the code, or a recovery code. */
  | { state: 'challenge'; methods: TwoFactorMethod[]; problem: CloseAccountProblem | null }
  /** Step 5: the account is closed, and this device holds nothing of it. */
  | { state: 'closed' };

export interface CloseAccountState {
  status: CloseAccountStatus;
  /** Whether this platform can re-authenticate with Google. */
  googleOffered: boolean;
  /** The User asks to close the account with `method` (step 2): the app asks to confirm first. */
  ask: (method: 'password' | 'google') => void;
  /** AF-02: the User cancels; nothing is sent. */
  cancel: () => void;
  /** Confirmed with the password: sends it once, and answers its challenge next if it has one. */
  closeWithPassword: (password: string) => Promise<void>;
  /** The code from the authenticator app or email, or a recovery code, for the password's challenge. */
  answerChallenge: (typed: string) => Promise<void>;
  /** Confirmed with Google: a new Google token, bound to a new nonce; the web version goes to Google and back. */
  closeWithGoogle: () => Promise<void>;
  /** The web version back from Google with the token for its attempt's nonce. */
  completeGoogle: (answer: { idToken: string; nonce: string }) => Promise<void>;
  /** The closure was told, or the device signed in again: start over. */
  dismiss: () => void;
}

export interface CloseAccountStoreOptions {
  /** Closing the account from this device (UC-08), shared with the CLI through the core; null without a server. */
  closeAccount: (() => Promise<Pick<CloseAccount, 'close'>>) | null;
  /** How this platform obtains a Google ID token; null when it offers no Google sign-in. */
  identity: GoogleIdentity | null;
  /** Told once the account is closed and this device holds nothing of it, so the app shows it signed out. */
  onClosed: () => void;
}

const IDLE: CloseAccountStatus = { state: 'idle', problem: null };

/** The problem an error says, or null when the User cancelled Google. */
function problemOf(error: unknown): CloseAccountProblem | null {
  if (error instanceof GoogleSignInCancelledError) {
    return null;
  }
  if (error instanceof ReauthenticationFailedError) {
    return { kind: 'reauthentication', reason: error.reason, message: error.message };
  }
  if (error instanceof GoogleSignInFailedError) {
    return { kind: 'reauthentication', reason: 'google-failed', message: SERVER_MESSAGES.closeGoogleFailed };
  }
  if (error instanceof AgentDeviceRefusedError) {
    return { kind: 'agent-device' };
  }
  if (error instanceof AccountEmailUnknownError) {
    return { kind: 'email-unknown' };
  }
  if (error instanceof TooManyAttemptsError) {
    return { kind: 'too-many-attempts', retryAfterSeconds: error.retryAfterSeconds };
  }
  // The server client says an unreachable server with the network's error as the cause; a 5xx has none.
  if (error instanceof RemoteTimeoutError || (error instanceof RemoteUnavailableError && error.cause !== undefined)) {
    return { kind: 'offline' };
  }
  if (
    error instanceof SessionEndedError ||
    error instanceof RemoteUnauthorizedError ||
    error instanceof NotSignedInError
  ) {
    return { kind: 'not-signed-in' };
  }
  return { kind: 'unavailable' };
}

/** An app or email code is read without the spaces it is often shown with; anything not digits is a recovery code. */
function readCode(typed: string): { code: string } | { recoveryCode: string } {
  const digits = typed.replace(/\s+/gu, '');
  return /^\d+$/u.test(digits) ? { code: digits } : { recoveryCode: typed.trim() };
}

/**
 * Closing the account (UC-08): the explanation and the confirmation, the re-authentication with the password and its
 * challenge or with Google, and why nothing was deleted when it failed. The password, the code and the Google token
 * are sent once and never kept.
 */
export function createCloseAccountStore({
  closeAccount,
  identity,
  onClosed,
}: CloseAccountStoreOptions): StoreApi<CloseAccountState> {
  return createStore<CloseAccountState>()((set, get) => {
    // The challenge being answered, kept out of the state the screens read.
    let challengeToken: string | null = null;
    let busy = false;

    /** Sends `reauth`; `failed` is the status a failure goes back to, with its problem. */
    async function close(
      reauth: CloseReauthentication,
      failed: (problem: CloseAccountProblem | null) => CloseAccountStatus,
    ) {
      if (busy) {
        return;
      }
      if (closeAccount === null) {
        set({ status: failed({ kind: 'no-server' }) });
        return;
      }
      busy = true;
      set({ status: { state: 'closing' } });
      try {
        const result = await (await closeAccount()).close(reauth);
        if (result.kind === 'challenge') {
          challengeToken = result.challengeToken;
          set({ status: { state: 'challenge', methods: result.methods, problem: null } });
          return;
        }
        challengeToken = null;
        onClosed();
        set({ status: { state: 'closed' } });
      } catch (error) {
        set({ status: failed(problemOf(error)) });
      } finally {
        busy = false;
      }
    }

    const backToStart = (problem: CloseAccountProblem | null): CloseAccountStatus => {
      challengeToken = null;
      return { state: 'idle', problem };
    };

    return {
      status: IDLE,
      googleOffered: identity !== null,

      ask(method) {
        set({ status: { state: 'confirming', method } });
      },

      cancel() {
        challengeToken = null;
        set({ status: IDLE });
      },

      closeWithPassword: (password) => close({ password }, backToStart),

      async answerChallenge(typed) {
        const { status } = get();
        if (challengeToken === null || status.state !== 'challenge') {
          return;
        }
        const { methods } = status;
        await close({ challengeToken, ...readCode(typed) }, (problem) =>
          // A wrong code may be typed again; an expired challenge needs the password again.
          problem?.kind === 'reauthentication' && problem.reason === 'code-wrong'
            ? { state: 'challenge', methods, problem }
            : backToStart(problem),
        );
      },

      async closeWithGoogle() {
        if (identity === null || busy) {
          return;
        }
        const nonce = randomToken();
        if (identity.kind === 'redirect') {
          set({ status: { state: 'waiting-for-google' } });
          identity.begin({ nonce, invitationCode: null, returnTo: CLOSE_ACCOUNT_PATH, purpose: 'close-account' });
          return;
        }
        set({ status: { state: 'waiting-for-google' } });
        let idToken: string;
        try {
          idToken = await identity.obtainIdToken(nonce);
        } catch (error) {
          set({ status: backToStart(problemOf(error)) });
          return;
        }
        await close({ idToken, nonce }, backToStart);
      },

      completeGoogle: ({ idToken, nonce }) => close({ idToken, nonce }, backToStart),

      dismiss() {
        challengeToken = null;
        set({ status: IDLE });
      },
    };
  });
}
