import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import { MosaicError } from '../errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type Exchange } from '../remotes/server/server-client';
import { formatBytes } from '../sizes';
import { BILLING_PERIODS, PLAN_NAMES, type BillingPeriod, type PlanName, type PlanPrice } from './plans';
import { parsePlanPrice } from './server-offer';

// The account's subscription (System Requirements Document §5.7) and subscribing to a plan (UC-72): the server starts
// the payment provider's hosted checkout (Moneta's), the app opens its address, and the subscription arrives later
// from the provider's events, told live as `SubscriptionChanged` and read with `GET /api/subscription`. No card or
// other payment data passes through Mosaic (BR-67): only the plan, the period and the checkout's address. Changing the
// plan (UC-73) is the server's too: it says when a change applies and the new price, sends it to the provider, which
// applies it at once or at the renewal, and keeps the plan when asked. Billing itself, the card, bills, refunds,
// cancelling and paying a bill overdue, is the provider's customer area (UC-74): the server answers a session link,
// which the apps open at once and never keep.

/** Where a subscription comes from: paid through the payment provider, or a grant the Owner gave. */
export type SubscriptionSource = 'Paid' | 'Grant';

/**
 * The subscription's status (§4.9.2): `PastDue` while a renewal is retried, uploads going on; `Unpaid` while the
 * provider holds it suspended for a payment overdue, uploads refused and nothing scheduled for deletion (FR-BL-15).
 */
export type SubscriptionStatus = 'Active' | 'PastDue' | 'Unpaid' | 'Cancelled' | 'Ended';

const SOURCES: readonly SubscriptionSource[] = ['Paid', 'Grant'];
const STATUSES: readonly SubscriptionStatus[] = ['Active', 'PastDue', 'Unpaid', 'Cancelled', 'Ended'];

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

/** The account's subscription, as `SubscriptionChanged` and `GET /api/subscription` show it: no provider's id. */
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
}

/** `GET /api/subscription`: whether the server takes payments, and the account's subscription, if any. */
export interface AccountSubscription {
  paymentsEnabled: boolean;
  subscription: SubscriptionView | null;
  /**
   * When the server deletes the vault, once the subscription ended (UC-76 step 1): its end plus the retention. Null while
   * a subscription is live, or after the deletion.
   */
  vaultDeletesAt?: string | null;
  /** When the server deleted the vault after the subscription ended (UC-76 step 3); null while it holds it. */
  vaultDeletedAt?: string | null;
}

