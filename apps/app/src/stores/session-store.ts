import type { SessionEndReason } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/**
 * Whether the device is signed in, and whether its session has ended under the app, and why: a renewal found it ended
 * (UC-05 AF-01, AF-02), another device removed this one (UC-14 step 5), or the account was closed from another device
 * (UC-08 step 5); so the device signs in again. Signing in again resumes it; signing out (UC-06) leaves it signed out
 * without saying it ended.
 */
export interface SessionState {
  /** The device holds a session: the app offers to sign out rather than in. */
  signedIn: boolean;
  /**
   * The vault is kept on this device only (UC-54): open with no session, never signed in or out, with no account. It
   * stays so for as long as the app runs.
   */
  keptOnDevice: boolean;
  ended: boolean;
  /** Why the session ended; null while it has not. */
  endReason: SessionEndReason | null;
  /** What the app found in secure storage at start: a session, or none. */
  found: (signedIn: boolean) => void;
  /** The session has ended, for `reason`: the app asks to sign in again. */
  end: (reason?: SessionEndReason) => void;
  /** A new session was stored: nothing is asked any more. */
  resume: () => void;
  /** The device signed out (UC-06): no session, and nothing to say about one ending. */
  signedOut: () => void;
}

/** Whether the vault is open here: the device is signed in, or keeps the vault on itself (UC-54). */
export function vaultOpen(state: Pick<SessionState, 'signedIn' | 'keptOnDevice'>): boolean {
  return state.signedIn || state.keptOnDevice;
}

export function createSessionStore({ keptOnDevice = false }: { keptOnDevice?: boolean } = {}): StoreApi<SessionState> {
  return createStore<SessionState>()((set) => ({
    signedIn: false,
    keptOnDevice,
    ended: false,
    endReason: null,
    found(signedIn) {
      set({ signedIn });
    },
    end(reason = 'ended') {
      set({ signedIn: false, ended: true, endReason: reason });
    },
    resume() {
      set({ signedIn: true, ended: false, endReason: null });
    },
    signedOut() {
      set({ signedIn: false, ended: false, endReason: null });
    },
  }));
}
