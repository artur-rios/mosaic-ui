import {
  CheckoutUnavailableError,
  DeviceSessionStore,
  PaymentsDisabledError,
  SessionEndedError,
  SubscriptionExistsError,
  type AccountSubscription,
  type DeviceSession,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { CliBilling, Services, SessionTokens } from '../services';
import { createFakeServices } from '../testing';
import { formatSubscribe, formatSubscription, subscribe, subscription } from './subscribe';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

const TXN = 'txn_01hv8wptq8987qeep44cyrewp9';
const CHECKOUT_URL = `https://mosaic.example.com/checkout?_ptxn=${TXN}`;

const LIVE: AccountSubscription = {
  paymentsEnabled: true,
  subscription: {
    source: 'Paddle',
    plan: 'SyncPlus',
    period: 'Yearly',
    status: 'Active',
    active: true,
    currentPeriodEndsAt: '2027-12-15T12:00:00+00:00',
    scheduledChange: null,
    paysWithPix: false,
  },
};

async function setup(billing: Partial<CliBilling> = {}, overrides: Partial<Services> = {}) {
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save(STORED);
  const tokens: (string | null)[] = [];
  const startCheckout = vi.fn(
    billing.startCheckout ?? (() => Promise.resolve({ transactionId: TXN, checkoutUrl: CHECKOUT_URL })),
  );
  const read = vi.fn(
    billing.read ?? (() => Promise.resolve<AccountSubscription>({ paymentsEnabled: true, subscription: null })),
  );
  const opened: string[] = [];
  const services = createFakeServices({
    billing: (session: SessionTokens) => ({
      startCheckout: async (plan, period) => {
        tokens.push(await session.accessToken());
        return startCheckout(plan, period);
      },
      read: async () => {
        tokens.push(await session.accessToken());
        return read();
      },
    }),
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openUrl: (url) => {
      opened.push(url);
      return Promise.resolve(true);
    },
    ...overrides,
  });
  return { services, startCheckout, read, tokens, opened };
}

describe('subscribe', () => {
  it('given a plan and a period, when subscribing at a terminal, then the checkout is started with the session and opened in the browser (UC-72 steps 2 and 3)', async () => {
    // Arrange
    const { services, startCheckout, tokens, opened } = await setup();

    // Act
    const report = await subscribe(
      services,
      { plan: 'sync-plus', period: 'yearly', openBrowser: true },
      () => undefined,
    );

    // Assert
    expect(startCheckout).toHaveBeenCalledWith('SyncPlus', 'Yearly');
    expect(tokens).toEqual(['access-1']);
    expect(opened).toEqual([CHECKOUT_URL]);
    expect(report).toEqual({
      server: 'https://mosaic-api.example.net',
      plan: 'SyncPlus',
      period: 'Yearly',
      transactionId: TXN,
      checkoutUrl: CHECKOUT_URL,
      browserOpened: true,
    });
    expect(formatSubscribe(report)).toContain(CHECKOUT_URL);
  });

  it('given --json or no terminal, when subscribing, then the address is printed and no browser opens', async () => {
    // Arrange
    const { services, opened } = await setup();

    // Act
    const report = await subscribe(services, { plan: 'Sync', period: 'Monthly', openBrowser: false }, () => undefined);

    // Assert
    expect(opened).toEqual([]);
    expect(report.browserOpened).toBe(false);
    expect(formatSubscribe(report)).toContain(
      `Open this address to pay for Sync, monthly, in Paddle's checkout:\n${CHECKOUT_URL}`,
    );
  });

  it('given no browser could be started, when subscribing, then the address is still printed', async () => {
    // Arrange
    const { services } = await setup({}, { openUrl: () => Promise.resolve(false) });

    // Act
    const report = await subscribe(
      services,
      { plan: 'syncpro', period: 'monthly', openBrowser: true },
      () => undefined,
    );

    // Assert
    expect(report).toMatchObject({ plan: 'SyncPro', browserOpened: false, checkoutUrl: CHECKOUT_URL });
  });

  it.each([
    ['gold', 'monthly'],
    ['sync', 'weekly'],
    ['', 'monthly'],
  ])(
    'given the plan %j and period %j, when subscribing, then it is a usage error and nothing is started',
    async (plan, period) => {
      // Arrange
      const { services, startCheckout } = await setup();

      // Act
      const subscribing = subscribe(services, { plan, period, openBrowser: false }, () => undefined);

      // Assert
      await expect(subscribing).rejects.toMatchObject({ code: 'usage' });
      expect(startCheckout).not.toHaveBeenCalled();
    },
  );

  it.each<[Error, string, number]>([
    [new SubscriptionExistsError(), 'subscription-exists', 8],
    [new PaymentsDisabledError(), 'payments-disabled', 8],
    [new CheckoutUnavailableError(), 'checkout-unavailable', 6],
  ])(
    'given the server refuses with %s, when subscribing, then the CLI refuses naming why (AF-04, AF-05, AF-02)',
    async (error, code, exit) => {
      // Arrange
      const { services, opened } = await setup({ startCheckout: () => Promise.reject(error) });

      // Act
      const subscribing = subscribe(services, { plan: 'sync', period: 'monthly', openBrowser: true }, () => undefined);

      // Assert
      await expect(subscribing).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(exit);
      expect(opened).toEqual([]);
    },
  );

  it('given no server, when subscribing, then it says there is none', async () => {
    // Arrange
    const services = createFakeServices({ billing: null });

    // Act
    const subscribing = subscribe(services, { plan: 'sync', period: 'monthly', openBrowser: false }, () => undefined);

    // Assert
    await expect(subscribing).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('subscription', () => {
  it('given a live subscription, when read, then it is reported with its plan and when it renews', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.resolve(LIVE) });

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(report).toEqual({ server: 'https://mosaic-api.example.net', ...LIVE });
    expect(formatSubscription(report)).toContain('Plan: Sync Plus, yearly (active).');
  });

  it('given no subscription on a server with payments, when read, then it says syncing needs a plan and how to subscribe', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(report.subscription).toBeNull();
    expect(formatSubscription(report)).toContain('Syncing through this server needs a plan');
    expect(formatSubscription(report)).toContain('mosaic subscribe <plan> --period monthly|yearly');
  });

  it('given a server without payments, when read, then it says there is nothing to subscribe to', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.resolve({ paymentsEnabled: false, subscription: null }) });

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(formatSubscription(report)).toContain('takes no payments');
  });
});
