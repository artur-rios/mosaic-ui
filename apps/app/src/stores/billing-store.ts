import {
  isMosaicError,
  parseSubscriptionChanged,
  PlanChangeRefusedError,
  type AccountSubscription,
  type BillingClient,
  type BillingPeriod,
  type PlanChangePreview,
  type PlanName,
  type SubscriptionView,
} from '@mosaic/core';
import { createStore, type StoreApi } from 'zustand/vanilla';

import type { BillingPageOpener } from '../platform/billing-page';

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

/** A change of plan the User picked, with what it would do once the server previewed it (UC-73 step 1). */
export interface PlanProposal {
  plan: PlanName;
  period: BillingPeriod;
  /** Null while the server is asked. */
  preview: PlanChangePreview | null;
}

/** A change applied at once by the payment provider, waiting for its event to show the plan (UC-73 step 2). */
export interface PendingChange {
  plan: PlanName;
  period: BillingPeriod;
  since: number;
}

/** Why the last change, preview or keep failed: the error's code, the plan it was for, and how much to delete. */
export interface ChangeFailure {
  code: string;
  plan: PlanName | null;
  excessBytes: number | null;
}

export interface BillingState {
  status: BillingStatus;
  /**
   * Whether the account's subscription accepts uploads now (FR-BL-02): its plan shows, and no Subscribe (AF-04). A
   * subscription suspended for a payment overdue (`Unpaid`) is not live, yet is paid in the customer area, not subscribed
   * to again (FR-BL-15).
   */
  live: boolean;
  pending: PendingPayment | null;
  /** The checkout being started now, before it opens. */
  starting: { plan: PlanName; period: BillingPeriod } | null;
  /** Why the last subscribe did not open a checkout, by code; null when it did, or none was asked for. */
  error: string | null;
  /** The change of plan being considered (UC-73); null when none is. */
  proposal: PlanProposal | null;
  /** A change of plan confirmed and being sent, or a scheduled one being kept. */
  changing: boolean;
  /** A change applied at once, until the subscription shows it. */
  pendingChange: PendingChange | null;
  /** Why the last change of plan, its preview or keeping the plan failed; null otherwise. */
  changeError: ChangeFailure | null;
  /**
   * When the server deletes the vault, once the subscription ended (UC-76 step 1), as last read; null while it is live,
   * or after the deletion.
   */
  vaultDeletesAt: string | null;
  /** When the server deleted the vault after the subscription ended (UC-76 step 3), as last read; null otherwise. */
  vaultDeletedAt: string | null;
  /** Whether the customer area is being opened now, before it shows (UC-74 step 1). */
  portalOpening: boolean;
  /** Why the customer area did not open, by code; null when it did, or none was asked for. */
  portalError: string | null;
  /** Whether the customer area was opened: the subscription is read again when the app comes back to the foreground. */
  portalOpened: boolean;
  /** Reads the subscription: at sign-in, on reconnecting, and while a payment is pending. */
  load: () => Promise<void>;
  /** Opens the checkout for `plan` and `period` (UC-72 steps 2 and 3); settles once it is open, or why not. */
  subscribe: (plan: PlanName, period: BillingPeriod) => Promise<void>;
  /** `SubscriptionChanged`'s payload, as the hub sent it (step 5). */
  changed: (payload: unknown) => void;
  /** The User closed the checkout, or it failed, without paying (AF-01, AF-02): the plans are offered again. */
  closedCheckout: () => void;
  /** Asks what a change to `plan` and `period` would do (UC-73 step 1); the proposal holds it, or the error says why not. */
  propose: (plan: PlanName, period: BillingPeriod) => Promise<void>;
  /** The User did not confirm the change. */
  cancelProposal: () => void;
  /** Makes the proposed change: at once, waited for until the subscription shows it, or scheduled (steps 2 and 3). */
  confirmChange: () => Promise<void>;
  /** Keeps the plan, clearing a scheduled change (AF-04). */
  keep: () => Promise<void>;
  /**
   * Opens the customer area from a new session link (UC-74 step 1): the card, bills, refunds, cancelling, and a bill
   * overdue (FR-BL-15); settles once it is open, or why not.
   */
  openPortal: () => Promise<void>;
  /** The app came back to the foreground: after the customer area was opened, what was done there is read (AF-01). */
  returned: () => void;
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
  billing:
    | (() => Pick<BillingClient, 'read' | 'startCheckout' | 'previewChange' | 'changePlan' | 'keepPlan' | 'openPortal'>)
    | null;
  /**
   * Prepares where the checkout or the customer area shows, at the User's click (a browser opens a tab only then),
   * before the server answers; null where neither can be opened.
   */
  openBillingPage: BillingPageOpener | null;
  /** Told once a pending payment's subscription is live: sync uploads what waited for it (step 5). */
  onLive: () => void;
  timers?: BillingTimers;
}

