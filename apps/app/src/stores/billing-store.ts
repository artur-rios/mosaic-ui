import {
  isMosaicError,
  parseSubscriptionChanged,
  type AccountSubscription,
  type BillingClient,
  type BillingPeriod,
  type PlanName,
  type SubscriptionView,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { CheckoutOpener } from '../platform/checkout';

/** How often a pending payment's subscription is read again, when no live message told of it (UC-72 AF-03). */
export const PENDING_POLL_MS = 5_000;

/** How long a payment stays pending before the app stops waiting and offers the plans again. */
export const PENDING_TIMEOUT_MS = 60 * 60_000;

/** The account's subscription as the app shows it. */
export type BillingStatus =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'loaded'; paymentsEnabled: boolean; subscription: SubscriptionView | null }
  /** `code` is the MosaicError's code, `no-server`, or `unexpected`. */
  | { state: 'failed'; code: string };

/** A checkout opened and not yet paid, as far as the app knows (UC-72 step 4). */
export interface PendingPayment {
  plan: PlanName;
  period: BillingPeriod;
  /** When it was opened, on the store's clock. */
  since: number;
}

export interface BillingState {
  status: BillingStatus;
  /** Whether the account's subscription accepts uploads now (FR-BL-02): its plan shows, and no Subscribe (AF-04). */
  live: boolean;
  pending: PendingPayment | null;
  /** The checkout being started now, before Paddle's opens. */
  starting: { plan: PlanName; period: BillingPeriod } | null;
  /** Why the last subscribe did not open a checkout, by code; null when it did, or none was asked for. */
  error: string | null;
  /** Reads the subscription: at sign-in, on reconnecting, and while a payment is pending. */
  load: () => Promise<void>;
  /** Opens Paddle's checkout for `plan` and `period` (UC-72 steps 2 and 3); settles once it is open, or why not. */
  subscribe: (plan: PlanName, period: BillingPeriod) => Promise<void>;
  /** `SubscriptionChanged`'s payload, as the hub sent it (step 5). */
  changed: (payload: unknown) => void;
  /** The User closed the checkout, or it failed, without paying (AF-01, AF-02): the plans are offered again. */
  closedCheckout: () => void;
  /** Forgets the subscription: the device signed out. */
  forget: () => void;
}

/** The timers the store waits with: the window's, or a test's. */
export interface BillingTimers {
  now: number;
  setInterval: (run: () => void, every: number) => number;
  clearInterval: (id: number) => void;
}

const WINDOW_TIMERS: BillingTimers = {
  get now() {
    return Date.now();
  },
  setInterval: (run, every) => window.setInterval(run, every),
  clearInterval: (id) => {
    window.clearInterval(id);
  },
};

export interface BillingStoreOptions {
  /** The account's subscription on the server; null when the vault is not kept on one. */
  billing: (() => Pick<BillingClient, 'read' | 'startCheckout'>) | null;
  /**
   * Prepares where the checkout shows, at the User's click (a browser opens a tab only then), before the server
   * answers; null where no checkout can be opened.
   */
  openCheckout: CheckoutOpener | null;
  /** Told once a pending payment's subscription is live: sync uploads what waited for it (step 5). */
  onLive: () => void;
  timers?: BillingTimers;
}

function codeOf(error: unknown): string {
  return isMosaicError(error) ? error.code : 'unexpected';
}

/**
 * Subscribing to a plan (UC-72): the account's subscription, the checkout opened for a plan, and the payment pending
 * until the subscription arrives, live (`SubscriptionChanged`) or read again (on reconnecting, and every few seconds
 * while pending). Closing the checkout, or a payment that fails, changes nothing (AF-01, AF-02).
 */
export function createBillingStore({
  billing,
  openCheckout,
  onLive,
  timers = WINDOW_TIMERS,
}: BillingStoreOptions): StoreApi<BillingState> {
  return createStore<BillingState>()((set, get) => {
    let poll: number | null = null;
    // Each read starts a new turn: only the latest one's answer shows.
    let turn = 0;

    const stopWaiting = () => {
      if (poll !== null) {
        timers.clearInterval(poll);
        poll = null;
      }
    };

    /** Shows `answer`; a pending payment whose subscription is now live ends, and sync goes on at once. */
    const show = (answer: AccountSubscription) => {
      const live = answer.subscription?.active === true;
      const wasPending = get().pending !== null;
      set({
        status: { state: 'loaded', paymentsEnabled: answer.paymentsEnabled, subscription: answer.subscription },
        live,
        ...(live ? { pending: null, error: null } : {}),
      });
      if (live && wasPending) {
        stopWaiting();
        onLive();
      }
    };

    const load = async () => {
      if (billing === null) {
        set({ status: { state: 'failed', code: 'no-server' } });
        return;
      }
      const mine = ++turn;
      if (get().status.state === 'idle') {
        set({ status: { state: 'loading' } });
      }
      try {
        const answer = await billing().read();
        if (mine === turn) {
          show(answer);
        }
      } catch (error) {
        // What was read before stays: a server out of reach does not take the plan away.
        if (mine === turn && get().status.state !== 'loaded') {
          set({ status: { state: 'failed', code: codeOf(error) } });
        }
      }
    };

    const waitForPayment = () => {
      stopWaiting();
      poll = timers.setInterval(() => {
        const pending = get().pending;
        if (pending === null) {
          stopWaiting();
          return;
        }
        if (timers.now - pending.since >= PENDING_TIMEOUT_MS) {
          stopWaiting();
          set({ pending: null });
          return;
        }
        void load();
      }, PENDING_POLL_MS);
    };

    return {
      status: { state: 'idle' },
      live: false,
      pending: null,
      starting: null,
      error: null,
      load,
      async subscribe(plan, period) {
        if (billing === null || openCheckout === null || get().starting !== null) {
          return;
        }
        if (get().live) {
          set({ error: 'subscription-exists' });
          return;
        }
        // The browser opens a window only at the click itself: it is prepared before the server is asked.
        const prepared = openCheckout();
        set({ starting: { plan, period }, error: null });
        try {
          const { checkoutUrl } = await billing().startCheckout(plan, period);
          await prepared.show(checkoutUrl);
          set({ starting: null, pending: { plan, period, since: timers.now } });
          waitForPayment();
        } catch (error) {
          prepared.cancel();
          set({ starting: null, error: codeOf(error) });
        }
      },
      changed(payload) {
        let subscription: SubscriptionView | null;
        try {
          subscription = parseSubscriptionChanged(payload);
        } catch {
          // A message this version does not read: the server says what the subscription is.
          void load();
          return;
        }
        const { status } = get();
        show({ paymentsEnabled: status.state === 'loaded' ? status.paymentsEnabled : true, subscription });
      },
      closedCheckout() {
        stopWaiting();
        set({ pending: null });
      },
      forget() {
        stopWaiting();
        turn += 1;
        set({ status: { state: 'idle' }, live: false, pending: null, starting: null, error: null });
      },
    };
  });
}