/** A checkout the server started (UC-72 step 2): its id and the hosted checkout's address, which the app opens. */
export interface CheckoutStarted {
  checkoutId: string;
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

/**
 * The account's subscription is suspended for a payment overdue (FR-BL-15): it is paid in the customer area, not
 * subscribed to again.
 */
export class SubscriptionUnpaidError extends MosaicError {
  constructor() {
    super(
      'subscription-unpaid',
      'A payment of this subscription is overdue: pay it in the customer area (Manage billing) instead of subscribing again.',
    );
  }
}

/** Payments cannot be reached now (UC-72 AF-02): nothing was started, and subscribing can be tried again later. */
export class CheckoutUnavailableError extends MosaicError {
  constructor() {
    super('checkout-unavailable', 'The checkout cannot be opened now: payments cannot be reached. Try again later.');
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
  };
}

/** Reads `GET /api/subscription`'s answer. */
export function parseAccountSubscription(json: unknown): AccountSubscription {
  const data = record(record(json, 'answer').data, 'data');
  return {
    paymentsEnabled: flag(data, 'paymentsEnabled'),
    subscription: parseSubscriptionView(data.subscription),
    vaultDeletesAt: optionalText(data, 'vaultDeletesAt'),
    vaultDeletedAt: optionalText(data, 'vaultDeletedAt'),
  };
}

/** Reads `SubscriptionChanged`'s payload (`{ subscription }`), as the hub sends it. */
export function parseSubscriptionChanged(payload: unknown): SubscriptionView | null {
  return parseSubscriptionView(record(payload, 'payload').subscription);
}

/** The longest checkout address opened: the provider's are far shorter. */
export const CHECKOUT_URL_MAX_LENGTH = 2048;

/** The longest customer-area link opened: each carries a token, still far shorter than this. */
export const PORTAL_URL_MAX_LENGTH = 4096;

/** A host name's label: letters, digits and inner hyphens, 1 to 63 of them. */
const LABEL = /^(?!-)[A-Za-z\d-]{1,63}(?<!-)$/u;

/**
 * Whether `url` is an address of the payment provider's that the apps open (UC-72 step 3, UC-74 step 1): `https`, on a
 * host name (no IP address: the provider's address is a name), with no user name or password, printable without
 * spaces or backslashes, at most `maxLength` long. Its host is the operator's setting, so it is not checked against a
 * list; anything else, `http` included, is never opened. The shell checks it again (src-tauri/crates/mosaic-open).
 */
export function isBillingUrl(url: string, maxLength = PORTAL_URL_MAX_LENGTH): boolean {
  if (url.length > maxLength || !/^[\x21-\x7e]+$/u.test(url) || url.includes('\\')) {
    return false;
  }
  const authority = /^https:\/\/([^/?#]*)/u.exec(url)?.[1];
  if (authority === undefined || authority.includes('@')) {
    return false;
  }
  const port = /:(\d{1,5})$/u.exec(authority);
  const host = port === null ? authority : authority.slice(0, port.index);
  return host.length <= 253 && host.split('.').every((label) => LABEL.test(label)) && !/^[\d.]+$/u.test(host);
}

/** When a change of plan applies (UC-73): at once, or at the renewal. */
export type PlanChangeTiming = 'Now' | 'Renewal';

const TIMINGS: readonly PlanChangeTiming[] = ['Now', 'Renewal'];

/**
 * What a change of plan would do (UC-73 step 1, FR-BL-05): when it applies, by the provider's timing, and the new
 * plan's price for its period. What is charged or credited at once the provider works out when it charges: the server
 * does not say it.
 */
export interface PlanChangePreview {
  plan: PlanName;
  period: BillingPeriod;
  when: PlanChangeTiming;
  /** When a change for the renewal applies; null for one at once. */
  effectiveAt: string | null;
  /** The new plan's price, in every currency it is sold in; null while the server has read no prices. */
  price: PlanPrice | null;
}

/** A change of plan made: applied by the provider at once, or scheduled for the renewal with the subscription showing it. */
export interface PlanChangeMade {
  plan: PlanName;
  period: BillingPeriod;
  when: PlanChangeTiming;
  effectiveAt: string | null;
  /** The subscription with its scheduled change; null for a change at once, which the provider's event applies. */
  subscription: SubscriptionView | null;
}

/** Why the server refuses a change of plan, as `data.refusal.code` names it. */
export type PlanChangeRefusal =
  | 'plan-invalid'
  | 'no-paid-subscription'
  | 'grant'
  | 'subscription-past-due'
  | 'subscription-unpaid'
  | 'subscription-cancelled'
  | 'change-scheduled'
  | 'plan-current'
  | 'data-too-large'
  | 'change-refused'
  | 'billing-unavailable';

const REFUSALS: readonly PlanChangeRefusal[] = [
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
];

/** The refusals that leave the plan as it was because payments cannot be reached now: try again later. */
export const PLAN_CHANGE_UNAVAILABLE: readonly PlanChangeRefusal[] = ['billing-unavailable'];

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
      return 'A payment is late and being retried. Change the plan once it is paid.';
    case 'subscription-unpaid':
      return 'A payment is overdue: pay it in the customer area first, then change the plan.';
    case 'subscription-cancelled':
      return 'The subscription is cancelled and ends with the period paid. Subscribe again after it ends.';
    case 'change-scheduled':
      return 'A change is already scheduled for the renewal. Keep your plan first to choose another.';
    case 'plan-current':
      return 'That is your plan already.';
    case 'data-too-large':
      return `Your data does not fit that plan: delete at least ${formatBytes(excessBytes ?? 0)} first.`;
    case 'change-refused':
      return 'The payment was declined, or the plan cannot change now. Nothing changed.';
    case 'billing-unavailable':
      return 'Payments cannot be reached now. Nothing changed. Try again later.';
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
    price: data.price === null || data.price === undefined ? null : parsePlanPrice(data.price),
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
  const data = dataOf(json);
  const checkoutId = optionalText(data, 'checkoutId');
  const checkoutUrl = optionalText(data, 'checkoutUrl');
  if (
    checkoutId === null ||
    checkoutId === '' ||
    checkoutUrl === null ||
    !isBillingUrl(checkoutUrl, CHECKOUT_URL_MAX_LENGTH)
  ) {
    throw new TypeError('The answer has no checkout address to open.');
  }
  return { checkoutId, checkoutUrl };
}

/**
 * A session of the payment provider's customer area (UC-74 step 1): its link, which lets its holder into the account's
 * billing for a while. It is opened at once and never kept.
 */
export interface PortalSession {
  url: string;
}

/** The account has no paid subscription to manage in the customer area (UC-74): none, a grant, or one that ended. */
export class NoPaidSubscriptionError extends MosaicError {
  constructor() {
    super('no-paid-subscription', 'This account has no paid subscription to manage.');
  }
}

/** Payments cannot be reached now, or gave no usable link: the customer area was not opened, and can be tried later. */
export class PortalUnavailableError extends MosaicError {
  constructor() {
    super('portal-unavailable', 'The customer area cannot be opened now: payments cannot be reached. Try again later.');
  }
}

function parsePortal(json: unknown): PortalSession {
  const url = optionalText(dataOf(json), 'url');
  if (url === null || !isBillingUrl(url, PORTAL_URL_MAX_LENGTH)) {
    throw new TypeError('The answer has no link to the customer area.');
  }
  return { url };
}

/**
 * The account's subscription on the server (UC-72, UC-73, UC-74), with the device session: reading it, starting a
 * checkout for a plan, changing the plan, and opening the customer area. A server that cannot be reached fails with
 * RemoteUnavailableError or RemoteTimeoutError.
 */
export class BillingClient {
  constructor(private readonly client: ServerClient) {}

  /** `GET /api/subscription`: the subscription now, as after a checkout (step 5) and on reconnecting. */
  read(): Promise<AccountSubscription> {
    return this.client.request('GET', 'api/subscription', { parse: parseAccountSubscription });
  }

  /**
   * `POST /api/subscription/checkout` (step 2): the hosted checkout for `plan` and `period`, which the server creates
   * with the account's public identifier alone. PaymentsDisabledError (404), SubscriptionExistsError (409, AF-04),
   * SubscriptionUnpaidError (409 for a subscription suspended for a payment overdue, FR-BL-15),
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
        throw ServerClient.refusal(answer).serverErrors.includes(SERVER_MESSAGES.subscriptionUnpaid)
          ? new SubscriptionUnpaidError()
          : new SubscriptionExistsError();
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
   * `POST /api/subscription/change/preview` (UC-73 step 1): when a change to `plan` and `period` would apply and its new
   * price, without asking the provider. Refused as the change would be: PlanChangeRefusedError, and the errors of
   * `changePlan`.
   */
  previewChange(plan: PlanName, period: BillingPeriod): Promise<PlanChangePreview> {
    return this.planChange('POST', 'api/subscription/change/preview', { plan, period }, parsePreview);
  }

  /**
   * `POST /api/subscription/change` (UC-73): the provider applies a bigger plan on the same period, or a longer period,
   * at once, and its event applies it here (`when: 'Now'`); a shorter period, or a smaller plan, is scheduled for the
   * renewal. PlanChangeRefusedError names a refusal (400, 409, 503); PaymentsDisabledError (404),
   * AgentDeviceRefusedError (403), TooManyAttemptsError (429).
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
   * `POST /api/subscription/portal` (UC-74 step 1, FR-BL-15): a session link of the customer area for the account's
   * paid subscription, unpaid included, which the server asks the provider for with its own id of the customer alone.
   * PaymentsDisabledError (404), NoPaidSubscriptionError (409), PortalUnavailableError (503), AgentDeviceRefusedError
   * (403), TooManyAttemptsError (429); an answer without a usable link is RemoteBadResponseError.
   */
  async openPortal(): Promise<PortalSession> {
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
