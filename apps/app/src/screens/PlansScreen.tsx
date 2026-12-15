import {
  BILLING_PERIODS,
  formatByteSize,
  PLAN_LABELS,
  type BillingPeriod,
  type PlanName,
  type ServerOffer,
  type SubscriptionView,
} from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { PlansTable } from '../public-pages/PlansTable';
import type { BillingState } from '../stores/billing-store';
import type { PlansState, PlansStatus } from '../stores/plans-store';
import { PRICES_PATH, REFUND_POLICY_PATH, TERMS_PATH } from './paths';

const UNREACHABLE = 'The plans cannot be shown now: the server cannot be reached.';

const FAILURES: Readonly<Record<string, string>> = {
  'remote-unavailable': UNREACHABLE,
  'remote-timeout': UNREACHABLE,
};

function limitText(bytes: number | null): string {
  return bytes === null ? 'No limit' : formatByteSize(bytes);
}

/** Why a checkout did not open, by the error's code (UC-72 AF-02, AF-04, AF-05): nothing was charged. */
const CHECKOUT_FAILURES: Readonly<Record<string, string>> = {
  'subscription-exists': 'This account already has a plan. Changing the plan comes later.',
  'payments-disabled': 'This server takes no payments, so there is no plan to subscribe to.',
  'checkout-unavailable': 'The checkout cannot be opened now: Paddle cannot be reached. Try again later.',
  'too-many-attempts': 'Too many checkouts were started. Wait a while and try again.',
  'remote-unavailable': 'The server cannot be reached. Try again when it is back.',
  'remote-timeout': 'The server cannot be reached. Try again when it is back.',
  'checkout-not-opened': 'The checkout could not be opened on this device.',
};

function periodText(period: BillingPeriod | null): string {
  return period === null ? '' : `, ${period.toLowerCase()}`;
}

function choiceText(plan: PlanName, period: BillingPeriod | null): string {
  return `${PLAN_LABELS[plan]}${periodText(period)}`;
}

const STATUS_TEXT: Readonly<Record<SubscriptionView['status'], string>> = {
  Active: 'active',
  PastDue: 'past due: Paddle is retrying the payment',
  Cancelled: 'cancelled: it ends at the end of the period paid',
  Ended: 'ended',
};

/** The account's live plan (UC-72 step 5, AF-04): nothing to subscribe to. */
function CurrentPlan({ subscription }: { subscription: SubscriptionView }) {
  const endsAt = subscription.currentPeriodEndsAt === null ? null : new Date(subscription.currentPeriodEndsAt);
  return (
    <p>
      Your plan: {choiceText(subscription.plan, subscription.period)} ({STATUS_TEXT[subscription.status]}).
      {endsAt === null || Number.isNaN(endsAt.getTime())
        ? null
        : ` ${subscription.status === 'Cancelled' ? 'Ends' : 'Renews'} on ${endsAt.toLocaleDateString()}.`}
    </p>
  );
}

/**
 * Subscribing (UC-72): that syncing needs a plan, a Subscribe per plan and period (step 1), the payment pending once the
 * checkout opened (step 4) and why one did not open; or, with a plan, the plan and no Subscribe (AF-04).
 */
