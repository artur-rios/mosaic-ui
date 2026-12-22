import {
  BILLING_PERIODS,
  CHECKOUT_URL_MAX_LENGTH,
  formatBytes,
  formatPrice,
  isBillingUrl,
  MosaicError,
  PLAN_CATALOG,
  PLAN_LABELS,
  PLAN_NAMES,
  RemoteBadResponseError,
  type AccountSubscription,
  type BillingPeriod,
  type PlanChangePreview,
  type PlanChangeTiming,
  type PlanName,
  type PlanPrice,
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
 * `mosaic subscribe --json`'s shape: kept within a major version (NFR-24). The server, the plan and period chosen, the
 * checkout's id and its address to open, and whether a browser was opened at it.
 */
export interface SubscribeReport {
  server: string;
  plan: PlanName;
  period: BillingPeriod;
  checkoutId: string;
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
 * `mosaic subscription change --json`'s shape: the server, the plan and period moved to, when it applies, the new
 * price in each currency it is sold in (null when the server has none), and the subscription with its scheduled change
 * (null for a change at once).
 */
export interface ChangePlanReport {
  server: string;
  plan: PlanName;
  period: BillingPeriod;
  when: PlanChangeTiming;
  effectiveAt: string | null;
  price: PlanPrice | null;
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
export function planOf(typed: string): PlanName | null {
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
 * `mosaic subscribe <plan> --period monthly|yearly` (UC-72): the server starts the hosted checkout for the plan, with
 * the account's public identifier alone, and the CLI prints its address, opening it in the browser at a terminal. The
 * card is entered on the checkout only (BR-67). With a plan already live, the server refuses and so does the CLI
 * (`subscription-exists`, AF-04); with a payment overdue, it is paid rather than subscribed to again
 * (`subscription-unpaid`); a server without payments says so (`payments-disabled`); payments out of reach is
 * `checkout-unavailable` (AF-02). An address that is not https on a host name is never printed or opened.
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
  const { checkoutId, checkoutUrl } = await billing.startCheckout(plan, period);
  if (!isBillingUrl(checkoutUrl, CHECKOUT_URL_MAX_LENGTH)) {
    throw new RemoteBadResponseError();
  }
  const browserOpened = options.openBrowser ? await services.openUrl(checkoutUrl) : false;
  return { server, plan, period, checkoutId, checkoutUrl, browserOpened };
}

export function formatSubscribe(report: SubscribeReport): string {
  return [
    `Open this address to pay for ${choiceText(report.plan, report.period)}, on the checkout:`,
    report.checkoutUrl,
    ...(report.browserOpened ? ['It was opened in your browser.'] : []),
    'The plan starts once the payment is confirmed: `mosaic subscription` shows it, and sync goes on then.',
  ].join('\n');
}

/** `mosaic subscription` (UC-72 step 5): the account's subscription now, as the server reads it. */
export async function subscription(services: Services, warn: Warn): Promise<SubscriptionReport> {
  const { billing, server } = await billingOf(services, warn, 'there is no subscription to show');
  return { server, ...(await billing.read()) };
}

const STATUS_TEXT = {
  Active: 'active',
  PastDue: 'payment late: it is being retried',
  Unpaid: 'payment overdue: syncing is paused',
  Cancelled: 'cancelled: it ends at the end of the period paid',
  Ended: 'ended',
} as const;

/** Where the card, bills, refunds and cancelling are: the customer area, opened by `mosaic subscription portal`. */
const PORTAL_COMMAND = '`mosaic subscription portal`';

/** `now` is when a cancelled plan's end is read, the computer's clock by default. */
export function formatSubscription(report: SubscriptionReport, now = Date.now()): string {
  if (!report.paymentsEnabled) {
    return `The server at ${report.server} takes no payments, so there is nothing to subscribe to.`;
  }
  const current = report.subscription;
  // The server deleted the vault after the subscription ended (UC-76 step 3): uploaded again from a full device.
  const deleted =
    (report.vaultDeletedAt ?? null) === null
      ? []
      : [
          `The server deleted its copy of the vault on ${dayText(report.vaultDeletedAt ?? '')}, after the subscription ended. Your data stays on this computer.`,
          current?.active === true
            ? 'Upload it again from a full device with `mosaic vault upload-again`.'
            : 'Subscribe again, then upload it again from a full device with `mosaic vault upload-again`.',
        ];
  const deletesAt = report.vaultDeletesAt ?? null;
  if (!current?.active && (deleted.length > 0 || deletesAt !== null || current?.status === 'Ended')) {
    // The subscription ended (UC-76 step 2): what stopped, what stays, and the day the server deletes its copy.
    return [
      ...(current === null
        ? []
        : [`Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT[current.status]}).`]),
      ...(deleted.length > 0
        ? deleted
        : [
            'The subscription ended, so syncing stopped. Your data stays on this computer.',
            deletesAt === null
              ? 'The server deletes its copy of the vault 30 days after the end.'
              : `The server deletes its copy of the vault on ${dayText(deletesAt)}.`,
            'Subscribe again with `mosaic subscribe <plan> --period monthly|yearly`, or move the vault with `mosaic move` before then.',
          ]),
    ].join('\n');
  }
  if (current?.status === 'Unpaid') {
    // Suspended for a payment overdue (FR-BL-15): paid in the customer area, never deleted meanwhile.
    return [
      `Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT.Unpaid}).`,
      'A payment of the subscription is overdue: syncing is paused and changes stay on this computer. Nothing is deleted.',
      `Pay it in the customer area: ${PORTAL_COMMAND}.`,
      ...deleted,
    ].join('\n');
  }
  if (!current?.active) {
    return [
      ...(current === null
        ? []
        : [`Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT[current.status]}).`]),
      `Syncing through this server needs a plan: changes stay on this computer until you subscribe.`,
      'Subscribe with `mosaic subscribe <plan> --period monthly|yearly`; `mosaic plans` lists the plans.',
    ].join('\n');
  }
  if (current.source === 'Grant') {
    // A grant (UC-77): the owner gave it, so nothing renews, is paid or refunded; it ends on its day, or never.
    return [
      `Plan: ${PLAN_LABELS[current.plan]}, granted by the server's owner.`,
      current.currentPeriodEndsAt === null ? 'No end.' : `Ends: ${dayText(current.currentPeriodEndsAt)}`,
      ...deleted,
    ].join('\n');
  }
  const scheduled = current.scheduledChange;
  const endsAt = current.currentPeriodEndsAt === null ? Number.NaN : Date.parse(current.currentPeriodEndsAt);
  // A cancelled plan ends once the payment provider ends it, at the end of the period paid or a little after.
  const cancelledPast = current.status === 'Cancelled' && endsAt <= now;
  return [
    `Plan: ${choiceText(current.plan, current.period)} (${STATUS_TEXT[current.status]}).`,
    ...(current.currentPeriodEndsAt === null
      ? []
      : cancelledPast
        ? [
            `The period paid ended on ${dayText(current.currentPeriodEndsAt)}: the subscription ends shortly, once the payment is settled. Syncing goes on until then.`,
          ]
        : [`${current.status === 'Cancelled' ? 'Ends' : 'Renews'}: ${current.currentPeriodEndsAt}`]),
    ...(current.status === 'PastDue'
      ? [
          `The latest payment is late and being retried: syncing goes on. Check your card in the customer area: ${PORTAL_COMMAND}.`,
        ]
      : []),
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
    ...deleted,
  ].join('\n');
}

/** A date the server sent, as the day it falls on, in UTC. */
function dayText(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString().slice(0, 10);
}

const EACH: Readonly<Record<BillingPeriod, string>> = { Monthly: 'each month', Yearly: 'each year' };

function storageOf(plan: PlanName): number {
  return PLAN_CATALOG.find((offer) => offer.plan === plan)?.storageBytes ?? 0;
}

/**
 * What a previewed change does (UC-73 step 1), by the payment provider's timing, which the server answers: at once, what
 * is charged to the card; at the renewal, nothing now. Then the new price each period, in every currency it is sold in.
 */
function previewText(preview: PlanChangePreview, current: SubscriptionView | null): string[] {
  const applies =
    preview.when === 'Renewal'
      ? `Applies at the renewal${preview.effectiveAt === null ? '' : ` on ${preview.effectiveAt}`}: nothing is charged now.`
      : preview.period === 'Yearly' && current?.period === 'Monthly'
        ? 'Applies now: the year is charged to your card, less a credit for the unused part of this month.'
        : 'Applies now: the difference for the rest of this period is charged to your card.';
  const then =
    preview.price === null || preview.price.amounts.length === 0
      ? ''
      : ` Then ${formatPrice(preview.price)} ${EACH[preview.period]}.`;
  const lines = [`${applies}${then}`];
  if (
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
 * a terminal confirms (or --yes does), then makes it: at once, charged and applied by the payment provider, or
 * scheduled for the renewal. Without a terminal, or with --no-input, and without --yes, it fails naming --yes before
 * anything is sent (FR-CL-10). A refusal names why, exit 8 (`data-too-large` says how much to delete, AF-02); payments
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
    price: preview.price,
    subscription: made.subscription,
  };
}

export function formatChangePlan(report: ChangePlanReport): string {
  const choice = choiceText(report.plan, report.period);
  if (report.when === 'Now') {
    return [
      `Changed the plan to ${choice}: it applies now, and the difference is charged to your card.`,
      'The plan changes once the payment is confirmed: `mosaic subscription` shows it.',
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

export interface PortalOptions {
  /** Whether to open it in the browser: at a terminal, without `--json` or `--no-browser`. */
  openBrowser: boolean;
}

/**
 * `mosaic subscription portal --json`'s shape: the server, the customer area's session link, and whether a browser was
 * opened at it. The link works for a while only, and is never kept.
 */
export interface PortalReport {
  server: string;
  url: string;
  browserOpened: boolean;
}

/**
 * `mosaic subscription portal` (UC-74): the server asks the payment provider for a session link of its customer area,
 * with its own id of the customer alone, and the CLI prints it, opening it in the browser at a terminal. There the card,
 * bills, receipts, refunds (within 7 days of a payment, BR-68) and cancelling are managed, and a bill overdue is paid
 * (FR-BL-15). An account without a paid subscription is refused (`no-paid-subscription`, exit 8); payments out of reach
 * is `portal-unavailable` (exit 6). A link that is not https on a host name is never printed or opened.
 */
export async function portal(services: Services, options: PortalOptions, warn: Warn): Promise<PortalReport> {
  const { billing, server } = await billingOf(services, warn, 'there is no billing to manage');
  const { url } = await billing.openPortal();
  if (!isBillingUrl(url)) {
    throw new RemoteBadResponseError();
  }
  const browserOpened = options.openBrowser ? await services.openUrl(url) : false;
  return { server, url, browserOpened };
}

export function formatPortal(report: PortalReport): string {
  return [
    'Open this address for your card, bills, receipts, refunds and cancelling, in the customer area:',
    report.url,
    ...(report.browserOpened ? ['It was opened in your browser.'] : []),
    'Within 7 days of a payment you can ask for its refund there: it is refunded in full and the subscription ends at once.',
    'This link works for a short while only: run `mosaic subscription portal` again for a new one. What you change there reaches Mosaic in a moment: `mosaic subscription` shows it.',
  ].join('\n');
}
