import {
  BILLING_PERIODS,
  formatBytes,
  formatCharge,
  isCheckoutUrl,
  MosaicError,
  PLAN_CATALOG,
  PLAN_LABELS,
  PLAN_NAMES,
  RemoteBadResponseError,
  type AccountSubscription,
  type BillingPeriod,
  type PlanChangePreview,
  type PlanChangeTiming,
  type PlanCharge,
  type PlanName,
  type SubscriptionView,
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

export interface ChangePlanOptions {
  /** The plan as typed, as for `mosaic subscribe`. */
  plan: string;
  /** `monthly` or `yearly`, any case. */
  period: string;
  /** Change without asking to confirm. */
  yes?: boolean;
  /** False with --no-input: nobody is asked, so --yes is needed. */
  input: boolean;
}

/**
 * `mosaic subscription change --json`'s shape: the server, the plan and period moved to, when it applies, what Paddle
 * charges now and from the renewal, and the subscription with its scheduled change (null for a change at once).
 */
export interface ChangePlanReport {
  server: string;
  plan: PlanName;
  period: BillingPeriod;
  when: PlanChangeTiming;
  effectiveAt: string | null;
  chargeNow: PlanCharge | null;
  renewal: PlanCharge | null;
  subscription: SubscriptionView | null;
}

/** `mosaic subscription keep --json`'s shape: the server, and the subscription without a scheduled change. */
export interface KeepPlanReport {
  server: string;
  subscription: SubscriptionView | null;
}

/** The User did not confirm the change of plan at the terminal: nothing changed. */
export class PlanChangeCancelledError extends MosaicError {
  constructor() {
    super('plan-change-cancelled', 'Nothing changed.');
  }
}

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
  const scheduled = current.scheduledChange;
  return [
    `Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT[current.status]}).`,
    ...(current.currentPeriodEndsAt === null
      ? []
      : [`${current.status === 'Cancelled' ? 'Ends' : 'Renews'}: ${current.currentPeriodEndsAt}`]),
    ...(scheduled === null
      ? []
      : [
          `Changes to ${choiceText(scheduled.plan, scheduled.period)} ${scheduled.effectiveAt === null ? 'at the renewal' : `on ${scheduled.effectiveAt}`}.`,
          ...(scheduled.excessBytes === null
            ? []
            : [
                `Your data is ${formatBytes(scheduled.excessBytes)} more than ${PLAN_LABELS[scheduled.plan]} holds: delete at least ${formatBytes(scheduled.excessBytes)} before then, or keep your plan: \`mosaic subscription keep\`.`,
              ]),
        ]),
  ].join('\n');
}

/** The Pix mandate authorizes one amount (UC-73 AF-01): a changed amount is authorized again at the renewal. */
const PIX_RENEWAL =
  'At the renewal, Paddle asks you to authorize the new amount with Pix; until you do, the subscription shows as past due.';

const EACH: Readonly<Record<BillingPeriod, string>> = { Monthly: 'each month', Yearly: 'each year' };

function storageOf(plan: PlanName): number {
  return PLAN_CATALOG.find((offer) => offer.plan === plan)?.storageBytes ?? 0;
}

/** What a previewed change does, as the CLI asks about it (UC-73 step 1). */
function previewText(preview: PlanChangePreview, current: SubscriptionView | null): string[] {
  const now =
    preview.chargeNow === null ? 'nothing is charged now' : `${formatCharge(preview.chargeNow)} is charged now`;
  const then = preview.renewal === null ? '' : `, then ${formatCharge(preview.renewal)} ${EACH[preview.period]}`;
  const from = preview.renewal?.at ?? null;
  const lines = [
    preview.when === 'Now'
      ? `Applies now: ${now}${then}${from === null ? '' : ` from ${from}`}.`
      : `Applies at the renewal${preview.effectiveAt === null ? '' : ` on ${preview.effectiveAt}`}: ${now}${then}.`,
  ];
  if (current?.paysWithPix === true) {
    lines.push(PIX_RENEWAL);
  } else if (
    preview.when === 'Renewal' &&
    preview.period === 'Monthly' &&
    current?.period === 'Yearly' &&
    storageOf(preview.plan) > storageOf(current.plan)
  ) {
    lines.push(`To get the space now, change to ${choiceText(preview.plan, 'Yearly')}.`);
  }
  return lines;
}

/**
 * `mosaic subscription change <plan> --period monthly|yearly` (UC-73): the server previews the change, which a person at
 * a terminal confirms (or --yes does), then makes it: at once, charged by Paddle and applied by its notification, or
 * scheduled for the renewal. Without a terminal, or with --no-input, and without --yes, it fails naming --yes before
 * anything is sent (FR-CL-10). A refusal names why, exit 8 (`data-too-large` says how much to delete, AF-02); Paddle
 * out of reach is exit 6.
 */
export async function changePlan(
  services: Services,
  options: ChangePlanOptions,
  warn: Warn,
): Promise<ChangePlanReport> {
  const plan = planOf(options.plan);
  if (plan === null) {
    throw new UsageError(`Name a plan: ${PLAN_NAMES.map((name) => name.toLowerCase()).join(', ')}.`);
  }
  const period = periodOf(options.period);
  if (period === null) {
    throw new UsageError('Pass --period monthly or --period yearly.');
  }
  const ask = options.yes !== true;
  if (ask && (!options.input || !services.terminal.interactive)) {
    throw new UsageError('Changing the plan asks you to confirm. Pass --yes to change it without asking.');
  }
  const { billing, server } = await billingOf(services, warn, 'there is no plan to change');
  const current = ask ? (await billing.read()).subscription : null;
  const preview = await billing.previewChange(plan, period);
  if (ask) {
    const answer = await services.terminal.ask(
      [...previewText(preview, current), `Change to ${choiceText(plan, period)}? [y/N] `].join('\n'),
    );
    if (!/^y(es)?$/iu.test(answer.trim())) {
      throw new PlanChangeCancelledError();
    }
  }
  const made = await billing.changePlan(plan, period);
  return {
    server,
    plan: made.plan,
    period: made.period,
    when: made.when,
    effectiveAt: made.effectiveAt,
    chargeNow: made.when === 'Now' ? preview.chargeNow : null,
    renewal: preview.renewal,
    subscription: made.subscription,
  };
}

export function formatChangePlan(report: ChangePlanReport): string {
  const choice = choiceText(report.plan, report.period);
  if (report.when === 'Now') {
    return [
      `Asked Paddle to change the plan to ${choice}${report.chargeNow === null ? '' : `, charging ${formatCharge(report.chargeNow)}`}.`,
      'The plan changes once Paddle confirms it: `mosaic subscription` shows it.',
    ].join('\n');
  }
  return [
    `Scheduled: ${choice} from ${report.effectiveAt ?? 'the renewal'}. Nothing is charged now.`,
    'Until then your plan stays as it is; `mosaic subscription keep` keeps it.',
  ].join('\n');
}

/** `mosaic subscription keep` (UC-73 AF-04): keeps the plan, clearing a scheduled change; nothing scheduled is the same. */
export async function keepPlan(services: Services, warn: Warn): Promise<KeepPlanReport> {
  const { billing, server } = await billingOf(services, warn, 'there is no plan to keep');
  return { server, subscription: await billing.keepPlan() };
}

export function formatKeepPlan(report: KeepPlanReport): string {
  const current = report.subscription;
  return current === null
    ? 'There is no subscription, so there is no change to clear.'
    : `Your plan stays ${choiceText(current.plan, current.period)}: no change is scheduled.`;
}
