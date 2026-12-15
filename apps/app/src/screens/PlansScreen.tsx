import {
  BILLING_PERIODS,
  formatByteSize,
  formatBytes,
  formatCharge,
  PADDLE_BUYER_SUPPORT_URL,
  PLAN_LABELS,
  planChangeRefusalText,
  refundWindowEnd,
  type BillingPeriod,
  type PlanChangePreview,
  type PlanChangeRefusal,
  type PlanName,
  type PortalLink,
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
  if (subscription.source === 'Grant') {
    // A grant (UC-77): the server's owner gave it, so it never renews; it ends on its day, or never.
    return (
      <p>
        Your plan: {PLAN_LABELS[subscription.plan]}, granted by the server&apos;s owner.
        {endsAt === null || Number.isNaN(endsAt.getTime()) ? ' No end.' : ` Ends on ${endsAt.toLocaleDateString()}.`}
      </p>
    );
  }
  return (
    <p>
      Your plan: {choiceText(subscription.plan, subscription.period)} ({STATUS_TEXT[subscription.status]}).
      {endsAt === null || Number.isNaN(endsAt.getTime())
        ? null
        : ` ${subscription.status === 'Cancelled' ? 'Ends' : 'Renews'} on ${endsAt.toLocaleDateString()}.`}
    </p>
  );
}

