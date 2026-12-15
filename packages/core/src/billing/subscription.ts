import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { MosaicError } from '../errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type Exchange } from '../remotes/server/server-client';
import { formatBytes } from '../sizes';
import { BILLING_PERIODS, PLAN_NAMES, type BillingPeriod, type PlanName } from './plans';

// The account's subscription (System Requirements Document §5.7) and subscribing to a plan (UC-72): the server starts
// Paddle's checkout, the app opens it, and the subscription arrives later from Paddle's notifications, told live as
// `SubscriptionChanged` and read with `GET /api/subscription`. No card, Pix key or other payment data passes through
// Mosaic (BR-67): only the plan, the period and the checkout's address. Changing the plan (UC-73) is the server's too:
// it previews what Paddle would charge, asks Paddle at once or schedules the change for the renewal, and keeps the
// plan when asked. Billing itself, the payment method, invoices and cancelling, is Paddle's customer portal (UC-74):
// the server answers a session's links, which the apps open and never keep.

/** Where a subscription comes from: Paddle, or a grant the Owner gave. */
export type SubscriptionSource = 'Paddle' | 'Grant';

export type SubscriptionStatus = 'Active' | 'PastDue' | 'Cancelled' | 'Ended';

const SOURCES: readonly SubscriptionSource[] = ['Paddle', 'Grant'];
const STATUSES: readonly SubscriptionStatus[] = ['Active', 'PastDue', 'Cancelled', 'Ended'];

/** A change waiting for the renewal (UC-73). */
export interface ScheduledChange {
  plan: PlanName;
  period: BillingPeriod | null;
  effectiveAt: string | null;
  /**
   * How much more the account stores than the smaller plan holds, within the server's warning days before the renewal
   * (AF-03); null otherwise.
   */
  excessBytes: number | null;
}

/** The account's subscription, as `SubscriptionChanged` and `GET /api/subscription` show it: nothing of Paddle's. */
export interface SubscriptionView {
  source: SubscriptionSource;
  plan: PlanName;
  /** Null for a grant. */
  period: BillingPeriod | null;
  status: SubscriptionStatus;
  /** Whether the server accepts the account's uploads now (FR-BL-02): it is live. */
  active: boolean;
  currentPeriodEndsAt: string | null;
  scheduledChange: ScheduledChange | null;
  paysWithPix: boolean;
}

/** `GET /api/subscription`: whether the server takes payments, and the account's subscription, if any. */
export interface AccountSubscription {
  paymentsEnabled: boolean;
  subscription: SubscriptionView | null;
  /** When the first payment was made, which starts the 14-day refund window (BR-68); null before one. */
  firstPaidAt: string | null;
  /**
   * When the server deletes the vault, once the subscription ended (UC-76 step 1): its end plus the retention. Null while
   * a subscription is live, or after the deletion.
   */
  vaultDeletesAt?: string | null;
  /** When the server deleted the vault after the subscription ended (UC-76 step 3); null while it holds it. */
  vaultDeletedAt?: string | null;
}

/** A checkout the server started (UC-72 step 2): Paddle's transaction and the checkout's address, which the app opens. */
export interface CheckoutStarted {
  transactionId: string;
  checkoutUrl: string;
}

/** The server takes no payments (UC-72 AF-05, FR-BL-14): there is nothing to subscribe to. */
export class PaymentsDisabledError extends MosaicError {
  constructor() {
    super('payments-disabled', 'This server takes no payments, so there is no plan to subscribe to.');
  }
}

/** The account already has a live subscription or a grant (UC-72 AF-04): changing the plan is another step (UC-73). */
export class SubscriptionExistsError extends MosaicError {
  constructor() {
    super('subscription-exists', 'This account already has a plan. Change the plan instead of subscribing again.');
  }
}

/** Paddle cannot be reached now (UC-72 AF-02): nothing was started, and subscribing can be tried again later. */
export class CheckoutUnavailableError extends MosaicError {
  constructor() {
    super('checkout-unavailable', 'The checkout cannot be opened now: Paddle cannot be reached. Try again later.');
  }
}

function record(json: unknown, what: string): Record<string, unknown> {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new TypeError(`The answer has no ${what}.`);
  }
  return json as Record<string, unknown>;
}

