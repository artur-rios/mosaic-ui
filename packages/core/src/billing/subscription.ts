import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { MosaicError } from '../errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient } from '../remotes/server/server-client';
import { BILLING_PERIODS, PLAN_NAMES, type BillingPeriod, type PlanName } from './plans';

// The account's subscription (System Requirements Document §5.7) and subscribing to a plan (UC-72): the server starts
// Paddle's checkout, the app opens it, and the subscription arrives later from Paddle's notifications, told live as
// `SubscriptionChanged` and read with `GET /api/subscription`. No card, Pix key or other payment data passes through
// Mosaic (BR-67): only the plan, the period and the checkout's address.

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

function scheduledOf(json: unknown): ScheduledChange | null {
  if (json === null || json === undefined) {
    return null;
  }
  const change = record(json, 'scheduled change');
  return {
    plan: oneOf<PlanName>(change, 'plan', PLAN_NAMES),
    period: optionalOneOf<BillingPeriod>(change, 'period', BILLING_PERIODS),
    effectiveAt: optionalText(change, 'effectiveAt'),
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
  return { paymentsEnabled: flag(data, 'paymentsEnabled'), subscription: parseSubscriptionView(data.subscription) };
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

function parseCheckout(json: unknown): CheckoutStarted {
  const data = record(record(json, 'answer').data, 'data');
  const transactionId = optionalText(data, 'transactionId');
  const checkoutUrl = optionalText(data, 'checkoutUrl');
  if (transactionId === null || checkoutUrl === null || !isCheckoutUrl(checkoutUrl, transactionId)) {
    throw new TypeError('The answer has no checkout address to open.');
  }
  return { transactionId, checkoutUrl };
}

/**
 * The account's subscription on the server (UC-72), with the device session: reading it, and starting a checkout for
 * a plan. A server that cannot be reached fails with RemoteUnavailableError or RemoteTimeoutError.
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
}
