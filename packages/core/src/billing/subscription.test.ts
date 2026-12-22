import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import { SERVER_MESSAGES } from '../accounts/server-messages';
import {
  BillingClient,
  CheckoutUnavailableError,
  isBillingUrl,
  NoPaidSubscriptionError,
  parseAccountSubscription,
  parseSubscriptionChanged,
  PaymentsDisabledError,
  planChangeRefusalText,
  PlanChangeRefusedError,
  PortalUnavailableError,
  SubscriptionExistsError,
  SubscriptionUnpaidError,
  type PlanChangeRefusal,
} from './subscription';

const CHECKOUT_ID = 'chk_7Qm2kVxN';
const CHECKOUT = `https://moneta.example.com/checkout/${CHECKOUT_ID}`;

const VIEW = {
  source: 'Paid',
  plan: 'SyncPlus',
  period: 'Monthly',
  status: 'Active',
  active: true,
  currentPeriodEndsAt: '2027-01-15T12:00:00+00:00',
  scheduledChange: null,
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
    const read = parseAccountSubscription({ data: { paymentsEnabled: true, subscription: VIEW } });

    // Assert
    expect(read).toEqual({
      paymentsEnabled: true,
      subscription: { ...VIEW, plan: 'SyncPlus', period: 'Monthly', active: true },
      vaultDeletesAt: null,
      vaultDeletedAt: null,
    });
  });

  it('given an ended subscription, when the answer is read, then it has when the server deletes the vault', () => {
    // Act
    const read = parseAccountSubscription({
      data: {
        paymentsEnabled: true,
        subscription: { ...VIEW, status: 'Ended', active: false },
        vaultDeletesAt: '2027-01-14T12:00:00+00:00',
        vaultDeletedAt: null,
      },
    });

    // Assert
    expect(read.subscription?.status).toBe('Ended');
    expect(read.vaultDeletesAt).toBe('2027-01-14T12:00:00+00:00');
    expect(read.vaultDeletedAt).toBeNull();
  });

  it('given a vault the server deleted, when the answer is read, then it has when', () => {
    // Act
    const read = parseAccountSubscription({
      data: { paymentsEnabled: true, subscription: null, vaultDeletedAt: '2027-01-14T03:00:00+00:00' },
    });

    // Assert
    expect(read.vaultDeletedAt).toBe('2027-01-14T03:00:00+00:00');
  });

  it('given a subscription suspended for a payment overdue, when the answer is read, then it is unpaid and takes no uploads', () => {
    // Act
    const read = parseAccountSubscription({
      data: { paymentsEnabled: true, subscription: { ...VIEW, status: 'Unpaid', active: false }, vaultDeletesAt: null },
    });

    // Assert
    expect(read.subscription).toMatchObject({ source: 'Paid', status: 'Unpaid', active: false });
    expect(read.vaultDeletesAt).toBeNull();
  });

  it('given an account without one, when the answer is read, then there is none', () => {
    expect(parseAccountSubscription({ data: { paymentsEnabled: true, subscription: null } }).subscription).toBeNull();
  });

  it.each([
    ['an unknown plan', { ...VIEW, plan: 'SyncUltra' }],
    ['an unknown source', { ...VIEW, source: 'Stripe' }],
    ['an unknown status', { ...VIEW, status: 'Paused' }],
    ['no active flag', { ...VIEW, active: 'yes' }],
  ])('given a subscription with %s, when the answer is read, then it is refused', (_, view) => {
    expect(() => parseAccountSubscription({ data: { paymentsEnabled: true, subscription: view } })).toThrow(TypeError);
  });
});

describe('scheduled changes', () => {
  it('given a scheduled downgrade the data outgrew, when the answer is read, then it says how much to delete', () => {
    // Arrange
    const scheduledChange = {
      plan: 'Sync',
      period: 'Monthly',
      effectiveAt: '2027-01-15T12:00:00+00:00',
      excessBytes: 42,
    };

    // Act
    const read = parseAccountSubscription({
      data: { paymentsEnabled: true, subscription: { ...VIEW, scheduledChange } },
    });

    // Assert
    expect(read.subscription?.scheduledChange).toEqual(scheduledChange);
  });

  it('given a scheduled change from a server that does not say, when it is read, then there is nothing to delete', () => {
    // Arrange
    const scheduledChange = { plan: 'Sync', period: 'Monthly', effectiveAt: null };

    // Act
    const read = parseSubscriptionChanged({ subscription: { ...VIEW, scheduledChange } });

    // Assert
    expect(read?.scheduledChange?.excessBytes).toBeNull();
  });
});