function oneOf<T extends string>(object: Record<string, unknown>, name: string, values: readonly T[]): T {
  const value = object[name];
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new TypeError(`The answer names an unknown ${name}.`);
  }
  return value as T;
}

function optionalOneOf<T extends string>(
  object: Record<string, unknown>,
  name: string,
  values: readonly T[],
): T | null {
  return object[name] === null || object[name] === undefined ? null : oneOf(object, name, values);
}

function optionalText(object: Record<string, unknown>, name: string): string | null {
  const value = object[name];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new TypeError(`The answer's ${name} is not text.`);
  }
  return value;
}

function flag(object: Record<string, unknown>, name: string): boolean {
  const value = object[name];
  if (typeof value !== 'boolean') {
    throw new TypeError(`The answer's ${name} is not true or false.`);
  }
  return value;
}

function optionalNumber(object: Record<string, unknown>, name: string): number | null {
  const value = object[name];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`The answer's ${name} is not a number.`);
  }
  return value;
}

function scheduledOf(json: unknown): ScheduledChange | null {
  if (json === null || json === undefined) {
    return null;
  }
  const change = record(json, 'scheduled change');
  return {
    plan: oneOf<PlanName>(change, 'plan', PLAN_NAMES),
    period: optionalOneOf<BillingPeriod>(change, 'period', BILLING_PERIODS),
    effectiveAt: optionalText(change, 'effectiveAt'),
    excessBytes: optionalNumber(change, 'excessBytes'),
  };
}

/** Reads a subscription as the server shows it; null for none; TypeError when it is not what the contract says. */
export function parseSubscriptionView(json: unknown): SubscriptionView | null {
  if (json === null || json === undefined) {
    return null;
  }
  const view = record(json, 'subscription');
  return {
    source: oneOf<SubscriptionSource>(view, 'source', SOURCES),
    plan: oneOf<PlanName>(view, 'plan', PLAN_NAMES),
    period: optionalOneOf<BillingPeriod>(view, 'period', BILLING_PERIODS),
    status: oneOf<SubscriptionStatus>(view, 'status', STATUSES),
    active: flag(view, 'active'),
    currentPeriodEndsAt: optionalText(view, 'currentPeriodEndsAt'),
    scheduledChange: scheduledOf(view.scheduledChange),
    paysWithPix: view.paysWithPix === true,
  };
}

/** Reads `GET /api/subscription`'s answer. */
export function parseAccountSubscription(json: unknown): AccountSubscription {
  const data = record(record(json, 'answer').data, 'data');
  return {
    paymentsEnabled: flag(data, 'paymentsEnabled'),
    subscription: parseSubscriptionView(data.subscription),
    firstPaidAt: optionalText(data, 'firstPaidAt'),
    vaultDeletesAt: optionalText(data, 'vaultDeletesAt'),
    vaultDeletedAt: optionalText(data, 'vaultDeletedAt'),
  };
}

/** Reads `SubscriptionChanged`'s payload (`{ subscription }`), as the hub sends it. */
export function parseSubscriptionChanged(payload: unknown): SubscriptionView | null {
  return parseSubscriptionView(record(payload, 'payload').subscription);
}

/** Paddle's transaction identifiers: `txn_` and 26 lowercase letters and digits. */
const TRANSACTION_ID = /^txn_[a-z\d]{26}$/u;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether `url` is a checkout address the apps open (UC-72 step 3): https (http only to this computer, for the
 * end-to-end tests), no user name or password, and exactly one `_ptxn`, Paddle's transaction identifier
 * `transactionId` when given. Anything else is never opened.
 */
export function isCheckoutUrl(url: string, transactionId?: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const secure = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && LOOPBACK.has(parsed.hostname));
  if (!secure || parsed.username !== '' || parsed.password !== '' || url.length > 2048) {
    return false;
  }
  const transactions = parsed.searchParams.getAll('_ptxn');
  const [only] = transactions;
  return (
    transactions.length === 1 &&
    only !== undefined &&
    TRANSACTION_ID.test(only) &&
    (transactionId === undefined || only === transactionId)
  );
}

/** When a change of plan applies (UC-73): at once, or at the renewal. */
export type PlanChangeTiming = 'Now' | 'Renewal';

const TIMINGS: readonly PlanChangeTiming[] = ['Now', 'Renewal'];

