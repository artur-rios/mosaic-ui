import { vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { GoogleSignInState, GoogleSignInStatus, GoogleStart } from '../google-sign-in-store';

/** A Google sign-in store for the screens' tests: fixed at `status`, with its actions recorded. */
export function googleStore(status: GoogleSignInStatus, returnTo = '/sign-in') {
  const start = vi.fn<(start: GoogleStart) => Promise<void>>(() => Promise.resolve());
  const complete = vi.fn<(fragment: string) => Promise<string>>(() => Promise.resolve(returnTo));
  const cancel = vi.fn<() => void>();
  const store = createStore<GoogleSignInState>()(() => ({ status, start, complete, cancel }));
  return { store, start, complete, cancel };
}