describe('parseSubscriptionChanged', () => {
  it('given the hub payload, when it is read, then it is the subscription it carries', () => {
    expect(parseSubscriptionChanged({ subscription: VIEW })?.plan).toBe('SyncPlus');
    expect(parseSubscriptionChanged({ subscription: null })).toBeNull();
  });
});

describe('isBillingUrl', () => {
  it.each([
    CHECKOUT,
    'https://pay.example.com:8443/customer/session/sl_abc?return=1#top',
    'https://moneta.e2e.test/customer/session/sl_9f3a',
  ])('given %s, when checked, then it is opened', (url) => {
    expect(isBillingUrl(url)).toBe(true);
  });

  it.each([
    ['plain http', 'http://moneta.example.com/checkout/chk_1'],
    ['http on this computer', 'http://127.0.0.1:4183/checkout/chk_1'],
    ['a user name', 'https://user:secret@moneta.example.com/checkout/chk_1'],
    ['an IP address', 'https://203.0.113.7/checkout/chk_1'],
    ['an IPv6 address', 'https://[2001:db8::1]/checkout/chk_1'],
    ['another scheme', 'javascript:alert(1)//moneta.example.com'],
    ['a file', 'file:///etc/passwd'],
    ['a relative address', '/checkout/chk_1'],
    ['a space', 'https://moneta.example.com/check out'],
    ['a backslash', 'https://moneta.example.com\\evil.example/'],
    ['a length past the limit', `${CHECKOUT}?${'a'.repeat(2048)}`],
  ])('given %s, when checked, then it is never opened', (_, url) => {
    expect(isBillingUrl(url, 2048)).toBe(false);
  });

  it('given a long customer-area link, when checked under its own limit, then it is opened', () => {
    // Arrange
    const link = `https://moneta.example.com/customer/session/${'a'.repeat(3000)}`;

    // Assert
    expect(isBillingUrl(link)).toBe(true);
    expect(isBillingUrl(link, 2048)).toBe(false);
  });
});

describe('BillingClient', () => {
  it('given an account, when its subscription is read, then it asks GET /api/subscription with the device session', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: { paymentsEnabled: true, subscription: null } });

    // Act
    const read = await billing.read();

    // Assert
    expect(read).toEqual({
      paymentsEnabled: true,
      subscription: null,
      vaultDeletesAt: null,
      vaultDeletedAt: null,
    });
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
    const { billing, sent } = client(200, { data: { checkoutId: CHECKOUT_ID, checkoutUrl: CHECKOUT } });

    // Act
    const started = await billing.startCheckout('SyncPlus', 'Yearly');

    // Assert
    expect(started).toEqual({ checkoutId: CHECKOUT_ID, checkoutUrl: CHECKOUT });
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
    ['no address', { data: { checkoutId: CHECKOUT_ID } }],
    ['no checkout id', { data: { checkoutUrl: CHECKOUT } }],
    [
      'an address that is not https',
      { data: { checkoutId: CHECKOUT_ID, checkoutUrl: CHECKOUT.replace('https', 'http') } },
    ],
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

  it('given a subscription suspended for a payment overdue, when a checkout is started, then it says to pay it in the customer area (FR-BL-15)', async () => {
    // Arrange
    const { billing } = client(409, { errors: [SERVER_MESSAGES.subscriptionUnpaid] });

    // Act
    const starting = billing.startCheckout('Sync', 'Monthly');

    // Assert
    await expect(starting).rejects.toBeInstanceOf(SubscriptionUnpaidError);
    await expect(starting).rejects.toMatchObject({ code: 'subscription-unpaid' });
  });
});

