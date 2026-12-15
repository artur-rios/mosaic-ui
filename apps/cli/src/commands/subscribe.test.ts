import {
  CheckoutUnavailableError,
  DeviceSessionStore,
  NoPaidSubscriptionError,
  PortalUnavailableError,
  formatCharge,
  PaymentsDisabledError,
  PlanChangeRefusedError,
  SessionEndedError,
  SubscriptionExistsError,
  type AccountSubscription,
  type DeviceSession,
  type PlanChangeMade,
  type PlanChangePreview,
  type PortalLinks,
  type SubscriptionView,
} from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import type { CliBilling, Services, SessionTokens } from '../services';
import { createFakeServices } from '../testing';
import {
  changePlan,
  formatChangePlan,
  formatKeepPlan,
  formatPortal,
  formatSubscribe,
  formatSubscription,
  keepPlan,
  portal,
  subscribe,
  subscription,
} from './subscribe';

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

const CURRENT: SubscriptionView = {
  source: 'Paddle',
  plan: 'SyncPlus',
  period: 'Yearly',
  status: 'Active',
  active: true,
  currentPeriodEndsAt: '2027-12-15T12:00:00+00:00',
  scheduledChange: null,
  paysWithPix: false,
};

const LIVE: AccountSubscription = { paymentsEnabled: true, subscription: CURRENT, firstPaidAt: null };

