import { createStore, type StoreApi } from 'zustand/vanilla';

/**
 * Whether the device session has ended under the app (UC-05 AF-01, AF-02): a renewal found it ended, so the device
 * signs in again. Signing in again resumes it.
 */
export interface SessionState {
  ended: boolean;
  /** The session has ended: the app asks to sign in again. */
  end: () => void;
  /** A new session was stored: nothing is asked any more. */
  resume: () => void;
}

export function createSessionStore(): StoreApi<SessionState> {
  return createStore<SessionState>()((set) => ({
    ended: false,
    end() {
      set({ ended: true });
    },
    resume() {
      set({ ended: false });
    },
  }));
}
