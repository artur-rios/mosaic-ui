import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { SIGN_IN_PATH } from '../screens/paths';
import type { SignOutState } from '../stores/sign-out-store';
import { SignOutIcon } from './ShellIcons';

/** UC-06 step 1: the header's way out of a signed-in device. */
export function SignOutButton({ store }: { store: StoreApi<SignOutState> }) {
  const status = useStore(store, (state) => state.status);
  const start = useStore(store, (state) => state.start);

  return (
    <button
      type="button"
      className="shell-sign-in shell-sign-out"
      disabled={status.state === 'signing-out'}
      onClick={() => {
        void start();
      }}
    >
      <SignOutIcon />
      <span className="shell-link-label">Sign out</span>
    </button>
  );
}

function changes(count: number): string {
  return count === 1 ? '1 change has' : `${String(count)} changes have`;
}

/**
 * UC-06 step 1 and AF-01: changes are waiting to upload, so the app warns before signing out; cancelling signs nothing
 * out. Step 4: once signed out, the app shows the sign-in screen, saying so, and saying when the server could not be
 * reached that the session will end on its own (AF-02).
 */
export function SignOutNotices({ store }: { store: StoreApi<SignOutState> }) {
  const status = useStore(store, (state) => state.status);
  const confirm = useStore(store, (state) => state.confirm);
  const cancel = useStore(store, (state) => state.cancel);
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // Once per sign-out: the device goes to the sign-in screen, and may go elsewhere from there.
  useEffect(() => {
    if (status.state === 'signed-out') {
      void navigate(SIGN_IN_PATH, { replace: true });
    }
  }, [status, navigate]);

  switch (status.state) {
    case 'confirming':
      return (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="sign-out-title"
          aria-describedby="sign-out-description"
          className="shell-dialog"
        >
          <h2 id="sign-out-title">Sign out with changes not uploaded?</h2>
          <p id="sign-out-description">
            {changes(status.pendingChanges)} not been uploaded yet. If you sign out now, your other devices may never
            get them.
          </p>
          <div className="shell-dialog-actions">
            <button type="button" onClick={cancel}>
              Cancel
            </button>
            <button
              type="button"
              className="button-danger"
              onClick={() => {
                void confirm();
              }}
            >
              Sign out anyway
            </button>
          </div>
        </div>
      );
    case 'signed-out':
      return pathname === SIGN_IN_PATH ? (
        <p role="status" className="shell-notice">
          {status.serverSession === 'not-ended'
            ? "This device is signed out. The server could not be reached, so this device's session ends when it expires, or when you remove this device from another one."
            : 'This device is signed out.'}
        </p>
      ) : null;
    case 'failed':
      return (
        <p role="alert" className="shell-notice">
          This device could not be signed out: its secure storage could not be used. Try again.
        </p>
      );
    default:
      return null;
  }
}