describe('BillingClient plan changes', () => {
  const PRICE = {
    period: 'Monthly',
    amounts: [
      { currency: 'BRL', amount: 7490 },
      { currency: 'USD', amount: 1500 },
    ],
  };
  const PREVIEW = { plan: 'SyncPro', period: 'Monthly', when: 'Now', effectiveAt: null, price: PRICE, refusal: null };

  it('given a plan and a period, when a change is previewed, then only they are sent and when it applies and its price are answered', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: PREVIEW });

    // Act
    const preview = await billing.previewChange('SyncPro', 'Monthly');

    // Assert
    expect(preview).toEqual({ plan: 'SyncPro', period: 'Monthly', when: 'Now', effectiveAt: null, price: PRICE });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.com/api/subscription/change/preview',
        body: '{"plan":"SyncPro","period":"Monthly"}',
        authorization: 'Bearer access-token',
      },
    ]);
  });

  it('given a server that has not read its prices, when a change is previewed, then it has no price', async () => {
    // Arrange
    const { billing } = client(200, { data: { ...PREVIEW, price: null } });

    // Act
    const preview = await billing.previewChange('SyncPro', 'Monthly');

    // Assert
    expect(preview.price).toBeNull();
  });

  it('given a downgrade, when it is made, then it is scheduled with the subscription that shows it', async () => {
    // Arrange
    const scheduledChange = {
      plan: 'Sync',
      period: 'Monthly',
      effectiveAt: '2027-01-15T12:00:00+00:00',
      excessBytes: null,
    };
    const { billing, sent } = client(200, {
      data: {
        plan: 'Sync',
        period: 'Monthly',
        when: 'Renewal',
        effectiveAt: '2027-01-15T12:00:00+00:00',
        subscription: { ...VIEW, scheduledChange },
        refusal: null,
      },
    });

    // Act
    const made = await billing.changePlan('Sync', 'Monthly');

    // Assert
    expect(made).toEqual({
      plan: 'Sync',
      period: 'Monthly',
      when: 'Renewal',
      effectiveAt: '2027-01-15T12:00:00+00:00',
      subscription: { ...VIEW, scheduledChange },
    });
    expect(sent[0]?.url).toBe('https://mosaic-api.example.com/api/subscription/change');
    expect(sent[0]?.body).toBe('{"plan":"Sync","period":"Monthly"}');
  });

  it('given a scheduled change, when the plan is kept, then DELETE clears it and the subscription is answered', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: { subscription: VIEW, refusal: null } });

    // Act
    const kept = await billing.keepPlan();

    // Assert
    expect(kept).toEqual(VIEW);
    expect(sent[0]).toMatchObject({ method: 'DELETE', url: 'https://mosaic-api.example.com/api/subscription/change' });
  });

  it('given data that does not fit the smaller plan, when it is changed, then the refusal says how much to delete', async () => {
    // Arrange
    const refusal = {
      message: 'The data does not fit.',
      code: 'data-too-large',
      storedBytes: 1100,
      quotaBytes: 1000,
      excessBytes: 100,
    };
    const { billing } = client(409, { data: { refusal }, errors: ['The data does not fit.'] });

    // Act
    const changing = billing.changePlan('Sync', 'Monthly');

    // Assert
    await expect(changing).rejects.toBeInstanceOf(PlanChangeRefusedError);
    await expect(changing).rejects.toMatchObject({
      code: 'data-too-large',
      storedBytes: 1100,
      quotaBytes: 1000,
      excessBytes: 100,
    });
  });

  it.each([
    [409, 'change-scheduled'],
    [409, 'subscription-unpaid'],
    [409, 'change-refused'],
    [400, 'plan-invalid'],
    [503, 'billing-unavailable'],
  ])(
    'given the server answers %i with %s, when a change is previewed, then it fails naming it',
    async (status, code) => {
      // Arrange
      const { billing } = client(status, { data: { refusal: { message: 'No.', code } }, errors: ['No.'] });

      // Act
      const previewing = billing.previewChange('SyncPro', 'Yearly');

      // Assert
      await expect(previewing).rejects.toMatchObject({ code, excessBytes: null });
    },
  );

  it.each<[number, new (...args: never[]) => Error]>([
    [404, PaymentsDisabledError],
    [403, AgentDeviceRefusedError],
    [503, RemoteUnavailableError],
    [500, RemoteUnavailableError],
    [409, RemoteRefusedError],
  ])(
    'given the server answers %i without a refusal, when the plan is kept, then it fails as it says',
    async (status, error) => {
      // Arrange
      const { billing } = client(status, { errors: ['refused'] });

      // Act
      const keeping = billing.keepPlan();

      // Assert
      await expect(keeping).rejects.toBeInstanceOf(error);
    },
  );

  it.each(['renewal-in-progress', 'payment-declined', 'plan-change-unavailable'])(
    "given a refusal this version does not know (%s), when a change is made, then it is the server client's refusal",
    async (code) => {
      // Arrange
      const { billing } = client(409, { data: { refusal: { message: 'No.', code } }, errors: ['No.'] });

      // Act
      const changing = billing.changePlan('SyncPro', 'Yearly');

      // Assert
      await expect(changing).rejects.toBeInstanceOf(RemoteRefusedError);
    },
  );

  it('given too many changes, when another is made, then it says how long to wait', async () => {
    // Arrange
    const { billing } = client(429, { errors: ['Too many attempts.'] }, { 'Retry-After': '90' });

    // Act
    const changing = billing.changePlan('SyncPro', 'Monthly');

    // Assert
    await expect(changing).rejects.toMatchObject({ retryAfterSeconds: 90 });
  });
});

