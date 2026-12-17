import {
  CheckoutUnavailableError,
  DeviceSessionStore,
  NoPaidSubscriptionError,
  PortalUnavailableError,
  PaymentsDisabledError,
  PlanChangeRefusedError,
  SessionEndedError,
  SubscriptionExistsError,
  SubscriptionUnpaidError,
  type AccountSubscription,
  type DeviceSession,
  type PlanChangeMade,
  type PlanChangePreview,
  type PortalSession,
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

const CHECKOUT_ID = 'chk_7Qm2kVxN';
const CHECKOUT_URL = `https://moneta.example.com/checkout/${CHECKOUT_ID}`;
const SESSION: PortalSession = { url: 'https://moneta.example.com/customer/session/sl_4d1e9b7a' };

const CURRENT: SubscriptionView = {
  source: 'Paid',
  plan: 'SyncPlus',
  period: 'Yearly',
  status: 'Active',
  active: true,
  currentPeriodEndsAt: '2027-12-15T12:00:00+00:00',
  scheduledChange: null,
};

const LIVE: AccountSubscription = { paymentsEnabled: true, subscription: CURRENT };

async function setup(billing: Partial<CliBilling> = {}, overrides: Partial<Services> = {}) {
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save(STORED);
  const tokens: (string | null)[] = [];
  const startCheckout = vi.fn(
    billing.startCheckout ?? (() => Promise.resolve({ checkoutId: CHECKOUT_ID, checkoutUrl: CHECKOUT_URL })),
  );
  const read = vi.fn(
    billing.read ?? (() => Promise.resolve<AccountSubscription>({ paymentsEnabled: true, subscription: null })),
  );
  const previewChange = vi.fn(
    billing.previewChange ??
      ((): Promise<PlanChangePreview> =>
        Promise.resolve({
          plan: 'SyncPro',
          period: 'Yearly',
          when: 'Now',
          effectiveAt: null,
          price: {
            period: 'Yearly',
            amounts: [
              { currency: 'BRL', amount: 74900 },
              { currency: 'USD', amount: 15000 },
            ],
          },
        })),
  );
  const change = vi.fn(
    billing.changePlan ??
      ((): Promise<PlanChangeMade> =>
        Promise.resolve({ plan: 'SyncPro', period: 'Yearly', when: 'Now', effectiveAt: null, subscription: null })),
  );
  const keep = vi.fn(billing.keepPlan ?? ((): Promise<SubscriptionView | null> => Promise.resolve(CURRENT)));
  const openPortal = vi.fn(billing.openPortal ?? ((): Promise<PortalSession> => Promise.resolve(SESSION)));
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
      checkoutId: CHECKOUT_ID,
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
      `Open this address to pay for Sync, monthly, on the checkout:\n${CHECKOUT_URL}`,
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
    [new SubscriptionUnpaidError(), 'subscription-unpaid', 8],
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

  it('given a checkout address that is not https, when subscribing, then nothing is opened', async () => {
    // Arrange
    const { services, opened } = await setup({
      startCheckout: () => Promise.resolve({ checkoutId: CHECKOUT_ID, checkoutUrl: 'http://evil.example/pay' }),
    });

    // Act
    const subscribing = subscribe(services, { plan: 'sync', period: 'monthly', openBrowser: true }, () => undefined);

    // Assert
    await expect(subscribing).rejects.toMatchObject({ code: 'remote-bad-response' });
    expect(opened).toEqual([]);
  });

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
    const report = { server: 'https://mosaic-api.example.net', ...LIVE, subscription: grant };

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
      read: () => Promise.resolve({ paymentsEnabled: false, subscription: null }),
    });

    // Act
    const report = await subscription(services, () => undefined);

    // Assert
    expect(formatSubscription(report)).toContain('takes no payments');
  });

  it('given a subscription suspended for a payment overdue, when read, then it says syncing is paused, nothing is deleted, and how to pay (FR-BL-15)', async () => {
    // Arrange
    const { services } = await setup({
      read: () =>
        Promise.resolve({
          paymentsEnabled: true,
          subscription: { ...CURRENT, status: 'Unpaid', active: false },
          vaultDeletesAt: null,
        }),
    });

    // Act
    const text = formatSubscription(await subscription(services, () => undefined));

    // Assert
    expect(text).toBe(
      [
        'Plan: Sync Plus, yearly (payment overdue: syncing is paused).',
        'A payment of the subscription is overdue: syncing is paused and changes stay on this computer. Nothing is deleted.',
        'Pay it in the customer area: `mosaic subscription portal`.',
      ].join('\n'),
    );
  });

  it('given a payment late and being retried, when read, then it says syncing goes on and to check the card', async () => {
    // Arrange
    const { services } = await setup({
      read: () => Promise.resolve({ ...LIVE, subscription: { ...CURRENT, status: 'PastDue' } }),
    });

    // Act
    const text = formatSubscription(await subscription(services, () => undefined));

    // Assert
    expect(text).toContain('Plan: Sync Plus, yearly (payment late: it is being retried).');
    expect(text).toContain(
      'The latest payment is late and being retried: syncing goes on. Check your card in the customer area: `mosaic subscription portal`.',
    );
  });

  it('given a cancelled subscription past its period paid, when read, then it says it ends shortly and syncing goes on', () => {
    // Arrange
    const report = {
      server: 'https://mosaic-api.example.net',
      ...LIVE,
      subscription: { ...CURRENT, status: 'Cancelled' as const },
    };

    // Act
    const before = formatSubscription(report, Date.parse('2027-12-01T00:00:00Z'));
    const after = formatSubscription(report, Date.parse('2027-12-16T00:00:00Z'));

    // Assert
    expect(before).toContain('Ends: 2027-12-15T12:00:00+00:00');
    expect(after).toContain(
      'The period paid ended on 2027-12-15: the subscription ends shortly, once the payment is settled. Syncing goes on until then.',
    );
  });
});

