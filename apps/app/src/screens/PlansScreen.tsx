import {
  BILLING_PERIODS,
  formatByteSize,
  formatBytes,
  formatPrice,
  PLAN_LABELS,
  planChangeRefusalText,
  type BillingPeriod,
  type PlanChangePreview,
  type PlanChangeRefusal,
  type PlanName,
  type ServerOffer,
  type SubscriptionView,
} from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { endedStateOf, SubscriptionEnded } from '../app/SubscriptionEnded';
import { PlansTable } from '../public-pages/PlansTable';
import type { BillingState, ChangeFailure, PlanProposal } from '../stores/billing-store';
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
  'subscription-exists': 'This account already has a plan. Change the plan instead.',
  'payments-disabled': 'This server takes no payments, so there is no plan to subscribe to.',
  'subscription-unpaid':
    'A payment of this subscription is overdue: pay it in the customer area instead of subscribing again.',
  'checkout-unavailable': 'The checkout cannot be opened now: payments cannot be reached. Try again later.',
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
  PastDue: 'payment late: it is being retried',
  Unpaid: 'payment overdue: syncing is paused',
  Cancelled: 'cancelled: it ends at the end of the period paid',
  Ended: 'ended',
};

/**
 * The account's plan (UC-72 step 5, AF-04), live or suspended for a payment overdue: nothing to subscribe to. A
 * cancelled one ends once the payment provider ends it, at the end of the period paid or a little after (§4.9.2): past
 * that date it still syncs, and says so.
 */
function CurrentPlan({ subscription, now }: { subscription: SubscriptionView; now: () => number }) {
  const endsAt = subscription.currentPeriodEndsAt === null ? null : new Date(subscription.currentPeriodEndsAt);
  if (subscription.source === 'Grant') {
    // A grant (UC-77): the server's owner gave it, so it never renews; it ends on its day, or never.
    return (
      <p className="card plan-current">
        Your plan: {PLAN_LABELS[subscription.plan]}, granted by the server&apos;s owner.
        {endsAt === null || Number.isNaN(endsAt.getTime()) ? ' No end.' : ` Ends on ${endsAt.toLocaleDateString()}.`}
      </p>
    );
  }
  const plan = choiceText(subscription.plan, subscription.period);
  const known = endsAt !== null && !Number.isNaN(endsAt.getTime());
  if (subscription.status === 'Cancelled' && known && endsAt.getTime() <= now()) {
    return (
      <p className="card plan-current">
        Your plan: {plan} (cancelled). The period paid ended on {endsAt.toLocaleDateString()}: the subscription ends
        shortly, once the payment is settled. Syncing goes on until then.
      </p>
    );
  }
  return (
    <p className="card plan-current">
      Your plan: {plan} ({STATUS_TEXT[subscription.status]}).
      {!known || subscription.status === 'Unpaid'
        ? null
        : ` ${subscription.status === 'Cancelled' ? 'Ends' : 'Renews'} on ${endsAt.toLocaleDateString()}.`}
    </p>
  );
}

