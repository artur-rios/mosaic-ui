import {
  BILLING_PERIODS,
  isCheckoutUrl,
  MosaicError,
  PLAN_LABELS,
  PLAN_NAMES,
  RemoteBadResponseError,
  type AccountSubscription,
  type BillingPeriod,
  type PlanName,
} from '@mosaic/core';

import { UsageError } from '../output';
import { requireSecureStorage } from '../platform/secure-storage';
import { SERVER_URL_OVERRIDE, type CliBilling, type Services } from '../services';
import { requireServerKeeping } from './keeping';
import { deviceSessionsIn } from './session';

type Warn = (code: string, message: string) => void;

export interface SubscribeOptions {
  /** The plan as typed: `sync`, `sync-plus` or `syncplus`, `sync-pro` or `syncpro`, any case. */
  plan: string;
  /** `monthly` or `yearly`, any case. */
  period: string;
  /** Whether to open the checkout in the browser: at a terminal, without `--json` or `--no-browser`. */
  openBrowser: boolean;
}

/**
 * `mosaic subscribe --json`'s shape: kept within a major version (NFR-24). The server, the plan and period chosen,
 * Paddle's transaction, the checkout's address to open, and whether a browser was opened at it.
 */
export interface SubscribeReport {
  server: string;
  plan: PlanName;
  period: BillingPeriod;
  transactionId: string;
  checkoutUrl: string;
  browserOpened: boolean;
}

/** `mosaic subscription --json`'s shape: the server, whether it takes payments, and the account's subscription. */
export type SubscriptionReport = AccountSubscription & { server: string };

/** The plan named as typed, or null for none of them. */
function planOf(typed: string): PlanName | null {
  const wanted = typed.toLowerCase().replace(/[-_\s]/gu, '');
  return PLAN_NAMES.find((plan) => plan.toLowerCase() === wanted) ?? null;
}

function periodOf(typed: string): BillingPeriod | null {
  return BILLING_PERIODS.find((period) => period.toLowerCase() === typed.toLowerCase()) ?? null;
}

function choiceText(plan: PlanName, period: BillingPeriod | null): string {
  return `${PLAN_LABELS[plan]}${period === null ? '' : `, ${period.toLowerCase()}`}`;
}

/** The account's subscription on the CLI's server, with its device session, renewed as it needs (UC-05). */
async function billingOf(
  services: Services,
  warn: Warn,
  what: string,
): Promise<{ billing: CliBilling; server: string }> {
  requireServerKeeping(services, what);
  const { billing, sessions: anonymous, serverUrl } = services;
  if (billing === null || anonymous === null || serverUrl === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to subscribe through: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  const storage = requireSecureStorage(await services.chooseSecureStorage(warn));
  const sessions = deviceSessionsIn(services, storage, (renewalToken) => anonymous().renewSession(renewalToken));
  return { billing: billing(sessions), server: serverUrl };
}

/**
 * `mosaic subscribe <plan> --period monthly|yearly` (UC-72): the server starts Paddle's checkout for the plan, with the
 * account's public identifier alone, and the CLI prints its address, opening it in the browser at a terminal. The card
 * or Pix is entered in Paddle's checkout only (BR-67). With a plan already live, the server refuses and so does the CLI
 * (`subscription-exists`, AF-04); a server without payments says so (`payments-disabled`); Paddle out of reach is
 * `checkout-unavailable` (AF-02).
 */
export async function subscribe(services: Services, options: SubscribeOptions, warn: Warn): Promise<SubscribeReport> {
  const plan = planOf(options.plan);
  if (plan === null) {
    throw new UsageError(`Name a plan: ${PLAN_NAMES.map((name) => name.toLowerCase()).join(', ')}.`);
  }
  const period = periodOf(options.period);
  if (period === null) {
    throw new UsageError('Pass --period monthly or --period yearly.');
  }
  const { billing, server } = await billingOf(services, warn, 'there is no plan to subscribe to');
  const { transactionId, checkoutUrl } = await billing.startCheckout(plan, period);
  if (!isCheckoutUrl(checkoutUrl, transactionId)) {
    throw new RemoteBadResponseError();
  }
  const browserOpened = options.openBrowser ? await services.openUrl(checkoutUrl) : false;
  return { server, plan, period, transactionId, checkoutUrl, browserOpened };
}

export function formatSubscribe(report: SubscribeReport): string {
  return [
    `Open this address to pay for ${choiceText(report.plan, report.period)}, in Paddle's checkout:`,
    report.checkoutUrl,
    ...(report.browserOpened ? ['It was opened in your browser.'] : []),
    'The plan starts once Paddle confirms the payment: `mosaic subscription` shows it, and sync goes on then.',
  ].join('\n');
}

/** `mosaic subscription` (UC-72 step 5): the account's subscription now, as the server reads it. */
export async function subscription(services: Services, warn: Warn): Promise<SubscriptionReport> {
  const { billing, server } = await billingOf(services, warn, 'there is no subscription to show');
  return { server, ...(await billing.read()) };
}

const STATUS_TEXT = {
  Active: 'active',
  PastDue: 'past due: Paddle is retrying the payment',
  Cancelled: 'cancelled: it ends at the end of the period paid',
  Ended: 'ended',
} as const;

export function formatSubscription(report: SubscriptionReport): string {
  if (!report.paymentsEnabled) {
    return `The server at ${report.server} takes no payments, so there is nothing to subscribe to.`;
  }
  const current = report.subscription;
  if (!current?.active) {
    return [
      ...(current === null
        ? []
        : [`Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT[current.status]}).`]),
      `Syncing through this server needs a plan: changes stay on this computer until you subscribe.`,
      'Subscribe with `mosaic subscribe <plan> --period monthly|yearly`; `mosaic plans` lists the plans.',
    ].join('\n');
  }
  return [
    `Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT[current.status]}).`,
    ...(current.currentPeriodEndsAt === null
      ? []
      : [`${current.status === 'Cancelled' ? 'Ends' : 'Renews'}: ${current.currentPeriodEndsAt}`]),
  ].join('\n');
}