/** An amount Paddle charges, tax included, in the subscription's currency's lowest denomination (cents, centavos). */
export interface PlanCharge {
  amountMinor: number;
  /** ISO 4217, such as `USD` or `BRL`. */
  currency: string;
  /** When it is charged; null for now. */
  at: string | null;
}

/** What a change of plan would do (UC-73 step 1): when it applies and what is charged. */
export interface PlanChangePreview {
  plan: PlanName;
  period: BillingPeriod;
  when: PlanChangeTiming;
  /** When a change for the renewal applies; null for one at once. */
  effectiveAt: string | null;
  /** What is charged now; null when nothing is. */
  chargeNow: PlanCharge | null;
  /** What each renewal bills from then, and when the next is. */
  renewal: PlanCharge | null;
}

/** A change of plan made: asked of Paddle at once, or scheduled for the renewal with the subscription showing it. */
export interface PlanChangeMade {
  plan: PlanName;
  period: BillingPeriod;
  when: PlanChangeTiming;
  effectiveAt: string | null;
  /** The subscription with its scheduled change; null for a change at once, which Paddle's notification applies. */
  subscription: SubscriptionView | null;
}

/** Why the server refuses a change of plan, as `data.refusal.code` names it. */
export type PlanChangeRefusal =
  | 'plan-invalid'
  | 'no-paid-subscription'
  | 'grant'
  | 'subscription-past-due'
  | 'subscription-cancelled'
  | 'change-scheduled'
  | 'plan-current'
  | 'data-too-large'
  | 'renewal-in-progress'
  | 'payment-declined'
  | 'paddle-unavailable'
  | 'plan-change-unavailable';

const REFUSALS: readonly PlanChangeRefusal[] = [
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
];

/** The refusals that leave the plan as it was because Paddle or the server cannot be reached now: try again later. */
export const PLAN_CHANGE_UNAVAILABLE: readonly PlanChangeRefusal[] = ['paddle-unavailable', 'plan-change-unavailable'];

/** What a refusal of a change of plan means for the User, with how much to delete for `data-too-large` (AF-02). */
export function planChangeRefusalText(code: PlanChangeRefusal, excessBytes: number | null): string {
  switch (code) {
    case 'plan-invalid':
      return 'This server does not sell that plan.';
    case 'no-paid-subscription':
      return 'There is no paid subscription to change. Subscribe to a plan first.';
    case 'grant':
      return "This plan was given by the server's owner, who changes it.";
    case 'subscription-past-due':
      return 'Paddle is retrying a payment. Change the plan once it is paid.';
    case 'subscription-cancelled':
      return 'The subscription is cancelled and ends with the period paid. Subscribe again after it ends.';
    case 'change-scheduled':
      return 'A change is already scheduled for the renewal. Keep your plan first to choose another.';
    case 'plan-current':
      return 'That is your plan already.';
    case 'data-too-large':
      return `Your data does not fit that plan: delete at least ${formatBytes(excessBytes ?? 0)} first.`;
    case 'renewal-in-progress':
      return 'Paddle is renewing the subscription now. Try again after the renewal.';
    case 'payment-declined':
      return 'Paddle declined the payment. Nothing changed.';
    case 'paddle-unavailable':
      return 'Paddle cannot be reached now. Nothing changed. Try again later.';
    case 'plan-change-unavailable':
      return 'The plan cannot be changed right now. Nothing changed. Try again later.';
  }
}

/** The server refused a change of plan, or keeping the plan (UC-73), saying why; `code` is the refusal. */
export class PlanChangeRefusedError extends MosaicError {
  declare readonly code: PlanChangeRefusal;
  /** For `data-too-large`: what the account stores, the smaller plan's storage, and the least to delete (AF-02). */
  readonly storedBytes: number | null;
  readonly quotaBytes: number | null;
  readonly excessBytes: number | null;

  constructor(
    code: PlanChangeRefusal,
    sizes: { storedBytes?: number | null; quotaBytes?: number | null; excessBytes?: number | null } = {},
  ) {
    super(code, planChangeRefusalText(code, sizes.excessBytes ?? null));
    this.storedBytes = sizes.storedBytes ?? null;
    this.quotaBytes = sizes.quotaBytes ?? null;
    this.excessBytes = sizes.excessBytes ?? null;
  }
}

