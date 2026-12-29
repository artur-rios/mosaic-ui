import { useEffect, useRef } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { GoogleSignInState } from '../stores/google-sign-in-store';
import { UNLOCK_VAULT_PATH, VAULT_SETUP_PATH } from './paths';

export { GOOGLE_CALLBACK_PATH } from '../platform/google-identity';

export interface GoogleCallbackScreenProps {
  store: StoreApi<GoogleSignInState>;
}

/**
 * Where Google redirects the web version back to (UC-03), with the ID token in the URL's fragment. The fragment is
 * read once and dropped from the address and the history at once, then the device signs in with the token: on to
 * the vault when it did, and back to where the attempt began when it did not, with the problem said there.
 */
export function GoogleCallbackScreen({ store }: GoogleCallbackScreenProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const status = useStore(store, (state) => state.status);
  const complete = useStore(store, (state) => state.complete);
  // The fragment as the page opened with it, read once: React runs an effect twice in development.
  const fragment = useRef<string | null>(location.hash);

  useEffect(() => {
    const opened = fragment.current;
    if (opened === null) {
      return;
    }
    fragment.current = null;
    void navigate({ pathname: location.pathname, hash: '' }, { replace: true });
    void complete(opened).then((returnTo) => {
      if (store.getState().status.state !== 'signed-in') {
        void navigate(returnTo, { replace: true });
      }
    });
  }, [complete, location.pathname, navigate, store]);

  if (status.state === 'signed-in') {
    return <Navigate to={status.hasVault ? UNLOCK_VAULT_PATH : VAULT_SETUP_PATH} replace />;
  }

  return (
    <section className="screen-steps google-callback">
      <h1>Signing in with Google</h1>
      <p role="status" aria-live="polite">
        Signing in with Google…
      </p>
    </section>
  );
}