function Subscribe({ offer, billing }: { offer: ServerOffer; billing: StoreApi<BillingState> }) {
  const status = useStore(billing, (state) => state.status);
  const live = useStore(billing, (state) => state.live);
  const pending = useStore(billing, (state) => state.pending);
  const starting = useStore(billing, (state) => state.starting);
  const error = useStore(billing, (state) => state.error);
  const subscribe = useStore(billing, (state) => state.subscribe);
  const closedCheckout = useStore(billing, (state) => state.closedCheckout);

  const subscription = status.state === 'loaded' ? status.subscription : null;
  if (live && subscription !== null) {
    return (
      <section aria-labelledby="subscription-heading">
        <h2 id="subscription-heading">Your subscription</h2>
        <CurrentPlan subscription={subscription} />
      </section>
    );
  }
  return (
    <section aria-labelledby="subscription-heading">
      <h2 id="subscription-heading">Subscribe</h2>
      <p>
        Syncing through this server needs a plan. Until you subscribe, the vault keeps working on this device, and your
        changes wait here to sync.
      </p>
      <p>The payment is made in Paddle&apos;s checkout, which opens apart from Mosaic: Mosaic never sees your card.</p>
      {pending === null ? null : (
        <div role="status">
          <p>
            Waiting for Paddle to confirm the payment for {choiceText(pending.plan, pending.period)}. This updates on
            its own once it is confirmed.
          </p>
          <button type="button" onClick={closedCheckout}>
            I closed the checkout without paying
          </button>
        </div>
      )}
      {starting === null ? null : <p role="status">Opening the checkout…</p>}
      {error === null ? null : (
        <p role="alert">
          {CHECKOUT_FAILURES[error] ?? 'The checkout could not be started. Try again later.'} Nothing was charged.
        </p>
      )}
      <ul className="subscribe-choices">
        {offer.plans.map(({ plan }) => (
          <li key={plan}>
            {BILLING_PERIODS.map((period) => (
              <button
                key={period}
                type="button"
                aria-label={`Subscribe to ${choiceText(plan, period)}`}
                disabled={starting !== null}
                onClick={() => {
                  void subscribe(plan, period);
                }}
              >
                {choiceText(plan, period)}
              </button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Offer({ offer, billing }: { offer: ServerOffer; billing: StoreApi<BillingState> | undefined }) {
  if (!offer.paymentsEnabled) {
    // A self-hosted server (AF-01, FR-BL-14): no plans, only what it holds every account to.
    return (
      <>
        <p>This server takes no payments, so it has no plans.</p>
        <dl className="account-details">
          <dt>Storage per account</dt>
          <dd>{limitText(offer.limits?.quotaBytes ?? null)}</dd>
          <dt>Largest item</dt>
          <dd>{limitText(offer.limits?.itemBytes ?? null)}</dd>
        </dl>
      </>
    );
  }
  return (
    <>
      <PlansTable plans={offer.plans} caption="This server's plans, in US dollars and Brazilian reais" />
      {offer.usdBeforeTax ? <p>Prices in US dollars are before tax, which Paddle adds where it is due.</p> : null}
      <p>
        See the <Link to={PRICES_PATH}>prices</Link>, the <Link to={TERMS_PATH}>terms</Link> and the{' '}
        <Link to={REFUND_POLICY_PATH}>refund policy</Link>.
      </p>
      {billing === undefined ? null : <Subscribe offer={offer} billing={billing} />}
    </>
  );
}

function PlansBody({
  status,
  retry,
  billing,
}: {
  status: PlansStatus;
  retry: () => void;
  billing: StoreApi<BillingState> | undefined;
}) {
  switch (status.state) {
    case 'idle':
    case 'loading':
      return <p role="status">Loading the plans…</p>;
    case 'loaded':
      return <Offer offer={status.offer} billing={billing} />;
    case 'failed':
      if (status.code === 'no-server') {
        return <p role="alert">This vault is not kept on a Mosaic server, so there are no plans to show.</p>;
      }
      return (
        <>
          <p role="alert">{FAILURES[status.code] ?? 'The plans cannot be shown now. Try again later.'}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </>
      );
  }
}

/**
 * The plans of the server the vault is kept through (UC-71), from the account screen: with payments, the plans with
 * their storage, largest item and prices (step 3); without, no plans and the server's limits (AF-01); unreachable, that
 * they cannot be shown now (AF-02). With the account's subscription, subscribing to a plan (UC-72).
 */
export function PlansScreen({ store, billing }: { store: StoreApi<PlansState>; billing?: StoreApi<BillingState> }) {
  const status = useStore(store, (state) => state.status);
  const load = useStore(store, (state) => state.load);
  const loadBilling = billing?.getState().load;

  useEffect(() => {
    void load();
    void loadBilling?.();
  }, [load, loadBilling]);

  return (
    <section aria-labelledby="plans-heading">
      <h1 id="plans-heading">Plans</h1>
      <PlansBody
        billing={billing}
        status={status}
        retry={() => {
          void load();
        }}
      />
    </section>
  );
}