function dateText(at: string | null): string | null {
  const date = at === null ? null : new Date(at);
  return date === null || Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** Why a change of plan, its preview or keeping the plan failed, by the error's code; nothing changed. */
const CHANGE_FAILURES: Readonly<Record<string, string>> = {
  'too-many-attempts': 'Too many changes of plan were asked for. Wait a while and try again.',
  'remote-unavailable': 'The server cannot be reached. Nothing changed. Try again when it is back.',
  'remote-timeout': 'The server cannot be reached. Nothing changed. Try again when it is back.',
  'payments-disabled': 'This server takes no payments, so there is no plan to change.',
  'agent-device-refused': 'An agent device cannot change the plan. Use a full device.',
};

const REFUSALS = new Set<string>([
  'plan-invalid',
  'no-paid-subscription',
  'grant',
  'subscription-past-due',
  'subscription-unpaid',
  'subscription-cancelled',
  'change-scheduled',
  'plan-current',
  'data-too-large',
  'change-refused',
  'billing-unavailable',
]);

function changeFailureText({ code, plan, excessBytes }: ChangeFailure): string {
  if (code === 'data-too-large' && plan !== null && excessBytes !== null) {
    return `Your data does not fit ${PLAN_LABELS[plan]}: delete at least ${formatBytes(excessBytes)} first, then change the plan.`;
  }
  if (REFUSALS.has(code)) {
    return planChangeRefusalText(code as PlanChangeRefusal, excessBytes);
  }
  return CHANGE_FAILURES[code] ?? 'The plan could not be changed. Nothing changed. Try again later.';
}

function storageOf(offer: ServerOffer, plan: PlanName): number {
  return offer.plans.find((candidate) => candidate.plan === plan)?.storageBytes ?? 0;
}

const EACH: Readonly<Record<BillingPeriod, string>> = { Monthly: 'each month', Yearly: 'each year' };

/**
 * What a previewed change does (step 1), by the payment provider's timing, which the server answers: at once, what is
 * charged to the card (the difference for the rest of the period, or a year less a credit for the month unused); at the
 * renewal, nothing now. Then the new price each period, in every currency it is sold in; the subscription pays in one.
 */
function Confirmation({
  offer,
  subscription,
  proposal,
  preview,
  billing,
}: {
  offer: ServerOffer;
  subscription: SubscriptionView;
  proposal: PlanProposal;
  preview: PlanChangePreview;
  billing: StoreApi<BillingState>;
}) {
  const changing = useStore(billing, (state) => state.changing);
  const confirmChange = useStore(billing, (state) => state.confirmChange);
  const cancelProposal = useStore(billing, (state) => state.cancelProposal);
  const effectiveOn = dateText(preview.effectiveAt);
  const longer = preview.period === 'Yearly' && subscription.period === 'Monthly';
  const applies =
    preview.when === 'Now'
      ? longer
        ? 'Applies now: the year is charged to your card, less a credit for the unused part of this month.'
        : 'Applies now: the difference for the rest of this period is charged to your card.'
      : `Applies at the renewal${effectiveOn === null ? '' : ` on ${effectiveOn}`}: nothing is charged now.`;
  const then =
    preview.price === null || preview.price.amounts.length === 0
      ? null
      : ` Then ${formatPrice(preview.price)} ${EACH[preview.period]}.`;
  // A bigger plan that waits only for its shorter period: the longer one gets the space at once.
  const longerNow =
    preview.when === 'Renewal' &&
    preview.period === 'Monthly' &&
    subscription.period === 'Yearly' &&
    storageOf(offer, preview.plan) > storageOf(offer, subscription.plan);
  return (
    <div role="group" aria-label="Confirm the change" className="card">
      <p>Change to {choiceText(proposal.plan, proposal.period)}?</p>
      <p>
        {applies}
        {then}
      </p>
      {longerNow ? <p>To get the space now, change to {choiceText(preview.plan, 'Yearly')}.</p> : null}
      <button
        type="button"
        className="button-primary"
        disabled={changing}
        onClick={() => {
          void confirmChange();
        }}
      >
        Confirm
      </button>
      <button type="button" disabled={changing} onClick={cancelProposal}>
        Cancel
      </button>
    </div>
  );
}

/** Why the plan cannot be changed here, for a subscription that is not an active paid one; null when it can. */
function unchangeable(subscription: SubscriptionView): string | null {
  if (subscription.source === 'Grant') {
    return "This plan was given by the server's owner, who changes it.";
  }
  switch (subscription.status) {
    case 'PastDue':
      return planChangeRefusalText('subscription-past-due', null);
    case 'Unpaid':
      return planChangeRefusalText('subscription-unpaid', null);
    case 'Cancelled':
      return 'The subscription is cancelled: it ends with the period paid, and its plan cannot be changed.';
    default:
      return null;
  }
}

/**
 * Changing the plan (UC-73): every other plan and period (step 1), the preview to confirm, a change at once waited for
 * (step 2), or a scheduled one with Keep my plan (AF-04) and how much to delete before it (AF-03).
 */
function ChangePlan({
  offer,
  subscription,
  billing,
}: {
  offer: ServerOffer;
  subscription: SubscriptionView;
  billing: StoreApi<BillingState>;
}) {
  const proposal = useStore(billing, (state) => state.proposal);
  const changing = useStore(billing, (state) => state.changing);
  const pendingChange = useStore(billing, (state) => state.pendingChange);
  const changeError = useStore(billing, (state) => state.changeError);
  const propose = useStore(billing, (state) => state.propose);
  const keep = useStore(billing, (state) => state.keep);

  const reason = unchangeable(subscription);
  if (reason !== null) {
    return <p>{reason}</p>;
  }
  const scheduled = subscription.scheduledChange;
  const failure = changeError === null ? null : <p role="alert">{changeFailureText(changeError)}</p>;
  if (scheduled !== null) {
    const on = dateText(scheduled.effectiveAt);
    return (
      <section aria-labelledby="change-heading">
        <h3 id="change-heading">Scheduled change</h3>
        <p>
          Changes to {choiceText(scheduled.plan, scheduled.period)}
          {on === null ? ' at the renewal' : ` on ${on}`}. Until then, your plan stays as it is.
        </p>
        {scheduled.excessBytes === null ? null : (
          <p role="alert">
            Your data is {formatBytes(scheduled.excessBytes)} more than {PLAN_LABELS[scheduled.plan]} holds: delete at
            least {formatBytes(scheduled.excessBytes)}
            {on === null ? '' : ` before ${on}`}, or keep your plan. Otherwise, uploads stop at the renewal until the
            data fits.
          </p>
        )}
        {failure}
        <button
          type="button"
          disabled={changing}
          onClick={() => {
            void keep();
          }}
        >
          Keep my plan
        </button>
      </section>
    );
  }
  return (
    <section aria-labelledby="change-heading">
      <h3 id="change-heading">Change the plan</h3>
      <p>
        A bigger plan for the same period, or yearly from monthly, applies at once, and its difference is charged then.
        A smaller plan, or monthly from yearly, applies at the renewal. You pay in your subscription&apos;s currency.
      </p>
      {pendingChange === null ? null : (
        <p role="status">
          Waiting for the payment to confirm the change to {choiceText(pendingChange.plan, pendingChange.period)}. This
          updates on its own once it is confirmed.
        </p>
      )}
      {failure}
      {proposal === null ? null : proposal.preview === null ? (
        <p role="status">Asking what the change to {choiceText(proposal.plan, proposal.period)} would do…</p>
      ) : (
        <Confirmation
          offer={offer}
          subscription={subscription}
          proposal={proposal}
          preview={proposal.preview}
          billing={billing}
        />
      )}
      <ul className="subscribe-choices">
        {offer.plans.map(({ plan }) => (
          <li key={plan} className="card">
            {BILLING_PERIODS.filter((period) => plan !== subscription.plan || period !== subscription.period).map(
              (period) => (
                <button
                  key={period}
                  type="button"
                  aria-label={`Change to ${choiceText(plan, period)}`}
                  disabled={changing || proposal !== null || pendingChange !== null}
                  onClick={() => {
                    void propose(plan, period);
                  }}
                >
                  {choiceText(plan, period)}
                </button>
              ),
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Why the customer area did not open, by the error's code (UC-74). */
const PORTAL_FAILURES: Readonly<Record<string, string>> = {
  'portal-unavailable': 'The customer area cannot be opened now: payments cannot be reached. Try again later.',
  'portal-not-opened': 'The customer area could not be opened on this device.',
  'too-many-attempts': 'The customer area was opened too many times. Wait a while and try again.',
  'remote-unavailable': 'The server cannot be reached. Try again when it is back.',
  'remote-timeout': 'The server cannot be reached. Try again when it is back.',
  'no-paid-subscription': 'This account has no paid subscription to manage.',
  'payments-disabled': 'This server takes no payments, so there is no billing to manage.',
  'agent-device-refused': 'An agent device cannot manage billing. Use a full device.',
};

/**
 * Managing billing in the payment provider's customer area (UC-74): the card, bills, receipts, refunds and cancelling,
 * from a session link the server asks for at the click (step 1). A payment late is retried and syncing goes on; one
 * overdue pauses syncing until it is paid there (FR-BL-15). A refund is asked for there within 7 days of a payment
 * (BR-68): it says one can be asked for, and what follows.
 */
function ManageBilling({ subscription, billing }: { subscription: SubscriptionView; billing: StoreApi<BillingState> }) {
  const opening = useStore(billing, (state) => state.portalOpening);
  const portalError = useStore(billing, (state) => state.portalError);
  const openPortal = useStore(billing, (state) => state.openPortal);
  const unpaid = subscription.status === 'Unpaid';
  return (
    <section aria-labelledby="billing-heading">
      <h3 id="billing-heading">Billing</h3>
      <p>Your card, bills, receipts, refunds and cancelling are in the customer area, which opens apart from Mosaic.</p>
      {subscription.status === 'PastDue' ? (
        <p>The latest payment is late and being retried: syncing goes on. Check your card in the customer area.</p>
      ) : null}
      {unpaid ? (
        <p role="alert">
          A payment is overdue, so syncing is paused: your changes stay on your devices, and nothing is deleted. Pay the
          bill in the customer area and syncing goes on.
        </p>
      ) : null}
      {opening ? <p role="status">Opening the customer area…</p> : null}
      {portalError === null ? null : (
        <p role="alert">{PORTAL_FAILURES[portalError] ?? 'The customer area could not be opened. Try again later.'}</p>
      )}
      <button
        type="button"
        className={unpaid ? 'button-primary' : undefined}
        disabled={opening}
        onClick={() => {
          void openPortal();
        }}
      >
        {unpaid ? 'Pay the overdue bill' : 'Manage billing'}
      </button>
      <p>
        Within 7 days of a payment you can ask for its refund there: it is refunded in full and the subscription ends at
        once. See the <Link to={REFUND_POLICY_PATH}>refund policy</Link>.
      </p>
    </section>
  );
}

/**
 * Subscribing (UC-72): that syncing needs a plan, a Subscribe per plan and period (step 1), the payment pending once the
 * checkout opened (step 4) and why one did not open; or, with a plan, the plan, no Subscribe (AF-04), and changing it
 * (UC-73).
 */
function Subscribe({
  offer,
  billing,
  now,
}: {
  offer: ServerOffer;
  billing: StoreApi<BillingState>;
  now: () => number;
}) {
  const status = useStore(billing, (state) => state.status);
  const live = useStore(billing, (state) => state.live);
  const pending = useStore(billing, (state) => state.pending);
  const starting = useStore(billing, (state) => state.starting);
  const error = useStore(billing, (state) => state.error);
  const subscribe = useStore(billing, (state) => state.subscribe);
  const closedCheckout = useStore(billing, (state) => state.closedCheckout);
  const vaultDeletesAt = useStore(billing, (state) => state.vaultDeletesAt);
  const vaultDeletedAt = useStore(billing, (state) => state.vaultDeletedAt);

  const subscription = status.state === 'loaded' ? status.subscription : null;
  // A subscription suspended for a payment overdue is not live, yet it is paid, not subscribed to again (FR-BL-15).
  if (subscription !== null && (live || subscription.status === 'Unpaid')) {
    return (
      <section aria-labelledby="subscription-heading">
        <h2 id="subscription-heading">Your subscription</h2>
        <CurrentPlan subscription={subscription} now={now} />
        <ChangePlan offer={offer} subscription={subscription} billing={billing} />
        {subscription.source === 'Paid' ? <ManageBilling subscription={subscription} billing={billing} /> : null}
      </section>
    );
  }
  // The subscription ended (UC-76): what that left, and subscribing again (AF-01).
  const ended = endedStateOf({ status, live, vaultDeletesAt, vaultDeletedAt });
  return (
    <section aria-labelledby="subscription-heading">
      <h2 id="subscription-heading">{ended.kind === 'none' ? 'Subscribe' : 'Subscribe again'}</h2>
      {ended.kind === 'none' ? (
        <p>
          Syncing through this server needs a plan. Until you subscribe, the vault keeps working on this device, and
          your changes wait here to sync.
        </p>
      ) : (
        <SubscriptionEnded ended={ended} onPlans />
      )}
      <p>The payment is made on the checkout, which opens apart from Mosaic: Mosaic never sees your card.</p>
      {pending === null ? null : (
        <div role="status">
          <p>
            Waiting for the payment for {choiceText(pending.plan, pending.period)} to be confirmed. This updates on its
            own once it is confirmed.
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
          <li key={plan} className="card">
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

function Offer({
  offer,
  billing,
  now,
}: {
  offer: ServerOffer;
  billing: StoreApi<BillingState> | undefined;
  now: () => number;
}) {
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
      <PlansTable plans={offer.plans} caption="This server's plans" />
      <p>You pay in Brazilian reais or US dollars, as your billing country decides, by card.</p>
      <p>
        See the <Link to={PRICES_PATH}>prices</Link>, the <Link to={TERMS_PATH}>terms</Link> and the{' '}
        <Link to={REFUND_POLICY_PATH}>refund policy</Link>.
      </p>
      {billing === undefined ? null : <Subscribe offer={offer} billing={billing} now={now} />}
    </>
  );
}

function PlansBody({
  status,
  retry,
  billing,
  now,
}: {
  status: PlansStatus;
  retry: () => void;
  billing: StoreApi<BillingState> | undefined;
  now: () => number;
}) {
  switch (status.state) {
    case 'idle':
    case 'loading':
      return (
        <p role="status" className="state-note">
          Loading the plans…
        </p>
      );
    case 'loaded':
      return <Offer offer={status.offer} billing={billing} now={now} />;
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
 * they cannot be shown now (AF-02). With the account's subscription, subscribing to a plan (UC-72), changing it (UC-73)
 * and managing its billing in the customer area (UC-74). `now` is the clock a cancelled plan's end is read on.
 */
export function PlansScreen({
  store,
  billing,
  now = Date.now,
}: {
  store: StoreApi<PlansState>;
  billing?: StoreApi<BillingState>;
  now?: () => number;
}) {
  const status = useStore(store, (state) => state.status);
  const load = useStore(store, (state) => state.load);
  const loadBilling = billing?.getState().load;

  useEffect(() => {
    void load();
    void loadBilling?.();
  }, [load, loadBilling]);

  return (
    <section className="screen-steps" aria-labelledby="plans-heading">
      <h1 id="plans-heading">Plans</h1>
      <PlansBody
        billing={billing}
        now={now}
        status={status}
        retry={() => {
          void load();
        }}
      />
    </section>
  );
}
