import { PendingChangesError, type ServerSessionOutcome, type SignOut } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

export type SignOutStatus =
  | { state: 'idle' }
  | { state: 'signing-out' }
  /** Step 1, AF-01: changes are waiting to upload; the User signs out anyway or cancels. */
  | { state: 'confirming'; pendingChanges: number }
  /**
   * Step 4: the device is signed out and shows the sign-in screen. `serverSession` is `not-ended` when the server could
   * not be reached (AF-02): the session then ends when it expires, or when another device removes this one.
   */
  | { state: 'signed-out'; serverSession: ServerSessionOutcome }
  /** The device's secrets could not be removed: it is still signed in. */
  | { state: 'failed' };

export interface SignOutState {
  status: SignOutStatus;
  /** The User chose to sign out (step 1): signs out, or asks first when changes are waiting. */
  start: () => Promise<void>;
  /** AF-01: the User signs out anyway, discarding the changes waiting. */
  confirm: () => Promise<void>;
  /** AF-01: the User cancels; nothing is signed out. */
  cancel: () => void;
  /** The sign-out has been told, or the device signed in again: nothing more to say. */
  dismiss: () => void;
}

export interface SignOutStoreOptions {
  /** The device's sign-out (UC-06), shared with the CLI through the core. */
  signOut: () => Promise<Pick<SignOut, 'signOut'>>;
  /** Told once the device is signed out, so the app shows it signed out. */
  onSignedOut: () => void;
}

/** Signing this device out (UC-06): the warning about changes waiting, and what became of the server's session. */
export function createSignOutStore(options: SignOutStoreOptions): StoreApi<SignOutState> {
  return createStore<SignOutState>()((set, get) => {
    const signOut = async (discardPendingChanges: boolean) => {
      if (get().status.state === 'signing-out') {
        return;
      }
      set({ status: { state: 'signing-out' } });
      try {
        const { serverSession } = await (await options.signOut()).signOut({ discardPendingChanges });
        options.onSignedOut();
        set({ status: { state: 'signed-out', serverSession } });
      } catch (error) {
        set({
          status:
            error instanceof PendingChangesError
              ? { state: 'confirming', pendingChanges: error.count }
              : { state: 'failed' },
        });
      }
    };

    return {
      status: { state: 'idle' },
      start: () => signOut(false),
      confirm: () => signOut(true),
      cancel() {
        set({ status: { state: 'idle' } });
      },
      dismiss() {
        set({ status: { state: 'idle' } });
      },
    };
  });
}