async function setup(billing: Partial<CliBilling> = {}, overrides: Partial<Services> = {}) {
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save(STORED);
  const tokens: (string | null)[] = [];
  const startCheckout = vi.fn(
    billing.startCheckout ?? (() => Promise.resolve({ transactionId: TXN, checkoutUrl: CHECKOUT_URL })),
  );
  const read = vi.fn(
    billing.read ??
      (() => Promise.resolve<AccountSubscription>({ paymentsEnabled: true, subscription: null, firstPaidAt: null })),
  );
  const previewChange = vi.fn(
    billing.previewChange ??
      ((): Promise<PlanChangePreview> =>
        Promise.resolve({
          plan: 'SyncPro',
          period: 'Yearly',
          when: 'Now',
          effectiveAt: null,
          chargeNow: { amountMinor: 46700, currency: 'USD', at: null },
          renewal: { amountMinor: 15000, currency: 'USD', at: '2027-12-15T12:00:00+00:00' },
        })),
  );
  const change = vi.fn(
    billing.changePlan ??
      ((): Promise<PlanChangeMade> =>
        Promise.resolve({ plan: 'SyncPro', period: 'Yearly', when: 'Now', effectiveAt: null, subscription: null })),
  );
  const keep = vi.fn(billing.keepPlan ?? ((): Promise<SubscriptionView | null> => Promise.resolve(CURRENT)));
  const openPortal = vi.fn(billing.openPortal ?? ((): Promise<PortalLinks> => Promise.resolve(PORTAL_LINKS)));
  const opened: string[] = [];
  const services = createFakeServices({
    billing: (session: SessionTokens) => ({
      previewChange: async (plan, period) => {
        tokens.push(await session.accessToken());
        return previewChange(plan, period);
      },
      changePlan: async (plan, period) => {
        tokens.push(await session.accessToken());
        return change(plan, period);
      },
      keepPlan: async () => {
        tokens.push(await session.accessToken());
        return keep();
      },
      startCheckout: async (plan, period) => {
        tokens.push(await session.accessToken());
        return startCheckout(plan, period);
      },
      read: async () => {
        tokens.push(await session.accessToken());
        return read();
      },
      openPortal: async () => {
        tokens.push(await session.accessToken());
        return openPortal();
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
  return { services, startCheckout, read, previewChange, change, keep, openPortal, tokens, opened };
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
  it('given an ended subscription (UC-76), when read, then it says syncing stopped, the data stays, and the day the server deletes its copy', async () => {
    // Arrange
    const ended: AccountSubscription = {
      paymentsEnabled: true,
      subscription: { ...CURRENT, status: 'Ended', active: false },
      firstPaidAt: null,
      vaultDeletesAt: '2027-02-14T12:00:00+00:00',
      vaultDeletedAt: null,
    };
    const { services } = await setup({ read: () => Promise.resolve(ended) });

    // Act
    const report = await subscription(services, () => undefined);
    const text = formatSubscription(report);

    // Assert
    expect(report.vaultDeletesAt).toBe('2027-02-14T12:00:00+00:00');
    expect(text).toContain('(ended).');
    expect(text).toContain('The subscription ended, so syncing stopped. Your data stays on this computer.');
    expect(text).toContain('The server deletes its copy of the vault on 2027-02-14.');
    expect(text).toContain('mosaic subscribe <plan> --period monthly|yearly');
    expect(text).toContain('`mosaic move`');
  });

  it('given a vault the server deleted and a subscription live again (UC-76), when read, then it says to upload the vault again', async () => {
    // Arrange
    const { services } = await setup({
      read: () => Promise.resolve({ ...LIVE, vaultDeletesAt: null, vaultDeletedAt: '2027-02-14T03:00:00Z' }),
    });

    // Act
    const text = formatSubscription(await subscription(services, () => undefined));

    // Assert
    expect(text).toContain('The server deleted its copy of the vault on 2027-02-14');
    expect(text).toContain('Upload it again from a full device with `mosaic vault upload-again`.');
  });

  it('given a live subscription, when read, then it is reported with its plan and when it renews', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.resolve(LIVE) });

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(report).toEqual({ server: 'https://mosaic-api.example.net', ...LIVE });
    expect(formatSubscription(report)).toContain('Plan: Sync Plus, yearly (active).');
  });

  it("given a grant, when formatted, then it says the server's owner granted it and when it ends, never that it renews", () => {
    // Arrange
    const grant = {
      ...CURRENT,
      source: 'Grant' as const,
      plan: 'SyncPro' as const,
      period: null,
      currentPeriodEndsAt: '2099-12-31T23:59:59+00:00',
    };
    const report = { server: 'https://mosaic-api.example.net', ...LIVE, subscription: grant, firstPaidAt: null };

    // Act
    const until = formatSubscription(report);
    const forever = formatSubscription({ ...report, subscription: { ...grant, currentPeriodEndsAt: null } });

    // Assert
    expect(until).toBe("Plan: Sync Pro, granted by the server's owner.\nEnds: 2099-12-31");
    expect(forever).toBe("Plan: Sync Pro, granted by the server's owner.\nNo end.");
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
    const { services } = await setup({
      read: () => Promise.resolve({ paymentsEnabled: false, subscription: null, firstPaidAt: null }),
    });

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(formatSubscription(report)).toContain('takes no payments');
  });
});

const PORTAL = 'https://sandbox-customer-portal.paddle.com/cpl_01j7zbyqs3vah3aafp4jf62qaw';
const PORTAL_LINKS: PortalLinks = {
  overview: `${PORTAL}?action=overview&token=pga_x`,
  cancel: `${PORTAL}?action=cancel_subscription&token=pga_x`,
  updatePaymentMethod: `${PORTAL}?action=update_subscription_payment_method&token=pga_x`,
};
const PAID_AT = '2026-12-10T09:00:00Z';
const NOW = Date.parse('2026-12-15T12:00:00Z');

describe('subscription portal (UC-74)', () => {
  it('given a paid subscription at a terminal, when the portal is asked for, then its overview is opened and every link printed', async () => {
    // Arrange
    const { services, openPortal, tokens, opened } = await setup({ read: () => Promise.resolve(LIVE) });

    // Act
    const report = await portal(services, { link: 'overview', openBrowser: true, now: () => NOW }, () => undefined);

    // Assert
    expect(openPortal).toHaveBeenCalledOnce();
    expect(tokens).toEqual(['access-1', 'access-1']);
    expect(opened).toEqual([PORTAL_LINKS.overview]);
    expect(report).toEqual({
      server: 'https://mosaic-api.example.net',
      ...PORTAL_LINKS,
      opened: 'overview',
      browserOpened: true,
      refundUntil: null,
    });
    const text = formatPortal(report);
    expect(text).toContain(
      `Open this address to manage billing in Paddle's customer portal:\n${PORTAL_LINKS.overview}`,
    );
    expect(text).toContain('It was opened in your browser.');
    expect(text).toContain(`Cancel the subscription: ${PORTAL_LINKS.cancel}`);
    expect(text).toContain(`Update the payment method: ${PORTAL_LINKS.updatePaymentMethod}`);
    expect(text).not.toContain('refund');
  });

  it.each([
    ['cancel', 'to cancel the subscription', PORTAL_LINKS.cancel],
    ['updatePaymentMethod', 'to update the payment method', PORTAL_LINKS.updatePaymentMethod],
  ] as const)(
    'given --%s without a browser, when the portal is asked for, then its link is printed first',
    async (link, what, url) => {
      // Arrange
      const { services, opened } = await setup({ read: () => Promise.resolve(LIVE) });

      // Act
      const report = await portal(services, { link, openBrowser: false, now: () => NOW }, () => undefined);

      // Assert
      expect(opened).toEqual([]);
      expect(report.opened).toBe(link);
      expect(report.browserOpened).toBe(false);
      expect(formatPortal(report).split('\n').slice(0, 2)).toEqual([
        `Open this address ${what} in Paddle's customer portal:`,
        url,
      ]);
    },
  );

  it('given Paddle gave no link to cancel, when cancelling is asked for, then the overview is given with a warning', async () => {
    // Arrange
    const warnings: string[] = [];
    const { services, opened } = await setup({
      read: () => Promise.resolve(LIVE),
      openPortal: () => Promise.resolve({ ...PORTAL_LINKS, cancel: null }),
    });

    // Act
    const report = await portal(services, { link: 'cancel', openBrowser: true, now: () => NOW }, (code) => {
      warnings.push(code);
    });

    // Assert
    expect(warnings).toEqual(['portal-link-missing']);
    expect(report.opened).toBe('overview');
    expect(opened).toEqual([PORTAL_LINKS.overview]);
    expect(formatPortal(report)).not.toContain('Cancel the subscription:');
  });

  it('given the first payment within 14 days, when the portal is asked for, then it says a refund can be asked of Paddle until when (AF-02)', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.resolve({ ...LIVE, firstPaidAt: PAID_AT }) });

    // Act
    const report = await portal(services, { link: 'overview', openBrowser: false, now: () => NOW }, () => undefined);

    // Assert
    expect(report.refundUntil).toBe('2026-12-24T09:00:00.000Z');
    expect(formatPortal(report)).toContain(
      "Within 14 days of the first payment, until 2026-12-24T09:00:00.000Z, you can ask for a refund. Paddle sells the plans as the merchant of record, so you ask Paddle: through the link in the receipt Paddle emailed you, or at https://paddle.net. Once the first payment is refunded, the subscription ends. The refund policy is on Mosaic's public pages.",
    );
  });

  it('given the first payment more than 14 days ago, when the portal is asked for, then no refund is offered', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.resolve({ ...LIVE, firstPaidAt: PAID_AT }) });

    // Act
    const report = await portal(
      services,
      { link: 'overview', openBrowser: false, now: () => Date.parse('2026-12-24T09:00:00Z') },
      () => undefined,
    );

    // Assert
    expect(report.refundUntil).toBeNull();
  });

  it.each<[Error, string, number]>([
    [new NoPaidSubscriptionError(), 'no-paid-subscription', 8],
    [new PortalUnavailableError(), 'portal-unavailable', 6],
  ])(
    'given the server refuses (%s), when the portal is asked for, then it fails by code and exit status',
    async (error, code, exit) => {
      // Arrange
      const { services, opened } = await setup({
        read: () => Promise.resolve(LIVE),
        openPortal: () => Promise.reject(error),
      });

      // Act
      const asking = portal(services, { link: 'overview', openBrowser: true }, () => undefined);

      // Assert
      await expect(asking).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(exit);
      expect(opened).toEqual([]);
    },
  );
});

