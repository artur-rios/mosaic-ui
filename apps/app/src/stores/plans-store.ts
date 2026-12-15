import { isMosaicError, type ServerOfferClient, type ServerOffer } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** What the plans screen shows (UC-71). */
export type PlansStatus =
  | { state: 'idle' }
  | { state: 'loading' }
  /** The server's offer: its plans with payments (step 3), or its limits without (AF-01). */
  | { state: 'loaded'; offer: ServerOffer }
  /** `code` is the MosaicError's code (`remote-unavailable`, `remote-timeout`: AF-02), `no-server`, or `unexpected`. */
  | { state: 'failed'; code: string };

export interface PlansState {
  status: PlansStatus;
  /** Asks the server for its offer; settles once the status says how that went. */
  load: () => Promise<void>;
}

export interface PlansStoreOptions {
  /** The server's offer, anonymous (`GET /api/server`), or null when the vault is not kept on a server. */
  offer: (() => Pick<ServerOfferClient, 'read'>) | null;
}

/** The plans screen's store (UC-71): the server's plans, or its limits, or why neither can be shown now. */
export function createPlansStore({ offer }: PlansStoreOptions): StoreApi<PlansState> {
  return createStore<PlansState>()((set) => {
    // Each load starts a new turn: only the latest one's answer shows.
    let turn = 0;
    return {
      status: { state: 'idle' },
      async load() {
        if (offer === null) {
          set({ status: { state: 'failed', code: 'no-server' } });
          return;
        }
        const mine = ++turn;
        set({ status: { state: 'loading' } });
        let status: PlansStatus;
        try {
          status = { state: 'loaded', offer: await offer().read() };
        } catch (error) {
          status = { state: 'failed', code: isMosaicError(error) ? error.code : 'unexpected' };
        }
        if (mine === turn) {
          set({ status });
        }
      },
    };
  });
}
