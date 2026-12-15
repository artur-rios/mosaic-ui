import type { ServerClient } from '../remotes/server/server-client';
import {
  BILLING_PERIODS,
  PLAN_NAMES,
  type BillingPeriod,
  type PlanName,
  type PlanOffer,
  type PlanPrice,
} from './plans';

/** A server without payments' limits, which every account is held to; null for no limit (FR-BL-14). */
export interface ServerLimits {
  quotaBytes: number | null;
  itemBytes: number | null;
}

/**
 * What a server offers (UC-71, FR-BL-01, FR-BL-14), as `GET /api/server` answers it: whether it takes payments and,
 * when it does, its plans with their limits and prices (`limits` null); when it does not, no plans and its own limits.
 */
export interface ServerOffer {
  paymentsEnabled: boolean;
  /** The prices in US dollars are before tax, which Paddle adds where it is due (BR-62). */
  usdBeforeTax: boolean;
  plans: PlanOffer[];
  limits: ServerLimits | null;
}

function record(json: unknown, what: string): Record<string, unknown> {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new TypeError(`The answer has no ${what}.`);
  }
  return json as Record<string, unknown>;
}

function count(object: Record<string, unknown>, name: string): number {
  const value = object[name];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`The answer's ${name} is not a count.`);
  }
  return value;
}

function optionalCount(object: Record<string, unknown>, name: string): number | null {
  return object[name] === null || object[name] === undefined ? null : count(object, name);
}

function list(object: Record<string, unknown>, name: string): unknown[] {
  const value = object[name];
  if (!Array.isArray(value)) {
    throw new TypeError(`The answer's ${name} is not a list.`);
  }
  return value;
}

function oneOf<T extends string>(object: Record<string, unknown>, name: string, values: readonly T[]): T {
  const value = object[name];
  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new TypeError(`The answer names an unknown ${name}.`);
  }
  return value as T;
}

function priceOf(json: unknown): PlanPrice {
  const price = record(json, 'price');
  return {
    period: oneOf<BillingPeriod>(price, 'period', BILLING_PERIODS),
    usdCents: count(price, 'usdCents'),
    brlCents: count(price, 'brlCents'),
  };
}

function planOf(json: unknown): PlanOffer {
  const plan = record(json, 'plan');
  return {
    plan: oneOf<PlanName>(plan, 'plan', PLAN_NAMES),
    storageBytes: count(plan, 'storageBytes'),
    itemBytes: count(plan, 'itemBytes'),
    prices: list(plan, 'prices').map(priceOf),
  };
}

/** Reads `GET /api/server`'s answer; TypeError when it is not what the contract says. */
export function parseServerOffer(json: unknown): ServerOffer {
  const data = record(record(json, 'answer').data, 'data');
  const { paymentsEnabled } = data;
  if (typeof paymentsEnabled !== 'boolean') {
    throw new TypeError('The answer does not say whether the server takes payments.');
  }
  const plans = list(data, 'plans').map(planOf);
  const usdBeforeTax = data.usdBeforeTax !== false;
  if (paymentsEnabled) {
    return { paymentsEnabled, usdBeforeTax, plans, limits: null };
  }
  const limits = record(data.limits, 'limits');
  return {
    paymentsEnabled,
    usdBeforeTax,
    plans: [],
    limits: { quotaBytes: optionalCount(limits, 'quotaBytes'), itemBytes: optionalCount(limits, 'itemBytes') },
  };
}

/** What the web host's checkout page opens Paddle's checkout with (UC-72 step 3): both public. */
export interface ServerCheckout {
  environment: 'sandbox' | 'production';
  /** Paddle's client-side token, `test_…` or `live_…`. */
  clientToken: string;
}

const CLIENT_TOKEN = /^(?:test|live)_[A-Za-z\d]{1,64}$/u;

/** Reads `GET /api/server`'s `checkout`: null without payments; TypeError when it is not what the contract says. */
export function parseServerCheckout(json: unknown): ServerCheckout | null {
  const data = record(record(json, 'answer').data, 'data');
  if (data.checkout === null || data.checkout === undefined) {
    return null;
  }
  const checkout = record(data.checkout, 'checkout');
  const environment = oneOf<ServerCheckout['environment']>(checkout, 'environment', ['sandbox', 'production']);
  const { clientToken } = checkout;
  if (typeof clientToken !== 'string' || !CLIENT_TOKEN.test(clientToken)) {
    throw new TypeError("The answer's client token is not Paddle's.");
  }
  return { environment, clientToken };
}

/**
 * A server's offer (UC-71 step 3): anonymous, so any device reads it, signed in or not. A server that cannot be reached
 * fails with RemoteUnavailableError or RemoteTimeoutError (AF-02), an answer that is not an offer with
 * RemoteBadResponseError.
 */
export class ServerOfferClient {
  constructor(private readonly client: ServerClient) {}

  read(): Promise<ServerOffer> {
    return this.client.request('GET', 'api/server', { authenticated: false, parse: parseServerOffer });
  }
}