describe('subscription with a refund window (UC-74 AF-02)', () => {
  it('given the first payment within 14 days, when read, then it says a refund can be asked of Paddle', async () => {
    // Arrange
    const { services } = await setup({ read: () => Promise.resolve({ ...LIVE, firstPaidAt: PAID_AT }) });

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(report.firstPaidAt).toBe(PAID_AT);
    expect(formatSubscription(report, NOW)).toContain('until 2026-12-24T09:00:00.000Z, you can ask for a refund');
    expect(formatSubscription(report, Date.parse('2027-01-01T00:00:00Z'))).not.toContain('refund');
  });
});

function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

describe('subscription change (UC-73)', () => {
  it('given an upgrade confirmed at the terminal, when changed, then the preview is asked about and Paddle charges it at once', async () => {
    // Arrange
    const { terminal, ask } = terminalAnswering('y');
    const { services, previewChange, change, read } = await setup({ read: () => Promise.resolve(LIVE) }, { terminal });

    // Act
    const report = await changePlan(services, { plan: 'sync-pro', period: 'yearly', input: true }, () => undefined);

    // Assert
    expect(previewChange).toHaveBeenCalledWith('SyncPro', 'Yearly');
    expect(change).toHaveBeenCalledWith('SyncPro', 'Yearly');
    expect(read).toHaveBeenCalledOnce();
    const charged = formatCharge({ amountMinor: 46700, currency: 'USD', at: null });
    expect(ask.mock.calls[0]?.[0]).toContain(`Applies now: ${charged} is charged now`);
    expect(ask.mock.calls[0]?.[0]).toContain('Change to Sync Pro, yearly? [y/N]');
    expect(report).toMatchObject({ plan: 'SyncPro', period: 'Yearly', when: 'Now', chargeNow: { amountMinor: 46700 } });
    expect(formatChangePlan(report)).toContain('once Paddle confirms it');
  });

  it('given a change paid with Pix, when it is asked about, then it says Paddle asks to authorize the new amount (AF-01)', async () => {
    // Arrange
    const { terminal, ask } = terminalAnswering('n');
    const pix: AccountSubscription = {
      paymentsEnabled: true,
      firstPaidAt: null,
      subscription: { ...CURRENT, paysWithPix: true },
    };
    const { services, change } = await setup(
      {
        read: () => Promise.resolve(pix),
        previewChange: () =>
          Promise.resolve({
            plan: 'SyncPro',
            period: 'Yearly',
            when: 'Renewal',
            effectiveAt: '2027-12-15T12:00:00+00:00',
            chargeNow: null,
            renewal: { amountMinor: 74900, currency: 'BRL', at: '2027-12-15T12:00:00+00:00' },
          }),
      },
      { terminal },
    );

    // Act
    const act = changePlan(services, { plan: 'syncpro', period: 'Yearly', input: true }, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'plan-change-cancelled' });
    expect(ask.mock.calls[0]?.[0]).toContain('Paddle asks you to authorize the new amount with Pix');
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ['no terminal', { input: true }],
    ['--no-input', { input: false }],
  ])(
    'given %s and no --yes, when the plan is changed, then it fails naming --yes before anything is sent',
    async (_, options) => {
      // Arrange
      const { services, previewChange, change } = await setup();

      // Act
      const act = changePlan(services, { plan: 'sync', period: 'monthly', ...options }, () => undefined);

      // Assert
      await expect(act).rejects.toThrow('Pass --yes to change it without asking.');
      await expect(act).rejects.toSatisfy((error: { code: string }) => exitCodeFor(error.code) === 2);
      expect(previewChange).not.toHaveBeenCalled();
      expect(change).not.toHaveBeenCalled();
    },
  );

  it('given --yes, when a downgrade is changed, then it is scheduled without asking', async () => {
    // Arrange
    const scheduled: SubscriptionView = {
      ...CURRENT,
      scheduledChange: { plan: 'Sync', period: 'Yearly', effectiveAt: '2027-12-15T12:00:00+00:00', excessBytes: null },
    };
    const { services } = await setup({
      read: () => Promise.resolve(LIVE),
      changePlan: () =>
        Promise.resolve({
          plan: 'Sync',
          period: 'Yearly',
          when: 'Renewal',
          effectiveAt: '2027-12-15T12:00:00+00:00',
          subscription: scheduled,
        }),
    });

    // Act
    const report = await changePlan(
      services,
      { plan: 'sync', period: 'yearly', yes: true, input: false },
      () => undefined,
    );

    // Assert
    expect(report.when).toBe('Renewal');
    expect(formatChangePlan(report)).toContain('Scheduled: Sync, yearly from 2027-12-15T12:00:00+00:00.');
    expect(formatChangePlan(report)).toContain('mosaic subscription keep');
  });

  it('given data that does not fit the smaller plan, when changed, then it fails saying how much to delete, exit 8 (AF-02)', async () => {
    // Arrange
    const { services, change } = await setup({
      previewChange: () =>
        Promise.reject(
          new PlanChangeRefusedError('data-too-large', {
            storedBytes: 1100 * 1024 ** 2,
            quotaBytes: 1024 ** 3,
            excessBytes: 76 * 1024 ** 2,
          }),
        ),
    });

    // Act
    const act = changePlan(services, { plan: 'sync', period: 'monthly', yes: true, input: false }, () => undefined);

    // Assert
    await expect(act).rejects.toThrow('delete at least 76 MB first');
    await expect(act).rejects.toSatisfy((error: { code: string }) => exitCodeFor(error.code) === 8);
    expect(change).not.toHaveBeenCalled();
  });

  it.each([
    ['payment-declined', 8],
    ['change-scheduled', 8],
    ['renewal-in-progress', 8],
    ['paddle-unavailable', 6],
  ] as const)('given the server refuses with %s, when changed, then it exits %i', async (code, exit) => {
    // Arrange
    const { services } = await setup({ changePlan: () => Promise.reject(new PlanChangeRefusedError(code)) });

    // Act
    const act = changePlan(services, { plan: 'sync-pro', period: 'yearly', yes: true, input: false }, () => undefined);

    // Assert
    await expect(act).rejects.toSatisfy((error: { code: string }) => exitCodeFor(error.code) === exit);
  });

  it.each([
    ['gold', 'monthly', 'Name a plan'],
    ['sync', 'weekly', 'Pass --period monthly or --period yearly.'],
  ])('given %s %s, when changed, then it is a usage error', async (plan, period, text) => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = changePlan(services, { plan, period, yes: true, input: false }, () => undefined);

    // Assert
    await expect(act).rejects.toThrow(text);
  });
});

