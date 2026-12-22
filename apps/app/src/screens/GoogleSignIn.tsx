import { SERVER_MESSAGES } from '@mosaic/core';
import { useEffect } from 'react';
import { Navigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { GoogleSignInProblem, GoogleSignInState } from '../stores/google-sign-in-store';
import { UNLOCK_VAULT_PATH, VAULT_SETUP_PATH } from './paths';

export function describeGoogleProblem(problem: GoogleSignInProblem): string {
  switch (problem.kind) {
    case 'try-again':
      return SERVER_MESSAGES.googleSignInFailed;
    case 'invite-only':
      return SERVER_MESSAGES.inviteOnly;
    case 'email-has-password':
      return SERVER_MESSAGES.googleEmailHasPassword;
    case 'email-unverified':
      return SERVER_MESSAGES.googleEmailUnverified;
    case 'too-many-attempts':
      return `Too many attempts. Wait ${problem.retryAfterSeconds} seconds and try again.`;
    case 'unavailable':
      return 'Signing in with Google is unavailable right now. Try again later.';
  }
}

export interface GoogleSignInProps {
  store: StoreApi<GoogleSignInState>;
  /** The invitation's code, when the person came through an invitation link (UC-03 step 2). */
  invitationCode: string | null;
  /** The route the web version comes back to when the person cancels or the sign-in fails. */
  returnTo: string;
  /** Holds the choice back, as the invitation does until its privacy notice is accepted. */
  disabled?: boolean;
}

/**
 * The "Continue with Google" choice (UC-03), on the sign-in screen and the invitation's registration form. It is
 * not shown when the build names no Google client for this platform: never a choice that cannot work.
 */
export function GoogleSignIn({ store, invitationCode, returnTo, disabled = false }: GoogleSignInProps) {
  const status = useStore(store, (state) => state.status);
  const start = useStore(store, (state) => state.start);
  const cancel = useStore(store, (state) => state.cancel);

  // A page the browser restores from its cache after going back from Google is still waiting: it is not.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) {
        cancel();
      }
    };
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('pageshow', restored);
    };
  }, [cancel]);

  switch (status.state) {
    case 'unavailable':
      return null;
    case 'signed-in':
      return <Navigate to={status.hasVault ? UNLOCK_VAULT_PATH : VAULT_SETUP_PATH} replace />;
    case 'waiting':
      return (
        <div className="google-sign-in">
          <p role="status" aria-live="polite">
            Waiting for Google… Finish signing in to Google to go on.
          </p>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </div>
      );
    case 'signing-in':
      return (
        <div className="google-sign-in">
          <p role="status" aria-live="polite">
            Signing in with Google…
          </p>
        </div>
      );
    case 'idle':
      return (
        <div className="google-sign-in">
          {status.problem === null ? null : <p role="alert">{describeGoogleProblem(status.problem)}</p>}
          <button type="button" disabled={disabled} onClick={() => void start({ invitationCode, returnTo })}>
            Continue with Google
          </button>
        </div>
      );
  }
}
