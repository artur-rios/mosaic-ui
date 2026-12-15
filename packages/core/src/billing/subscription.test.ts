import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError, TooManyAttemptsError } from '../accounts/errors';
import { RemoteBadResponseError, RemoteRefusedError, RemoteUnavailableError } from '../remotes/errors';
import { ServerClient, type FetchLike } from '../remotes/server/server-client';
import {
  BillingClient,
  CheckoutUnavailableError,
  formatCharge,
  isCheckoutUrl,
  isPortalUrl,
  NoPaidSubscriptionError,
  parseAccountSubscription,
  parseSubscriptionChanged,
  PaymentsDisabledError,
  PlanChangeRefusedError,
  PortalUnavailableError,
  refundWindowEnd,
  SubscriptionExistsError,
  type AccountSubscription,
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
      firstPaidAt: null,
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
        firstPaidAt: null,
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

  it('given an account whose first payment was made, when the answer is read, then it has when', () => {
    // Act
    const read = parseAccountSubscription({
      data: { paymentsEnabled: true, subscription: VIEW, firstPaidAt: '2026-12-10T09:00:00+00:00' },
    });

    // Assert
    expect(read.firstPaidAt).toBe('2026-12-10T09:00:00+00:00');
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

describe('formatCharge', () => {
  it.each([
    [467, 'USD', 'en-US', '$4.67'],
    [3990, 'BRL', 'pt-BR', 'R$\u00a039,90'],
    [1500, 'JPY', 'en-US', '¥1,500'],
  ])(
    'given %i %s, when it is shown in %s, then it is in the currency as people read it',
    (amount, currency, locale, text) => {
      expect(formatCharge({ amountMinor: amount, currency, at: null }, locale)).toBe(text);
    },
  );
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
    expect(read).toEqual({
      paymentsEnabled: true,
      subscription: null,
      firstPaidAt: null,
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

describe('BillingClient plan changes', () => {
  const PREVIEW = {
    plan: 'SyncPro',
    period: 'Monthly',
    when: 'Now',
    effectiveAt: null,
    chargeNow: { amountMinor: 467, currency: 'USD', at: null },
    renewal: { amountMinor: 1500, currency: 'USD', at: '2027-01-15T12:00:00+00:00' },
    refusal: null,
  };

  it('given a plan and a period, when a change is previewed, then only they are sent and what it charges is answered', async () => {
    // Arrange
    const { billing, sent } = client(200, { data: PREVIEW });

    // Act
    const preview = await billing.previewChange('SyncPro', 'Monthly');

    // Assert
    expect(preview).toEqual({
      plan: 'SyncPro',
      period: 'Monthly',
      when: 'Now',
      effectiveAt: null,
      chargeNow: { amountMinor: 467, currency: 'USD', at: null },
      renewal: { amountMinor: 1500, currency: 'USD', at: '2027-01-15T12:00:00+00:00' },
    });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.com/api/subscription/change/preview',
        body: '{"plan":"SyncPro","period":"Monthly"}',
        authorization: 'Bearer access-token',
      },
    ]);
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
    [409, 'renewal-in-progress'],
    [402, 'payment-declined'],
    [400, 'plan-invalid'],
    [503, 'paddle-unavailable'],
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

  it('given too many changes, when another is made, then it says how long to wait', async () => {
    // Arrange
    const { billing } = client(429, { errors: ['Too many attempts.'] }, { 'Retry-After': '90' });

    // Act
    const changing = billing.changePlan('SyncPro', 'Monthly');

    // Assert
    await expect(changing).rejects.toMatchObject({ retryAfterSeconds: 90 });
  });
});

const PORTAL = 'https://sandbox-customer-portal.paddle.com/cpl_01j7zbyqs3vah3aafp4jf62qaw';
const SUB = 'sub_01hv8x29kz0t586xy6zn1a62ny';
const OVERVIEW = `${PORTAL}?action=overview&token=pga_eyJhbGciOiJFZERTQSJ9`;
const CANCEL = `${PORTAL}?action=cancel_subscription&subscription_id=${SUB}&token=pga_eyJhbGciOiJFZERTQSJ9`;
const PAYMENT_METHOD = `${PORTAL}?action=update_subscription_payment_method&subscription_id=${SUB}&token=pga_x`;

describe('isPortalUrl', () => {
  it.each([
    ['the sandbox portal', OVERVIEW],
    ['the live portal', OVERVIEW.replace('sandbox-customer-portal', 'customer-portal')],
  ])('given a link of %s, when it is checked, then it is opened', (_, url) => {
    expect(isPortalUrl(url)).toBe(true);
  });

  it.each([
    ['http', OVERVIEW.replace('https:', 'http:')],
    ['another host', 'https://evil.example/cpl_1?action=overview'],
    ['a host that only starts like the portal', 'https://customer-portal.paddle.com.evil.example/cpl_1'],
    ['a host that only ends like the portal', 'https://evil-customer-portal.paddle.com/cpl_1'],
    ['a user name', 'https://user:secret@customer-portal.paddle.com/cpl_1'],
    ['a port', 'https://customer-portal.paddle.com:8443/cpl_1'],
    ['a length past 4096', `${OVERVIEW}${'a'.repeat(4096)}`],
    ['no link at all', 'not a link'],
    ['another scheme', 'javascript:alert(1)//customer-portal.paddle.com'],
  ])('given a link with %s, when it is checked, then it is never opened', (_, url) => {
    expect(isPortalUrl(url)).toBe(false);
  });
});

describe('refundWindowEnd', () => {
  const account = (subscription: Partial<typeof VIEW> | null, firstPaidAt: string | null): AccountSubscription =>
    parseAccountSubscription({
      data: {
        paymentsEnabled: true,
        subscription: subscription === null ? null : { ...VIEW, ...subscription },
        firstPaidAt,
      },
    });

  it('given a paid subscription, when its refund window is asked, then it ends 14 days after the first payment', () => {
    // Act
    const end = refundWindowEnd(account({}, '2026-12-10T09:00:00Z'));

    // Assert
    expect(end?.toISOString()).toBe('2026-12-24T09:00:00.000Z');
  });

  it('given a subscription cancelled within its period, when its refund window is asked, then it still has one', () => {
    expect(refundWindowEnd(account({ status: 'Cancelled' }, '2026-12-10T09:00:00Z'))).not.toBeNull();
  });

  it.each([
    ['a grant', { source: 'Grant', period: null }, '2026-12-10T09:00:00Z'],
    ['an ended subscription', { status: 'Ended', active: false }, '2026-12-10T09:00:00Z'],
    ['no first payment', {}, null],
    ['a first payment that is not a date', {}, 'yesterday'],
  ])('given %s, when its refund window is asked, then there is none', (_, subscription, firstPaidAt) => {
    expect(refundWindowEnd(account(subscription as Partial<typeof VIEW>, firstPaidAt))).toBeNull();
  });

  it('given no subscription, when its refund window is asked, then there is none', () => {
    expect(refundWindowEnd(account(null, '2026-12-10T09:00:00Z'))).toBeNull();
  });
});

describe('BillingClient portal', () => {
  it('given a paid subscription, when the portal is opened, then nothing is sent and its links are answered', async () => {
    // Arrange
    const { billing, sent } = client(200, {
      data: { overview: OVERVIEW, cancel: CANCEL, updatePaymentMethod: PAYMENT_METHOD },
    });

    // Act
    const links = await billing.openPortal();

    // Assert
    expect(links).toEqual({ overview: OVERVIEW, cancel: CANCEL, updatePaymentMethod: PAYMENT_METHOD });
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://mosaic-api.example.com/api/subscription/portal',
        body: null,
        authorization: 'Bearer access-token',
      },
    ]);
  });

  it('given links Paddle did not answer or that are not the portal, when the portal is opened, then they are none', async () => {
    // Arrange
    const { billing } = client(200, {
      data: { overview: OVERVIEW, cancel: null, updatePaymentMethod: 'https://evil.example/cpl_1' },
    });

    // Act
    const links = await billing.openPortal();

    // Assert
    expect(links).toEqual({ overview: OVERVIEW, cancel: null, updatePaymentMethod: null });
  });

  it.each([
    ['no overview', { data: { cancel: CANCEL } }],
    ['an overview elsewhere', { data: { overview: 'https://evil.example/cpl_1' } }],
    ['no JSON', 'not json'],
  ])('given an answer with %s, when the portal is opened, then nothing is opened', async (_, body) => {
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
