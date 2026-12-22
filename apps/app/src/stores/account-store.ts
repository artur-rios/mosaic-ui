import { isMosaicError, type AccountView, type AccountReading } from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

/** What the account screen shows (UC-07). */
export type AccountStatus =
  | { state: 'idle' }
  | { state: 'loading' }
  /** The details, current or kept from before while offline (AF-01). */
  | { state: 'loaded'; reading: AccountReading }
  /** `code` is the MosaicError's code, `no-server` without a server, or `unexpected`. */
  | { state: 'failed'; code: string };

export interface AccountState {
  status: AccountStatus;
  /** Reads the account; settles once the status says how that went. */
  load: () => Promise<void>;
  /** The device signed out, or its session ended: what was shown is forgotten. */
  forget: () => void;
}

export interface AccountStoreOptions {
  /** The account view of the core (UC-07), or null without a server. */
  account: (() => Pick<AccountView, 'load'>) | null;
}

function failureCode(error: unknown): string {
  return isMosaicError(error) ? error.code : 'unexpected';
}

/** The account screen's store (UC-07): the account's details, and whether they are current. */
export function createAccountStore({ account }: AccountStoreOptions): StoreApi<AccountState> {
  return createStore<AccountState>()((set) => {
    // Each load, and each forget, starts a new turn: a load that ends after the device signed out shows nothing.
    let turn = 0;
    return {
      status: { state: 'idle' },
      async load() {
        if (account === null) {
          set({ status: { state: 'failed', code: 'no-server' } });
          return;
        }
        const mine = ++turn;
        set({ status: { state: 'loading' } });
        let status: AccountStatus;
        try {
          status = { state: 'loaded', reading: await account().load() };
        } catch (error) {
          status = { state: 'failed', code: failureCode(error) };
        }
        if (mine === turn) {
          set({ status });
        }
      },
      forget() {
        turn += 1;
        set({ status: { state: 'idle' } });
      },
    };
  });
}
