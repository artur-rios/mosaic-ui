import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import {
  BillingClient,
  CheckoutUnavailableError,
  isCheckoutUrl,
  parseAccountSubscription,
  parseSubscriptionChanged,
  PaymentsDisabledError,
  SubscriptionExistsError,
} from './subscription';

const TXN = 'txn_01hv8wptq8987qeep44cyrewp9';
const CHECKOUT = `https://mosaic.example.com/checkout?_ptxn=${TXN}`;

const VIEW = {
  source: 'Paddle',
  plan: 'SyncPlus',
  period: 'Monthly',
  status: 'Active',
  active: true,
  currentPeriodEndsAt: '2027-01-15T12:00:00+00:00',
  scheduledChange: null,
  paysWithPix: false,
};

interface Sent {
  method: string;
  url: string;
  body: string | null;
  authorization: string | null;
}

function client(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): {
  billing: BillingClient;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const fetch: FetchLike = (url, init) => {
    const requestHeaders = new Headers(init.headers);
    sent.push({
      method: init.method ?? 'GET',
      url,
      body: init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : null,
      authorization: requestHeaders.get('Authorization'),
    });
    return Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }));
  };
  const server = new ServerClient({
    baseUrl: 'https://mosaic-api.example.com',
    accessToken: () => Promise.resolve('access-token'),
    fetch,
  });
  return { billing: new BillingClient(server), sent };
}

describe('parseAccountSubscription', () => {
  it('given an account with a subscription, when the answer is read, then it has its plan, period and whether it is live', () => {
    // Act
    const read = parseAccountSubscription({ data: { paymentsEnabled: true, subscription: VIEW, firstPaidAt: null } });

    // Assert
    expect(read).toEqual({
      paymentsEnabled: true,
      subscription: { ...VIEW, plan: 'SyncPlus', period: 'Monthly', active: true },
    });
  });

  it('given an account without one, when the answer is read, then there is none', () => {
    expect(parseAccountSubscription({ data: { paymentsEnabled: true, subscription: null } }).subscription).toBeNull();
  });

  it.each([
    ['an unknown plan', { ...VIEW, plan: 'SyncUltra' }],
    ['an unknown status', { ...VIEW, status: 'Paused' }],
    ['no active flag', { ...VIEW, active: 'yes' }],
  ])('given a subscription with %s, when the answer is read, then it is refused', (_, view) => {
    expect(() => parseAccountSubscription({ data: { paymentsEnabled: true, subscription: view } })).toThrow(TypeError);
  });
});

describe('parseSubscriptionChanged', () => {
  it('given the hub payload, when it is read, then it is the subscription it carries', () => {
    expect(parseSubscriptionChanged({ subscription: VIEW })?.plan).toBe('SyncPlus');
    expect(parseSubscriptionChanged({ subscription: null })).toBeNull();
  });
});

describe('isCheckoutUrl', () => {
  it.each([CHECKOUT, `https://pay.example.com/?a=1&_ptxn=${TXN}`, `http://127.0.0.1:4182/checkout?_ptxn=${TXN}`])(
    'given %s, when checked, then it is opened',
    (url) => {
      expect(isCheckoutUrl(url, TXN)).toBe(true);
    },
  );

  it.each([
    ['plain http elsewhere', `http://mosaic.example.com/checkout?_ptxn=${TXN}`],
    ['a user name', `https://user:secret@mosaic.example.com/checkout?_ptxn=${TXN}`],
    ['no transaction', 'https://mosaic.example.com/checkout'],
    ['two transactions', `${CHECKOUT}&_ptxn=${TXN}`],
    ['a malformed transaction', 'https://mosaic.example.com/checkout?_ptxn=txn_X'],
    ['another transaction', 'https://mosaic.example.com/checkout?_ptxn=txn_01hv8wptq8987qeep44cyrewzz'],
    ['another scheme', `javascript:alert(1)//?_ptxn=${TXN}`],
    ['a file', `file:///etc/passwd?_ptxn=${TXN}`],
    ['no address', 'checkout?_ptxn=' + TXN],
  ])('given %s, when checked, then it is never opened', (_, url) => {
    expect(isCheckoutUrl(url, TXN)).toBe(false);
  });
});

describe('BillingClient', () => {
  it('given an account, when its subscription is read, then it asks GET /api/subscription with the device session', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: { paymentsEnabled: true, subscription: null } });

    // Act
    const read = await billing.read();

    // Assert
    expect(read).toEqual({ paymentsEnabled: true, subscription: null });
    expect(sent).toEqual([
      {
        method: 'GET',
        url: 'https://mosaic-api.example.com/api/subscription',
        body: null,
        authorization: 'Bearer access-token',
      },
    ]);
  });

  it('given a plan and a period, when a checkout is started, then only they are sent and the checkout address is answered', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: { transactionId: TXN, checkoutUrl: CHECKOUT } });

    // Act
    const started = await billing.startCheckout('SyncPlus', 'Yearly');

    // Assert
    expect(started).toEqual({ transactionId: TXN, checkoutUrl: CHECKOUT });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.com/api/subscription/checkout',
        body: '{"plan":"SyncPlus","period":"Yearly"}',
        authorization: 'Bearer access-token',
      },
    ]);
  });

  it.each([
    ['no address', { data: { transactionId: TXN } }],
    ['an address of another transaction', { data: { transactionId: TXN, checkoutUrl: CHECKOUT.replace('9', '8') } }],
    ['an address that is not https', { data: { transactionId: TXN, checkoutUrl: CHECKOUT.replace('https', 'http') } }],
    ['no JSON', 'not json'],
  ])('given an answer with %s, when a checkout is started, then nothing is opened', async (_, body) => {
    // Arrange
    const { billing } = client(200, body);

    // Act
    const starting = billing.startCheckout('Sync', 'Monthly');

    // Assert
    await expect(starting).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it.each<[number, new (...args: never[]) => Error]>([
    [404, PaymentsDisabledError],
    [409, SubscriptionExistsError],
    [403, AgentDeviceRefusedError],
    [503, CheckoutUnavailableError],
    [500, RemoteUnavailableError],
    [400, RemoteRefusedError],
  ])('given the server answers %i, when a checkout is started, then it fails as it says', async (status, error) => {
    // Arrange
    const { billing } = client(status, { errors: ['refused'] });

    // Act
    const starting = billing.startCheckout('Sync', 'Monthly');

    // Assert
    await expect(starting).rejects.toBeInstanceOf(error);
  });

  it('given too many checkouts, when another is started, then it says how long to wait', async () => {
    // Arrange
    const { billing } = client(429, { errors: ['Too many attempts.'] }, { 'Retry-After': '120' });

    // Act
    const starting = billing.startCheckout('Sync', 'Monthly');

    // Assert
    await expect(starting).rejects.toBeInstanceOf(TooManyAttemptsError);
    await expect(starting).rejects.toMatchObject({ retryAfterSeconds: 120 });
  });
});