/** An amount Paddle charges as people read it in `locale` (this device's by default): `$4.67`, `R$ 39,90`. */
export function formatCharge(charge: PlanCharge, locale?: string): string {
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency: charge.currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(charge.amountMinor / 10 ** digits);
}

function chargeOf(json: unknown): PlanCharge | null {
  if (json === null || json === undefined) {
    return null;
  }
  const charge = record(json, 'charge');
  const amountMinor = optionalNumber(charge, 'amountMinor');
  const currency = optionalText(charge, 'currency');
  if (amountMinor === null || currency === null || !/^[A-Z]{3}$/u.test(currency)) {
    throw new TypeError('The answer has a charge without its amount or currency.');
  }
  return { amountMinor, currency, at: optionalText(charge, 'at') };
}

function dataOf(json: unknown): Record<string, unknown> {
  return record(record(json, 'answer').data, 'data');
}

function parsePreview(json: unknown): PlanChangePreview {
  const data = dataOf(json);
  return {
    plan: oneOf<PlanName>(data, 'plan', PLAN_NAMES),
    period: oneOf<BillingPeriod>(data, 'period', BILLING_PERIODS),
    when: oneOf<PlanChangeTiming>(data, 'when', TIMINGS),
    effectiveAt: optionalText(data, 'effectiveAt'),
    chargeNow: chargeOf(data.chargeNow),
    renewal: chargeOf(data.renewal),
  };
}

function parseChange(json: unknown): PlanChangeMade {
  const data = dataOf(json);
  return {
    plan: oneOf<PlanName>(data, 'plan', PLAN_NAMES),
    period: oneOf<BillingPeriod>(data, 'period', BILLING_PERIODS),
    when: oneOf<PlanChangeTiming>(data, 'when', TIMINGS),
    effectiveAt: optionalText(data, 'effectiveAt'),
    subscription: parseSubscriptionView(data.subscription),
  };
}

function parseKept(json: unknown): SubscriptionView | null {
  return parseSubscriptionView(dataOf(json).subscription);
}

/** The refusal `answer` carries in `data.refusal`, if it names one the apps know. */
function planChangeRefusal(answer: Exchange): PlanChangeRefusedError | null {
  try {
    const refusal = record(dataOf(JSON.parse(new TextDecoder().decode(answer.body))).refusal, 'refusal');
    const code = oneOf<PlanChangeRefusal>(refusal, 'code', REFUSALS);
    return new PlanChangeRefusedError(code, {
      storedBytes: optionalNumber(refusal, 'storedBytes'),
      quotaBytes: optionalNumber(refusal, 'quotaBytes'),
      excessBytes: optionalNumber(refusal, 'excessBytes'),
    });
  } catch {
    return null;
  }
}

function parseCheckout(json: unknown): CheckoutStarted {
  const data = record(record(json, 'answer').data, 'data');
  const transactionId = optionalText(data, 'transactionId');
  const checkoutUrl = optionalText(data, 'checkoutUrl');
  if (transactionId === null || checkoutUrl === null || !isCheckoutUrl(checkoutUrl, transactionId)) {
    throw new TypeError('The answer has no checkout address to open.');
  }
  return { transactionId, checkoutUrl };
}

/** The hosts of Paddle's customer portal, live and sandbox (UC-74): no other host's link is ever opened as the portal. */
export const PADDLE_PORTAL_HOSTS: readonly string[] = [
  'customer-portal.paddle.com',
  'sandbox-customer-portal.paddle.com',
];

/** The longest portal link opened: each carries a long token, still far shorter than this. */
export const PORTAL_URL_MAX_LENGTH = 4096;

/**
 * Whether `url` is a link of Paddle's customer portal the apps open (UC-74 step 1): https on one of
 * PADDLE_PORTAL_HOSTS, its default port, no user name or password, at most PORTAL_URL_MAX_LENGTH long.
 */