function dateText(at: string | null): string | null {
  const date = at === null ? null : new Date(at);
  return date === null || Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

/** The Pix mandate authorizes one amount (UC-73 AF-01): a changed amount is authorized again at the renewal. */
const PIX_RENEWAL =
  'At the renewal, Paddle asks you to authorize the new amount with Pix; until you do, the subscription shows as past due.';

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
  'subscription-cancelled',
  'change-scheduled',
  'plan-current',
  'data-too-large',
  'renewal-in-progress',
  'payment-declined',
  'paddle-unavailable',
  'plan-change-unavailable',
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

/** What a previewed change does (step 1): when it applies, what is charged now and from then, Pix's own step. */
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
  const now =
    preview.chargeNow === null ? 'nothing is charged now' : `${formatCharge(preview.chargeNow)} is charged now`;
  const renewal = preview.renewal === null ? null : formatCharge(preview.renewal);
  const renewsOn = dateText(preview.renewal?.at ?? preview.effectiveAt);
  const effectiveOn = dateText(preview.effectiveAt);
  const then =
    renewal === null
      ? ''
      : preview.when === 'Now'
        ? `, then ${renewal} ${EACH[preview.period]}${renewsOn === null ? '' : ` from ${renewsOn}`}`
        : `, then ${renewal} ${EACH[preview.period]}`;
  // A bigger plan that waits only for its shorter period: the longer one gets the space at once (D).
  const longerNow =
    preview.when === 'Renewal' &&
    !subscription.paysWithPix &&
    preview.period === 'Monthly' &&
    subscription.period === 'Yearly' &&
    storageOf(offer, preview.plan) > storageOf(offer, subscription.plan);
  return (
    <div role="group" aria-label="Confirm the change">
      <p>Change to {choiceText(proposal.plan, proposal.period)}?</p>
      <p>
        {preview.when === 'Now'
          ? `Applies now: ${now}${then}.`
          : `Applies at the renewal${effectiveOn === null ? '' : ` on ${effectiveOn}`}: ${now}${then}.`}
      </p>
      {subscription.paysWithPix ? <p>{PIX_RENEWAL}</p> : null}
      {longerNow ? <p>To get the space now, change to {choiceText(preview.plan, 'Yearly')}.</p> : null}
      <button
        type="button"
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
      return 'Paddle is retrying a payment. Change the plan once it is paid.';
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
        A bigger plan applies at once, charging the difference for the rest of the period. A smaller plan, or monthly
        from yearly, applies at the renewal.
      </p>
      {pendingChange === null ? null : (
        <p role="status">
          Waiting for Paddle to confirm the change to {choiceText(pendingChange.plan, pendingChange.period)}. This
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
          <li key={plan}>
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

/** Why Paddle's customer portal did not open, by the error's code (UC-74). */
const PORTAL_FAILURES: Readonly<Record<string, string>> = {
  'portal-unavailable': "Paddle's customer portal cannot be opened now: Paddle cannot be reached. Try again later.",
  'portal-not-opened': "Paddle's customer portal could not be opened on this device.",
  'too-many-attempts': 'The portal was opened too many times. Wait a while and try again.',
  'remote-unavailable': 'The server cannot be reached. Try again when it is back.',
  'remote-timeout': 'The server cannot be reached. Try again when it is back.',
  'no-paid-subscription': 'This account has no paid subscription to manage.',
  'payments-disabled': 'This server takes no payments, so there is no billing to manage.',
  'agent-device-refused': 'An agent device cannot manage billing. Use a full device.',
};

/** The pages of the portal offered, and their buttons' names. */
const PORTAL_PAGES: readonly { link: PortalLink; name: string }[] = [
  { link: 'overview', name: 'Manage billing' },
  { link: 'updatePaymentMethod', name: 'Update the payment method' },
  { link: 'cancel', name: 'Cancel the subscription' },
];

/**
 * Asking for a refund within 14 days of the first payment (UC-74 AF-02): of Paddle, the merchant of record, through its
 * receipt or paddle.net, as the refund policy says. It says a refund can be asked for, never that one is given.
 */
function AskForRefund({ until, billing }: { until: Date; billing: StoreApi<BillingState> }) {
  const opensBuyerSupport = useStore(billing, (state) => state.opensBuyerSupport);
  const openBuyerSupport = useStore(billing, (state) => state.openBuyerSupport);
  return (
    <section aria-labelledby="refund-heading">
      <h4 id="refund-heading">Ask for a refund</h4>
      <p>
        Within 14 days of the first payment, until {until.toLocaleDateString()}, you can ask for a refund. Paddle sells
        the plans as the merchant of record, so you ask Paddle: through the link in the receipt Paddle emailed you, or
        at{' '}
        <a
          href={PADDLE_BUYER_SUPPORT_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => {
            // The installed apps open it in the system's browser, the shell checking it is paddle.net.
            if (opensBuyerSupport) {
              event.preventDefault();
              void openBuyerSupport();
            }
          }}
        >
          paddle.net
        </a>
        . Once the first payment is refunded, the subscription ends. See the{' '}
        <Link to={REFUND_POLICY_PATH}>refund policy</Link>.
      </p>
    </section>
  );
}

/**
 * Managing billing in Paddle's customer portal (UC-74): its overview, the payment method and cancelling, each from a
 * session the server asks Paddle for at the click (step 1); a past-due or Pix subscription pointed to the payment
 * method; and asking for a refund while the first payment is within 14 days (AF-02).
 */
function ManageBilling({
  subscription,
  billing,
  now,
}: {
  subscription: SubscriptionView;
  billing: StoreApi<BillingState>;
  now: () => number;
}) {
  const opening = useStore(billing, (state) => state.portalOpening);
  const portalError = useStore(billing, (state) => state.portalError);
  const fellBack = useStore(billing, (state) => state.portalFellBack);
  const missing = useStore(billing, (state) => state.portalMissing);
  const firstPaidAt = useStore(billing, (state) => state.firstPaidAt);
  const openPortal = useStore(billing, (state) => state.openPortal);

  const refundUntil = refundWindowEnd({ paymentsEnabled: true, subscription, firstPaidAt });
  const pages = PORTAL_PAGES.filter(
    ({ link }) => !missing.includes(link) && !(link === 'cancel' && subscription.status === 'Cancelled'),
  );
  return (
    <section aria-labelledby="billing-heading">
      <h3 id="billing-heading">Billing</h3>
      <p>
        The payment method, the invoices and cancelling are in Paddle&apos;s customer portal, which opens apart from
        Mosaic.
      </p>
      {subscription.status === 'PastDue' ? (
        <p>Paddle is retrying a payment. Update the payment method so it goes through.</p>
      ) : null}
      {subscription.paysWithPix && subscription.scheduledChange !== null ? (
        <p>
          At the renewal, Paddle asks you to authorize the new amount with Pix: update the payment method then, or the
          subscription shows as past due.
        </p>
      ) : null}
      {opening === null ? null : <p role="status">Opening Paddle&apos;s customer portal…</p>}
      {fellBack ? <p role="status">Paddle offered no direct link: choose it in the portal.</p> : null}
      {portalError === null ? null : (
        <p role="alert">
          {PORTAL_FAILURES[portalError] ?? "Paddle's customer portal could not be opened. Try again later."}
        </p>
      )}
      <ul className="subscribe-choices">
        {pages.map(({ link, name }) => (
          <li key={link}>
            <button
              type="button"
              disabled={opening !== null}
              onClick={() => {
                void openPortal(link);
              }}
            >
              {name}
            </button>
          </li>
        ))}
      </ul>
      {refundUntil !== null && now() < refundUntil.getTime() ? (
        <AskForRefund until={refundUntil} billing={billing} />
      ) : null}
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
  if (live && subscription !== null) {
    return (
      <section aria-labelledby="subscription-heading">
        <h2 id="subscription-heading">Your subscription</h2>
        <CurrentPlan subscription={subscription} />
        <ChangePlan offer={offer} subscription={subscription} billing={billing} />
        {subscription.source === 'Paddle' ? (
          <ManageBilling subscription={subscription} billing={billing} now={now} />
        ) : null}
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
      <PlansTable plans={offer.plans} caption="This server's plans, in US dollars and Brazilian reais" />
      {offer.usdBeforeTax ? <p>Prices in US dollars are before tax, which Paddle adds where it is due.</p> : null}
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
      return <p role="status">Loading the plans…</p>;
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
 * and managing its billing in Paddle's portal (UC-74). `now` is the clock the refund window is read on.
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
    <section aria-labelledby="plans-heading">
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