describe('subscription keep (UC-73 AF-04)', () => {
  it('given a scheduled change, when the plan is kept, then the server clears it', async () => {
    // Arrange
    const { services, keep } = await setup();

    // Act
    const report = await keepPlan(services, () => undefined);

    // Assert
    expect(keep).toHaveBeenCalledOnce();
    expect(report.subscription?.scheduledChange).toBeNull();
    expect(formatKeepPlan(report)).toBe('Your plan stays Sync Plus, yearly: no change is scheduled.');
  });
});

describe('subscription with a scheduled change', () => {
  it('given a scheduled downgrade the data outgrew, when read, then it says when and how much to delete (AF-03)', async () => {
    // Arrange
    const scheduled: AccountSubscription = {
      paymentsEnabled: true,
      firstPaidAt: null,
      subscription: {
        ...CURRENT,
        scheduledChange: {
          plan: 'Sync',
          period: 'Yearly',
          effectiveAt: '2027-12-15T12:00:00+00:00',
          excessBytes: 300 * 1024 ** 2,
        },
      },
    };
    const { services } = await setup({ read: () => Promise.resolve(scheduled) });

    // Act
    const text = formatSubscription(await subscription(services, () => undefined));

    // Assert
    expect(text).toContain('Changes to Sync, yearly on 2027-12-15T12:00:00+00:00.');
    expect(text).toContain('delete at least 300 MB before then, or keep your plan: `mosaic subscription keep`.');
  });
});
