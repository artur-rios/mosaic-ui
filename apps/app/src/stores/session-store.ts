import { createStore, type StoreApi } from 'zustand/vanilla';

/**
 * Whether the device is signed in, and whether its session has ended under the app (UC-05 AF-01, AF-02): a renewal
 * found it ended, so the device signs in again. Signing in again resumes it; signing out (UC-06) leaves it signed out
 * without saying it ended.
 */
export interface SessionState {
  /** The device holds a session: the app offers to sign out rather than in. */
  signedIn: boolean;
  ended: boolean;
  /** What the app found in secure storage at start: a session, or none. */
  found: (signedIn: boolean) => void;
  /** The session has ended: the app asks to sign in again. */
  end: () => void;
  /** A new session was stored: nothing is asked any more. */
  resume: () => void;
  /** The device signed out (UC-06): no session, and nothing to say about one ending. */
  signedOut: () => void;
}

export function createSessionStore(): StoreApi<SessionState> {
  return createStore<SessionState>()((set) => ({
    signedIn: false,
    ended: false,
    found(signedIn) {
      set({ signedIn });
    },
    end() {
      set({ signedIn: false, ended: true });
    },
    resume() {
      set({ signedIn: true, ended: false });
    },
    signedOut() {
      set({ signedIn: false, ended: false });
    },
  }));
}