export function isPortalUrl(url: string): boolean {
  if (url.length > PORTAL_URL_MAX_LENGTH) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    PADDLE_PORTAL_HOSTS.includes(parsed.hostname) &&
    parsed.port === '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

/** Which page of the portal to open: its overview, cancelling the subscription, or updating its payment method. */
export type PortalLink = 'overview' | 'cancel' | 'updatePaymentMethod';

/**
 * A session of Paddle's customer portal (UC-74 step 1): its links, each letting its holder into the account's portal for
 * a while. They are opened at once and never kept. `cancel` and `updatePaymentMethod` are null when Paddle gave none.
 */
export interface PortalLinks {
  overview: string;
  cancel: string | null;
  updatePaymentMethod: string | null;
}

/** The account has no paid subscription to manage in Paddle's portal (UC-74): none, a grant, or one that ended. */
export class NoPaidSubscriptionError extends MosaicError {
  constructor() {
    super('no-paid-subscription', 'This account has no paid subscription to manage.');
  }
}

/** Paddle cannot be reached now, or gave no usable link: the portal was not opened, and can be tried again later. */
export class PortalUnavailableError extends MosaicError {
  constructor() {
    super(
      'portal-unavailable',
      "Paddle's customer portal cannot be opened now: Paddle cannot be reached. Try again later.",
    );
  }
}

function parsePortal(json: unknown): PortalLinks {
  const data = dataOf(json);
  const overview = optionalText(data, 'overview');
  if (overview === null || !isPortalUrl(overview)) {
    throw new TypeError("The answer has no link to Paddle's customer portal.");
  }
  const link = (name: string) => {
    const value = optionalText(data, name);
    return value !== null && isPortalUrl(value) ? value : null;
  };
  return { overview, cancel: link('cancel'), updatePaymentMethod: link('updatePaymentMethod') };
}

/** How long after the first payment a refund can be asked for (BR-68). */
export const REFUND_WINDOW_DAYS = 14;

/** Paddle's buyer support site, where a refund is asked of Paddle, the plans' merchant of record (UC-74 AF-02). */
export const PADDLE_BUYER_SUPPORT_URL = 'https://paddle.net';

/**
 * When the window to ask for a refund closes (UC-74 AF-02): REFUND_WINDOW_DAYS after the first payment of a paid
 * subscription that has not ended; null for a grant, an ended subscription, or before a first payment.
 */
export function refundWindowEnd(account: AccountSubscription): Date | null {
  const { subscription, firstPaidAt } = account;
  if (subscription?.source !== 'Paddle' || subscription.status === 'Ended' || firstPaidAt === null) {
    return null;
  }
  const paidAt = Date.parse(firstPaidAt);
  return Number.isNaN(paidAt) ? null : new Date(paidAt + REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * The account's subscription on the server (UC-72, UC-73, UC-74), with the device session: reading it, starting a
 * checkout for a plan, changing the plan, and opening Paddle's customer portal. A server that cannot be reached fails with RemoteUnavailableError or
 * RemoteTimeoutError.
 */
export class BillingClient {
  constructor(private readonly client: ServerClient) {}

  /** `GET /api/subscription`: the subscription now, as after a checkout (step 5) and on reconnecting. */
  read(): Promise<AccountSubscription> {
    return this.client.request('GET', 'api/subscription', { parse: parseAccountSubscription });
  }

  /**
   * `POST /api/subscription/checkout` (step 2): Paddle's checkout for `plan` and `period`, which the server creates
   * with the account's public identifier alone. PaymentsDisabledError (404), SubscriptionExistsError (409, AF-04),
   * CheckoutUnavailableError (503), AgentDeviceRefusedError (403), TooManyAttemptsError (429); any other refusal is
   * the server client's RemoteRefusedError.
   */
  async startCheckout(plan: PlanName, period: BillingPeriod): Promise<CheckoutStarted> {
    const answer = await this.client.exchange('POST', 'api/subscription/checkout', {
      body: new TextEncoder().encode(JSON.stringify({ plan, period })),
      contentType: 'application/json',
      serverErrors: 'answer',
    });
    switch (answer.status) {
      case 200:
        try {
          return parseCheckout(JSON.parse(new TextDecoder().decode(answer.body)));
        } catch (error) {
          throw new RemoteBadResponseError({ cause: error });
        }
      case 404:
        throw new PaymentsDisabledError();
      case 409:
        throw new SubscriptionExistsError();
      case 403:
        throw new AgentDeviceRefusedError('An agent device cannot subscribe. Use a full device.');
      case 503:
        throw new CheckoutUnavailableError();
      default: {
        if (answer.status >= 500) {
          throw new RemoteUnavailableError();
        }
        const refusal: RemoteRefusedError = ServerClient.refusal(answer);
        if (answer.status === 429) {
          throw new TooManyAttemptsError(refusal.retryAfterSeconds ?? 60);
        }
        throw refusal;
      }
    }
  }

  /**
   * `POST /api/subscription/change/preview` (UC-73 step 1): when a change to `plan` and `period` would apply and what
   * Paddle would charge. Refused as the change would be: PlanChangeRefusedError, and the errors of `changePlan`.
   */
  previewChange(plan: PlanName, period: BillingPeriod): Promise<PlanChangePreview> {
    return this.planChange('POST', 'api/subscription/change/preview', { plan, period }, parsePreview);
  }

  /**
   * `POST /api/subscription/change` (UC-73): a change that makes nothing smaller is asked of Paddle at once, and its
   * notification applies it (`when: 'Now'`); any other, or any paid with Pix, is scheduled for the renewal.
   * PlanChangeRefusedError names a refusal (400, 402, 409, 503); PaymentsDisabledError (404), AgentDeviceRefusedError
   * (403), TooManyAttemptsError (429).
   */
  changePlan(plan: PlanName, period: BillingPeriod): Promise<PlanChangeMade> {
    return this.planChange('POST', 'api/subscription/change', { plan, period }, parseChange);
  }

  /**
   * `DELETE /api/subscription/change` (UC-73 AF-04): keeps the plan, clearing a scheduled change; the subscription
   * after it. Nothing scheduled answers the same. Fails as `changePlan` does.
   */
  keepPlan(): Promise<SubscriptionView | null> {
    return this.planChange('DELETE', 'api/subscription/change', null, parseKept);
  }

  /**
   * `POST /api/subscription/portal` (UC-74 step 1): a session of Paddle's customer portal for the account's paid
   * subscription, which the server creates with Paddle's identifiers alone. PaymentsDisabledError (404),
   * NoPaidSubscriptionError (409), PortalUnavailableError (503), AgentDeviceRefusedError (403), TooManyAttemptsError
   * (429); an answer without a portal link is RemoteBadResponseError.
   */
  async openPortal(): Promise<PortalLinks> {
    const answer = await this.client.exchange('POST', 'api/subscription/portal', { serverErrors: 'answer' });
    switch (answer.status) {
      case 200:
        try {
          return parsePortal(JSON.parse(new TextDecoder().decode(answer.body)));
        } catch (error) {
          throw new RemoteBadResponseError({ cause: error });
        }
      case 404:
        throw new PaymentsDisabledError();
      case 409:
        throw new NoPaidSubscriptionError();
      case 403:
        throw new AgentDeviceRefusedError('An agent device cannot manage billing. Use a full device.');
      case 503:
        throw new PortalUnavailableError();
      default: {
        if (answer.status >= 500) {
          throw new RemoteUnavailableError();
        }
        const refusal: RemoteRefusedError = ServerClient.refusal(answer);
        if (answer.status === 429) {
          throw new TooManyAttemptsError(refusal.retryAfterSeconds ?? 60);
        }
        throw refusal;
      }
    }
  }

  private async planChange<T>(
    method: string,
    path: string,
    body: { plan: PlanName; period: BillingPeriod } | null,
    parse: (json: unknown) => T,
  ): Promise<T> {
    const answer = await this.client.exchange(method, path, {
      ...(body === null
        ? {}
        : { body: new TextEncoder().encode(JSON.stringify(body)), contentType: 'application/json' }),
      serverErrors: 'answer',
    });
    if (answer.status === 200) {
      try {
        return parse(JSON.parse(new TextDecoder().decode(answer.body)));
      } catch (error) {
        throw new RemoteBadResponseError({ cause: error });
      }
    }
    const refusal = planChangeRefusal(answer);
    if (refusal !== null) {
      throw refusal;
    }
    switch (answer.status) {
      case 404:
        throw new PaymentsDisabledError();
      case 403:
        throw new AgentDeviceRefusedError('An agent device cannot change the plan. Use a full device.');
      default: {
        if (answer.status >= 500) {
          throw new RemoteUnavailableError();
        }
        const refused: RemoteRefusedError = ServerClient.refusal(answer);
        if (answer.status === 429) {
          throw new TooManyAttemptsError(refused.retryAfterSeconds ?? 60);
        }
        throw refused;
      }
    }
  }
}