const SESSION = 'https://moneta.example.com/customer/session/sl_4d1e9b7a';

describe('planChangeRefusalText', () => {
  it.each<[PlanChangeRefusal, string]>([
    ['subscription-past-due', 'A payment is late and being retried. Change the plan once it is paid.'],
    ['subscription-unpaid', 'A payment is overdue: pay it in the customer area first, then change the plan.'],
    ['change-refused', 'The payment was declined, or the plan cannot change now. Nothing changed.'],
    ['billing-unavailable', 'Payments cannot be reached now. Nothing changed. Try again later.'],
  ])('given %s, when said, then it reads %s', (code, text) => {
    expect(planChangeRefusalText(code, null)).toBe(text);
  });
});

describe('BillingClient portal', () => {
  it('given a paid subscription, when the customer area is opened, then nothing is sent and its link is answered', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: { url: SESSION } });

    // Act
    const session = await billing.openPortal();

    // Assert
    expect(session).toEqual({ url: SESSION });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.com/api/subscription/portal',
        body: null,
        authorization: 'Bearer access-token',
      },
    ]);
  });

  it.each([
    ['no link', { data: {} }],
    ['a link that is not https', { data: { url: SESSION.replace('https', 'http') } }],
    ['no JSON', 'not json'],
  ])('given an answer with %s, when the customer area is opened, then nothing is opened', async (_, body) => {
    // Arrange
    const { billing } = client(200, body);

    // Act
    const opening = billing.openPortal();

    // Assert
    await expect(opening).rejects.toBeInstanceOf(RemoteBadResponseError);
  });

  it.each<[number, new (...args: never[]) => Error]>([
    [404, PaymentsDisabledError],
    [409, NoPaidSubscriptionError],
    [403, AgentDeviceRefusedError],
    [503, PortalUnavailableError],
    [500, RemoteUnavailableError],
    [400, RemoteRefusedError],
  ])('given the server answers %i, when the portal is opened, then it fails as it says', async (status, error) => {
    // Arrange
    const { billing } = client(status, { errors: ['refused'] });

    // Act
    const opening = billing.openPortal();

    // Assert
    await expect(opening).rejects.toBeInstanceOf(error);
  });

  it('given too many sessions, when another is opened, then it says how long to wait', async () => {
    // Arrange
    const { billing } = client(429, { errors: ['Too many attempts.'] }, { 'Retry-After': '90' });

    // Act
    const opening = billing.openPortal();

    // Assert
    await expect(opening).rejects.toBeInstanceOf(TooManyAttemptsError);
    await expect(opening).rejects.toMatchObject({ retryAfterSeconds: 90 });
  });
});