describe('subscription portal (UC-74)', () => {
  it('given a paid subscription at a terminal, when the customer area is asked for, then a session link is opened and printed', async () => {
    // Arrange
    const { services, openPortal, tokens, opened } = await setup({ read: () => Promise.resolve(LIVE) });

    // Act
    const report = await portal(services, { openBrowser: true }, () => undefined);

    // Assert
    expect(openPortal).toHaveBeenCalledOnce();
    expect(tokens).toEqual(['access-1']);
    expect(opened).toEqual([SESSION.url]);
    expect(report).toEqual({ server: 'https://mosaic-api.example.net', url: SESSION.url, browserOpened: true });
    const text = formatPortal(report);
    expect(text).toContain(
      `Open this address for your card, bills, receipts, refunds and cancelling, in the customer area:\n${SESSION.url}`,
    );
    expect(text).toContain('It was opened in your browser.');
    expect(text).toContain(
      'Within 7 days of a payment you can ask for its refund there: it is refunded in full and the subscription ends at once.',
    );
  });

  it('given --json or no terminal, when the customer area is asked for, then its link is printed and no browser opens', async () => {
    // Arrange
    const { services, opened } = await setup();

    // Act
    const report = await portal(services, { openBrowser: false }, () => undefined);

    // Assert
    expect(opened).toEqual([]);
    expect(report.browserOpened).toBe(false);
  });

  it('given a link that is not https, when the customer area is asked for, then nothing is opened', async () => {
    // Arrange
    const { services, opened } = await setup({ openPortal: () => Promise.resolve({ url: 'file:///etc/passwd' }) });

    // Act
    const asking = portal(services, { openBrowser: true }, () => undefined);

    // Assert
    await expect(asking).rejects.toMatchObject({ code: 'remote-bad-response' });
    expect(opened).toEqual([]);
  });

  it.each<[Error, string, number]>([
    [new NoPaidSubscriptionError(), 'no-paid-subscription', 8],
    [new PortalUnavailableError(), 'portal-unavailable', 6],
  ])(
    'given the server refuses (%s), when the customer area is asked for, then it fails by code and exit status',
    async (error, code, exit) => {
      // Arrange
      const { services, opened } = await setup({
        read: () => Promise.resolve(LIVE),
        openPortal: () => Promise.reject(error),
      });

      // Act
      const asking = portal(services, { openBrowser: true }, () => undefined);

      // Assert
      await expect(asking).rejects.toMatchObject({ code });
      expect(exitCodeFor(code)).toBe(exit);
      expect(opened).toEqual([]);
    },
  );
});

function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

describe('subscription change (UC-73)', () => {
  it('given a bigger plan confirmed at the terminal, when changed, then the preview is asked about and it applies at once', async () => {
    // Arrange
    const { terminal, ask } = terminalAnswering('y');
    const { services, previewChange, change, read } = await setup({ read: () => Promise.resolve(LIVE) }, { terminal });

    // Act
    const report = await changePlan(services, { plan: 'sync-pro', period: 'yearly', input: true }, () => undefined);

    // Assert
    expect(previewChange).toHaveBeenCalledWith('SyncPro', 'Yearly');
    expect(change).toHaveBeenCalledWith('SyncPro', 'Yearly');
    expect(read).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0]?.[0]).toContain(
      'Applies now: the difference for the rest of this period is charged to your card. Then $150 / R$749,00 each year.',
    );
    expect(ask.mock.calls[0]?.[0]).toContain('Change to Sync Pro, yearly? [y/N]');
    expect(report).toMatchObject({
      plan: 'SyncPro',
      period: 'Yearly',
      when: 'Now',
      price: { period: 'Yearly', amounts: [{ currency: 'BRL' }, { currency: 'USD' }] },
    });
    expect(formatChangePlan(report)).toBe(
      [
        'Changed the plan to Sync Pro, yearly: it applies now, and the difference is charged to your card.',
        'The plan changes once the payment is confirmed: `mosaic subscription` shows it.',
      ].join('\n'),
    );
  });

  it('given yearly from monthly, when it is asked about, then it says the year is charged less a credit', async () => {
    // Arrange
    const { terminal, ask } = terminalAnswering('n');
    const { services } = await setup(
      { read: () => Promise.resolve({ ...LIVE, subscription: { ...CURRENT, period: 'Monthly' } }) },
      { terminal },
    );

    // Act
    const act = changePlan(services, { plan: 'syncpro', period: 'yearly', input: true }, () => undefined);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'plan-change-cancelled' });
    expect(ask.mock.calls[0]?.[0]).toContain(
      'Applies now: the year is charged to your card, less a credit for the unused part of this month.',
    );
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
    ['change-refused', 8],
    ['change-scheduled', 8],
    ['subscription-unpaid', 8],
    ['billing-unavailable', 6],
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