function codeOf(error: unknown): string {
  return isMosaicError(error) ? error.code : 'unexpected';
}

function changeFailure(error: unknown, plan: PlanName | null): ChangeFailure {
  return {
    code: codeOf(error),
    plan,
    excessBytes: error instanceof PlanChangeRefusedError ? error.excessBytes : null,
  };
}

/**
 * Subscribing to a plan (UC-72): the account's subscription, the checkout opened for a plan, and the payment pending
 * until the subscription arrives, live (`SubscriptionChanged`) or read again (on reconnecting, and every few seconds
 * while pending). Closing the checkout, or a payment that fails, changes nothing (AF-01, AF-02). Changing the plan
 * (UC-73): its preview, the change confirmed, a change at once waited for as a payment is, and keeping the plan.
 * Managing billing (UC-74): the customer area opened from a new session link each time, never kept, and the
 * subscription read again when the app comes back from it.
 */
export function createBillingStore({
  billing,
  openBillingPage,
  onLive,
  timers = WINDOW_TIMERS,
}: BillingStoreOptions): StoreApi<BillingState> {
  return createStore<BillingState>()((set, get) => {
    let poll: number | null = null;
    // Each read starts a new turn: only the latest one's answer shows.
    let turn = 0;
    // Each proposal too: a preview the User moved on from does not show.
    let proposals = 0;

    const stopWaiting = () => {
      if (poll !== null) {
        timers.clearInterval(poll);
        poll = null;
      }
    };

    /** Whether `subscription` shows the change applied at once. */
    const shows = (subscription: SubscriptionView | null, change: PendingChange) =>
      subscription?.plan === change.plan && subscription.period === change.period;

    /**
     * Shows `answer`; a pending payment whose subscription is now live ends, and sync goes on at once; a pending change
     * the subscription now shows ends too.
     */
    const show = (answer: AccountSubscription) => {
      const live = answer.subscription?.active === true;
      const wasPending = get().pending !== null;
      const change = get().pendingChange;
      const changed = change !== null && shows(answer.subscription, change);
      set({
        status: { state: 'loaded', paymentsEnabled: answer.paymentsEnabled, subscription: answer.subscription },
        // Subscribed again (AF-01), the deletion date goes; the deletion itself stays until the vault is uploaded again.
        vaultDeletesAt: live ? null : (answer.vaultDeletesAt ?? null),
        vaultDeletedAt: answer.vaultDeletedAt ?? null,
        live,
        ...(live ? { pending: null, error: null } : {}),
        ...(changed ? { pendingChange: null } : {}),
      });
      if ((live && wasPending) || changed) {
        stopWaiting();
      }
      if (live && wasPending) {
        onLive();
      }
    };

    /** Shows `subscription` as the server answered it, keeping whether payments are on. */
    const showSubscription = (subscription: SubscriptionView | null) => {
      const { status, vaultDeletesAt, vaultDeletedAt } = get();
      show({
        paymentsEnabled: status.state === 'loaded' ? status.paymentsEnabled : true,
        subscription,
        vaultDeletesAt,
        vaultDeletedAt,
      });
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

    /** Reads the subscription every few seconds while a payment or a change at once is pending, for an hour at most. */
    const waitForPayment = () => {
      stopWaiting();
      poll = timers.setInterval(() => {
        const since = get().pending?.since ?? get().pendingChange?.since;
        if (since === undefined) {
          stopWaiting();
          return;
        }
        if (timers.now - since >= PENDING_TIMEOUT_MS) {
          stopWaiting();
          set({ pending: null, pendingChange: null });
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
      proposal: null,
      changing: false,
      pendingChange: null,
      changeError: null,
      vaultDeletesAt: null,
      vaultDeletedAt: null,
      portalOpening: false,
      portalError: null,
      portalOpened: false,
      load,
      async subscribe(plan, period) {
        if (billing === null || openBillingPage === null || get().starting !== null) {
          return;
        }
        if (get().live) {
          set({ error: 'subscription-exists' });
          return;
        }
        // The browser opens a window only at the click itself: it is prepared before the server is asked.
        const prepared = openBillingPage('checkout');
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
        showSubscription(subscription);
        // The message carries the subscription alone, not when the server deletes the vault (UC-76 step 1): an ended
        // one is read once more for it. One suspended for a payment overdue is not deleted (FR-BL-15).
        if (subscription?.status === 'Ended' && get().vaultDeletesAt === null) {
          void load();
        }
      },
      closedCheckout() {
        stopWaiting();
        set({ pending: null });
      },
      async propose(plan, period) {
        if (billing === null || get().changing) {
          return;
        }
        const mine = ++proposals;
        set({ proposal: { plan, period, preview: null }, changeError: null });
        try {
          const preview = await billing().previewChange(plan, period);
          if (mine === proposals) {
            set({ proposal: { plan, period, preview } });
          }
        } catch (error) {
          if (mine === proposals) {
            set({ proposal: null, changeError: changeFailure(error, plan) });
          }
        }
      },
      cancelProposal() {
        proposals += 1;
        set({ proposal: null });
      },
      async confirmChange() {
        const proposal = get().proposal;
        if (billing === null || proposal?.preview == null || get().changing) {
          return;
        }
        const { plan, period } = proposal;
        set({ changing: true, changeError: null });
        try {
          const made = await billing().changePlan(plan, period);
          set({ changing: false, proposal: null });
          if (made.when === 'Now') {
            const change = { plan, period, since: timers.now };
            const { status } = get();
            // The provider's event may have reached the hub before the server's answer did.
            if (!shows(status.state === 'loaded' ? status.subscription : null, change)) {
              set({ pendingChange: change });
              waitForPayment();
            }
          } else {
            showSubscription(made.subscription);
          }
        } catch (error) {
          set({ changing: false, proposal: null, changeError: changeFailure(error, plan) });
        }
      },
      async keep() {
        if (billing === null || get().changing) {
          return;
        }
        set({ changing: true, changeError: null, proposal: null });
        try {
          const subscription = await billing().keepPlan();
          set({ changing: false });
          showSubscription(subscription);
        } catch (error) {
          set({ changing: false, changeError: changeFailure(error, null) });
        }
      },
      async openPortal() {
        if (billing === null || openBillingPage === null || get().portalOpening) {
          return;
        }
        // The browser opens a window only at the click itself: it is prepared before the server is asked.
        const prepared = openBillingPage('customer-area');
        set({ portalOpening: true, portalError: null });
        try {
          const { url } = await billing().openPortal();
          await prepared.show(url);
          set({ portalOpening: false, portalOpened: true });
        } catch (error) {
          prepared.cancel();
          set({ portalOpening: false, portalError: codeOf(error) });
        }
      },
      returned() {
        if (get().portalOpened) {
          void load();
        }
      },
      forget() {
        stopWaiting();
        turn += 1;
        proposals += 1;
        set({
          status: { state: 'idle' },
          live: false,
          pending: null,
          starting: null,
          error: null,
          proposal: null,
          changing: false,
          pendingChange: null,
          changeError: null,
          vaultDeletesAt: null,
          vaultDeletedAt: null,
          portalOpening: false,
          portalError: null,
          portalOpened: false,
        });
      },
    };
  });
}
