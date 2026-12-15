import {
  CheckoutUnavailableError,
  PaymentsDisabledError,
  PlanChangeRefusedError,
  PortalUnavailableError,
  RemoteUnavailableError,
  SubscriptionExistsError,
  type AccountSubscription,
  type PlanChangeMade,
  type PlanChangePreview,
  type PortalLinks,
  type SubscriptionView,
} from '@mosaic/core';
import { describe, expect, it, vi } from 'vitest';

import { createBillingStore, PENDING_POLL_MS, PENDING_TIMEOUT_MS, type BillingStoreOptions } from './billing-store';

const TXN = 'txn_01hv8wptq8987qeep44cyrewp9';
const CHECKOUT_URL = `https://mosaic.example.com/checkout?_ptxn=${TXN}`;

const ACTIVE: SubscriptionView = {
  source: 'Paddle',
  plan: 'SyncPlus',
  period: 'Monthly',
  status: 'Active',
  active: true,
  currentPeriodEndsAt: '2027-01-15T12:00:00+00:00',
  scheduledChange: null,
  paysWithPix: false,
};

const NONE: AccountSubscription = { paymentsEnabled: true, subscription: null, firstPaidAt: null };

/** A plan change's calls, for tests of subscribing that never make them. */
const NO_CHANGES = { previewChange: vi.fn(), changePlan: vi.fn(), keepPlan: vi.fn(), openPortal: vi.fn() };
const LIVE: AccountSubscription = { paymentsEnabled: true, subscription: ACTIVE, firstPaidAt: '2026-12-10T09:00:00Z' };

const PORTAL = 'https://sandbox-customer-portal.paddle.com/cpl_01j7zbyqs3vah3aafp4jf62qaw';
const PORTAL_LINKS: PortalLinks = {
  overview: `${PORTAL}?action=overview&token=pga_x`,
  cancel: `${PORTAL}?action=cancel_subscription&token=pga_x`,
  updatePaymentMethod: `${PORTAL}?action=update_subscription_payment_method&token=pga_x`,
};

/** A clock whose timers run when the test says: nothing waits on the real time of day. */
class ManualTimers {
  now = 0;
  private readonly timers = new Map<number, { every: number; next: number; run: () => void }>();
  private id = 0;

  setInterval = (run: () => void, every: number): number => {
    this.id += 1;
    this.timers.set(this.id, { every, next: this.now + every, run });
    return this.id;
  };

  clearInterval = (id: number): void => {
    this.timers.delete(id);
  };

  get running(): number {
    return this.timers.size;
  }

  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.timers.values()].filter((timer) => timer.next <= until).sort((a, b) => a.next - b.next)[0];
      if (due === undefined) {
        break;
      }
      this.now = due.next;
      due.next += due.every;
      due.run();
    }
    this.now = until;
  }
}

function setup(overrides: Partial<BillingStoreOptions> = {}) {
  const timers = new ManualTimers();
  const answers: AccountSubscription[] = [NONE];
  const read = vi.fn(() => Promise.resolve((answers.length > 1 ? answers.shift() : answers[0]) ?? NONE));
  const startCheckout = vi.fn(() => Promise.resolve({ transactionId: TXN, checkoutUrl: CHECKOUT_URL }));
  const previewChange = vi.fn((): Promise<PlanChangePreview> =>
    Promise.resolve({
      plan: 'SyncPro',
      period: 'Monthly',
      when: 'Now',
      effectiveAt: null,
      chargeNow: { amountMinor: 467, currency: 'USD', at: null },
      renewal: { amountMinor: 1500, currency: 'USD', at: '2027-01-15T12:00:00+00:00' },
    }),
  );
  const changePlan = vi.fn((): Promise<PlanChangeMade> =>
    Promise.resolve({ plan: 'SyncPro', period: 'Monthly', when: 'Now', effectiveAt: null, subscription: null }),
  );
  const keepPlan = vi.fn((): Promise<SubscriptionView | null> => Promise.resolve(ACTIVE));
  const openPortal = vi.fn((): Promise<PortalLinks> => Promise.resolve(PORTAL_LINKS));
  const shown: string[] = [];
  const cancelled: number[] = [];
  const prepare = vi.fn(() => ({
    show: (url: string) => {
      shown.push(url);
      return Promise.resolve();
    },
    cancel: () => {
      cancelled.push(1);
    },
  }));
  const onLive = vi.fn();
  const store = createBillingStore({
    billing: () => ({ read, startCheckout, previewChange, changePlan, keepPlan, openPortal }),
    openCheckout: prepare,
    preparePortal: prepare,
    onLive,
    timers,
    ...overrides,
  });
  return {
    store,
    timers,
    answers,
    read,
    startCheckout,
    previewChange,
    changePlan,
    keepPlan,
    openPortal,
    shown,
    cancelled,
    prepare,
    onLive,
  };
}

describe('createBillingStore', () => {
  it('given an account without a plan, when loaded, then it says payments are taken and there is no subscription', async () => {
    // Arrange
    const { store } = setup();

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'loaded', paymentsEnabled: true, subscription: null });
    expect(store.getState().live).toBe(false);
  });

  it('given a plan and a period, when subscribing, then the window is prepared first, the checkout started and shown, and payment is pending (UC-72 steps 2 to 4)', async () => {
    // Arrange
    const { store, startCheckout, shown, prepare } = setup();
    await store.getState().load();

    // Act
    await store.getState().subscribe('SyncPlus', 'Yearly');

    // Assert
    expect(prepare).toHaveBeenCalledOnce();
    expect(startCheckout).toHaveBeenCalledWith('SyncPlus', 'Yearly');
    expect(shown).toEqual([CHECKOUT_URL]);
    expect(store.getState().pending).toMatchObject({ plan: 'SyncPlus', period: 'Yearly' });
    expect(store.getState().error).toBeNull();
  });

  it('given a pending payment, when the subscription arrives live, then it is shown, pending ends and sync resumes at once (step 5)', async () => {
    // Arrange
    const { store, onLive, timers } = setup();
    await store.getState().load();
    await store.getState().subscribe('SyncPlus', 'Monthly');

    // Act
    store.getState().changed({ subscription: ACTIVE });

    // Assert
    expect(store.getState().pending).toBeNull();
    expect(store.getState().status).toEqual({ state: 'loaded', paymentsEnabled: true, subscription: ACTIVE });
    expect(store.getState().live).toBe(true);
    expect(onLive).toHaveBeenCalledOnce();
    expect(timers.running).toBe(0);
  });

  it('given a pending payment and no live message, when the timer reads the subscription active, then pending ends and sync resumes (AF-03)', async () => {
    // Arrange
    const { store, onLive, timers, answers, read } = setup();
    await store.getState().load();
    await store.getState().subscribe('Sync', 'Monthly');
    answers.splice(0, answers.length, NONE, LIVE);

    // Act
    timers.advance(PENDING_POLL_MS);
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledTimes(2);
    });
    timers.advance(PENDING_POLL_MS);

    // Assert
    await vi.waitFor(() => {
      expect(store.getState().pending).toBeNull();
    });
    expect(store.getState().live).toBe(true);
    expect(onLive).toHaveBeenCalledOnce();
    expect(timers.running).toBe(0);
  });

  it('given a pending payment, when the connection returns and the subscription is read active, then pending ends (AF-03)', async () => {
    // Arrange
    const { store, onLive, answers } = setup();
    await store.getState().load();
    await store.getState().subscribe('Sync', 'Yearly');
    answers.splice(0, answers.length, LIVE);

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().pending).toBeNull();
    expect(onLive).toHaveBeenCalledOnce();
  });

  it('given the checkout closed without paying, when the User says so, then nothing changes and the plans are offered again (AF-01, AF-02)', async () => {
    // Arrange
    const { store, timers, onLive } = setup();
    await store.getState().load();
    await store.getState().subscribe('Sync', 'Monthly');

    // Act
    store.getState().closedCheckout();

    // Assert
    expect(store.getState().pending).toBeNull();
    expect(store.getState().status).toEqual({ state: 'loaded', paymentsEnabled: true, subscription: null });
    expect(timers.running).toBe(0);
    expect(onLive).not.toHaveBeenCalled();
  });

  it('given a payment pending for an hour, when nothing came, then it stops waiting and offers the plans again', async () => {
    // Arrange
    const { store, timers } = setup();
    await store.getState().load();
    await store.getState().subscribe('Sync', 'Monthly');

    // Act
    timers.advance(PENDING_TIMEOUT_MS);

    // Assert
    await vi.waitFor(() => {
      expect(store.getState().pending).toBeNull();
    });
    expect(timers.running).toBe(0);
  });

  it.each([
    [new SubscriptionExistsError(), 'subscription-exists'],
    [new PaymentsDisabledError(), 'payments-disabled'],
    [new CheckoutUnavailableError(), 'checkout-unavailable'],
    [new RemoteUnavailableError(), 'remote-unavailable'],
    [new Error('boom'), 'unexpected'],
  ])(
    'given the checkout cannot start (%s), when subscribing, then the window is closed, nothing is pending and it says why',
    async (error, code) => {
      // Arrange
      const { store, cancelled, shown } = setup({
        billing: () => ({
          read: () => Promise.resolve(NONE),
          startCheckout: () => Promise.reject(error),
          ...NO_CHANGES,
        }),
      });

      // Act
      await store.getState().subscribe('Sync', 'Monthly');

      // Assert
      expect(cancelled).toEqual([1]);
      expect(shown).toEqual([]);
      expect(store.getState().pending).toBeNull();
      expect(store.getState().error).toBe(code);
    },
  );

  it('given a live subscription, when subscribing anyway, then nothing is opened (AF-04)', async () => {
    // Arrange
    const { store, prepare, startCheckout, answers } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();

    // Act
    await store.getState().subscribe('SyncPro', 'Monthly');

    // Assert
    expect(prepare).not.toHaveBeenCalled();
    expect(startCheckout).not.toHaveBeenCalled();
    expect(store.getState().error).toBe('subscription-exists');
  });

  it('given the subscription cannot be read, when loaded, then it says why and keeps what it had', async () => {
    // Arrange
    const read = vi
      .fn<() => Promise<AccountSubscription>>()
      .mockResolvedValueOnce(LIVE)
      .mockRejectedValueOnce(new RemoteUnavailableError());
    const { store } = setup({ billing: () => ({ read, startCheckout: vi.fn(), ...NO_CHANGES }) });
    await store.getState().load();

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'loaded', paymentsEnabled: true, subscription: ACTIVE });
    expect(store.getState().live).toBe(true);
  });

  it('given a message that is not a subscription, when it arrives, then it is read from the server instead', async () => {
    // Arrange
    const { store, read } = setup();

    // Act
    store.getState().changed({ subscription: { plan: 'Gold' } });

    // Assert
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledOnce();
    });
  });

  it('given a signed-out device, when forgotten, then nothing of the subscription stays and no timer runs', async () => {
    // Arrange
    const { store, timers } = setup();
    await store.getState().load();
    await store.getState().subscribe('Sync', 'Monthly');

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().status).toEqual({ state: 'idle' });
    expect(store.getState().pending).toBeNull();
    expect(timers.running).toBe(0);
  });

  it('given no server, when loaded or subscribing, then there is nothing to show or open', async () => {
    // Arrange
    const { store, prepare } = setup({ billing: null });

    // Act
    await store.getState().load();
    await store.getState().subscribe('Sync', 'Monthly');

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', code: 'no-server' });
    expect(prepare).not.toHaveBeenCalled();
  });
});

describe('changing the plan', () => {
  const SCHEDULED: SubscriptionView = {
    ...ACTIVE,
    scheduledChange: { plan: 'Sync', period: 'Monthly', effectiveAt: '2027-01-15T12:00:00+00:00', excessBytes: null },
  };

  it('given a live plan, when another is proposed, then its preview shows before anything changes', async () => {
    // Arrange
    const { store, answers, previewChange, changePlan } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();

    // Act
    await store.getState().propose('SyncPro', 'Monthly');

    // Assert
    expect(previewChange).toHaveBeenCalledWith('SyncPro', 'Monthly');
    expect(store.getState().proposal).toMatchObject({ plan: 'SyncPro', period: 'Monthly', preview: { when: 'Now' } });
    expect(changePlan).not.toHaveBeenCalled();
  });

  it('given an upgrade confirmed, when Paddle accepts it, then the app waits for the plan until the server shows it', async () => {
    // Arrange
    const { store, answers, timers, read } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();
    await store.getState().propose('SyncPro', 'Monthly');

    // Act
    await store.getState().confirmChange();

    // Assert
    expect(store.getState().proposal).toBeNull();
    expect(store.getState().pendingChange).toMatchObject({ plan: 'SyncPro', period: 'Monthly' });
    answers.splice(0, answers.length, {
      paymentsEnabled: true,
      subscription: { ...ACTIVE, plan: 'SyncPro' },
      firstPaidAt: null,
    });
    const reads = read.mock.calls.length;
    timers.advance(PENDING_POLL_MS);
    await vi.waitFor(() => {
      expect(store.getState().pendingChange).toBeNull();
    });
    expect(read.mock.calls.length).toBe(reads + 1);
    expect(timers.running).toBe(0);
  });

  it('given an upgrade pending, when the hub tells the new plan, then the wait ends', async () => {
    // Arrange
    const { store, answers, timers } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();
    await store.getState().propose('SyncPro', 'Monthly');
    await store.getState().confirmChange();

    // Act
    store.getState().changed({ subscription: { ...ACTIVE, plan: 'SyncPro' } });

    // Assert
    expect(store.getState().pendingChange).toBeNull();
    expect(timers.running).toBe(0);
  });

  it('given a downgrade confirmed, when it is scheduled, then the subscription shows it at once', async () => {
    // Arrange
    const { store, answers, changePlan } = setup();
    answers.splice(0, answers.length, LIVE);
    changePlan.mockResolvedValueOnce({
      plan: 'Sync',
      period: 'Monthly',
      when: 'Renewal',
      effectiveAt: '2027-01-15T12:00:00+00:00',
      subscription: SCHEDULED,
    });
    await store.getState().load();
    await store.getState().propose('Sync', 'Monthly');

    // Act
    await store.getState().confirmChange();

    // Assert
    const { status, pendingChange } = store.getState();
    expect(pendingChange).toBeNull();
    expect(status.state === 'loaded' ? status.subscription?.scheduledChange?.plan : null).toBe('Sync');
  });

  it('given data that does not fit, when the downgrade is proposed, then the refusal says how much to delete', async () => {
    // Arrange
    const { store, answers, previewChange } = setup();
    answers.splice(0, answers.length, LIVE);
    previewChange.mockRejectedValueOnce(
      new PlanChangeRefusedError('data-too-large', { storedBytes: 1100, quotaBytes: 1000, excessBytes: 100 }),
    );
    await store.getState().load();

    // Act
    await store.getState().propose('Sync', 'Monthly');

    // Assert
    expect(store.getState().proposal).toBeNull();
    expect(store.getState().changeError).toEqual({ code: 'data-too-large', plan: 'Sync', excessBytes: 100 });
  });

  it('given a proposal, when it is cancelled, then nothing changes', async () => {
    // Arrange
    const { store, answers, changePlan } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();
    await store.getState().propose('SyncPro', 'Monthly');

    // Act
    store.getState().cancelProposal();

    // Assert
    expect(store.getState().proposal).toBeNull();
    expect(changePlan).not.toHaveBeenCalled();
  });

  it('given a declined payment, when the upgrade is confirmed, then the app says so and waits for nothing', async () => {
    // Arrange
    const { store, answers, changePlan, timers } = setup();
    answers.splice(0, answers.length, LIVE);
    changePlan.mockRejectedValueOnce(new PlanChangeRefusedError('payment-declined'));
    await store.getState().load();
    await store.getState().propose('SyncPro', 'Monthly');

    // Act
    await store.getState().confirmChange();

    // Assert
    expect(store.getState().changeError).toEqual({ code: 'payment-declined', plan: 'SyncPro', excessBytes: null });
    expect(store.getState().pendingChange).toBeNull();
    expect(timers.running).toBe(0);
  });

  it('given a scheduled change, when the plan is kept, then the subscription shows none', async () => {
    // Arrange
    const { store, answers, keepPlan } = setup();
    answers.splice(0, answers.length, { paymentsEnabled: true, subscription: SCHEDULED, firstPaidAt: null });
    await store.getState().load();

    // Act
    await store.getState().keep();

    // Assert
    expect(keepPlan).toHaveBeenCalledTimes(1);
    const { status } = store.getState();
    expect(status.state === 'loaded' ? status.subscription?.scheduledChange : 'none').toBeNull();
  });

  it('given Paddle unreachable, when the plan is kept, then the change stays and the app says why', async () => {
    // Arrange
    const { store, answers, keepPlan } = setup();
    answers.splice(0, answers.length, { paymentsEnabled: true, subscription: SCHEDULED, firstPaidAt: null });
    keepPlan.mockRejectedValueOnce(new PlanChangeRefusedError('paddle-unavailable'));
    await store.getState().load();

    // Act
    await store.getState().keep();

    // Assert
    expect(store.getState().changeError?.code).toBe('paddle-unavailable');
    const { status } = store.getState();
    expect(status.state === 'loaded' ? status.subscription?.scheduledChange?.plan : null).toBe('Sync');
  });

  it('given a device signing out, when it forgets, then no change is proposed or awaited', async () => {
    // Arrange
    const { store, answers, timers } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();
    await store.getState().propose('SyncPro', 'Monthly');
    await store.getState().confirmChange();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().pendingChange).toBeNull();
    expect(store.getState().proposal).toBeNull();
    expect(timers.running).toBe(0);
  });
});

describe('managing billing', () => {
  async function subscribed(overrides: Partial<BillingStoreOptions> = {}) {
    const test = setup(overrides);
    test.answers.splice(0, test.answers.length, LIVE);
    await test.store.getState().load();
    return test;
  }

  it('given a paid subscription, when Manage billing is chosen, then the window is prepared first and the overview shown (UC-74 step 1)', async () => {
    // Arrange
    const { store, openPortal, prepare, shown } = await subscribed();

    // Act
    await store.getState().openPortal('overview');

    // Assert
    expect(prepare).toHaveBeenCalledOnce();
    expect(openPortal).toHaveBeenCalledOnce();
    expect(shown).toEqual([PORTAL_LINKS.overview]);
    expect(store.getState().portalOpening).toBeNull();
    expect(store.getState().portalOpened).toBe(true);
    expect(store.getState().portalFellBack).toBe(false);
    expect(store.getState().portalError).toBeNull();
  });

  it.each([
    ['cancel', PORTAL_LINKS.cancel],
    ['updatePaymentMethod', PORTAL_LINKS.updatePaymentMethod],
  ] as const)(
    'given a paid subscription, when %s is chosen, then a new session is asked for and its link shown',
    async (link, url) => {
      // Arrange
      const { store, openPortal, shown } = await subscribed();
      await store.getState().openPortal('overview');

      // Act
      await store.getState().openPortal(link);

      // Assert
      expect(openPortal).toHaveBeenCalledTimes(2);
      expect(shown).toEqual([PORTAL_LINKS.overview, url]);
    },
  );

  it('given Paddle gave no link to cancel, when cancelling is chosen, then the overview opens and cancelling is no longer offered', async () => {
    // Arrange
    const { store, openPortal, shown } = await subscribed();
    openPortal.mockResolvedValueOnce({ ...PORTAL_LINKS, cancel: null });

    // Act
    await store.getState().openPortal('cancel');

    // Assert
    expect(shown).toEqual([PORTAL_LINKS.overview]);
    expect(store.getState().portalFellBack).toBe(true);
    expect(store.getState().portalMissing).toEqual(['cancel']);
    await store.getState().openPortal('updatePaymentMethod');
    expect(store.getState().portalFellBack).toBe(false);
    expect(store.getState().portalMissing).toEqual(['cancel']);
  });

  it('given Paddle cannot be reached, when the portal is opened, then the window prepared is closed and the app says why', async () => {
    // Arrange
    const { store, openPortal, cancelled, shown } = await subscribed();
    openPortal.mockRejectedValueOnce(new PortalUnavailableError());

    // Act
    await store.getState().openPortal('overview');

    // Assert
    expect(cancelled).toEqual([1]);
    expect(shown).toEqual([]);
    expect(store.getState().portalError).toBe('portal-unavailable');
    expect(store.getState().portalOpened).toBe(false);
  });

  it('given the portal opening, when it is chosen again, then nothing more is asked', async () => {
    // Arrange
    const { store, openPortal } = await subscribed();

    // Act
    const first = store.getState().openPortal('overview');
    const second = store.getState().openPortal('cancel');
    await Promise.all([first, second]);

    // Assert
    expect(openPortal).toHaveBeenCalledOnce();
  });

  it('given the portal was opened, when the app returns to the foreground, then the subscription is read again', async () => {
    // Arrange
    const { store, read } = await subscribed();
    await store.getState().openPortal('overview');
    read.mockClear();

    // Act
    store.getState().returned();
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalledOnce();
    });

    // Assert
    expect(store.getState().live).toBe(true);
  });

  it('given the portal was not opened, when the app returns to the foreground, then nothing is read', async () => {
    // Arrange
    const { store, read } = await subscribed();
    read.mockClear();

    // Act
    store.getState().returned();

    // Assert
    expect(read).not.toHaveBeenCalled();
  });

  it('given the User cancelled in the portal, when Paddle tells the server, then the subscription shows cancelled and still live (AF-01)', async () => {
    // Arrange
    const { store, onLive } = await subscribed();
    await store.getState().openPortal('cancel');

    // Act
    store.getState().changed({ subscription: { ...ACTIVE, status: 'Cancelled' } });

    // Assert
    const { status } = store.getState();
    expect(status.state === 'loaded' ? status.subscription?.status : null).toBe('Cancelled');
    expect(store.getState().live).toBe(true);
    expect(store.getState().firstPaidAt).toBe(LIVE.firstPaidAt);
    expect(onLive).not.toHaveBeenCalled();
  });

  it('given a paid subscription told live before its first payment was read, when it arrives, then the account is read for it once (AF-02)', async () => {
    // Arrange
    const { store, answers, read } = setup();
    await store.getState().load();
    answers.splice(0, answers.length, LIVE);
    read.mockClear();

    // Act
    store.getState().changed({ subscription: ACTIVE });
    await vi.waitFor(() => {
      expect(store.getState().firstPaidAt).toBe(LIVE.firstPaidAt);
    });
    store.getState().changed({ subscription: { ...ACTIVE, status: 'Cancelled' } });

    // Assert
    expect(read).toHaveBeenCalledOnce();
  });

  it('given a grant told live, when it arrives, then no first payment is looked for', async () => {
    // Arrange
    const { store, read } = setup();
    await store.getState().load();
    read.mockClear();

    // Act
    store.getState().changed({ subscription: { ...ACTIVE, source: 'Grant', period: null } });

    // Assert
    expect(read).not.toHaveBeenCalled();
  });

  it('given an account, when loaded, then the first payment is kept to count the refund window from (AF-02)', async () => {
    // Arrange
    const { store } = await subscribed();

    // Assert
    expect(store.getState().firstPaidAt).toBe('2026-12-10T09:00:00Z');
  });

  it("given the installed apps, when Paddle's buyer support site is asked for, then the platform opens it (AF-02)", async () => {
    // Arrange
    const openBuyerSupport = vi.fn(() => Promise.resolve(true));
    const { store } = await subscribed({ openBuyerSupport });

    // Act
    await store.getState().openBuyerSupport();

    // Assert
    expect(store.getState().opensBuyerSupport).toBe(true);
    expect(openBuyerSupport).toHaveBeenCalledOnce();
  });

  it("given the web, when the store is made, then Paddle's buyer support site is a plain link", async () => {
    // Arrange
    const { store } = await subscribed();

    // Act
    await store.getState().openBuyerSupport();

    // Assert
    expect(store.getState().opensBuyerSupport).toBe(false);
  });

  it('given no portal opener, when the portal is chosen, then nothing is asked', async () => {
    // Arrange
    const { store, openPortal } = await subscribed({ preparePortal: null });

    // Act
    await store.getState().openPortal('overview');

    // Assert
    expect(openPortal).not.toHaveBeenCalled();
  });

  it('given a device signing out, when it forgets, then nothing of the portal stays', async () => {
    // Arrange
    const { store, openPortal } = await subscribed();
    openPortal.mockResolvedValueOnce({ ...PORTAL_LINKS, cancel: null });
    await store.getState().openPortal('cancel');

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState()).toMatchObject({
      firstPaidAt: null,
      portalOpening: null,
      portalError: null,
      portalFellBack: false,
      portalMissing: [],
      portalOpened: false,
    });
  });
});

describe('ending the subscription (UC-76)', () => {
  const ENDED: SubscriptionView = { ...ACTIVE, status: 'Ended', active: false };
  const ENDED_ANSWER: AccountSubscription = {
    paymentsEnabled: true,
    subscription: ENDED,
    firstPaidAt: '2026-12-10T09:00:00Z',
    vaultDeletesAt: '2027-02-14T12:00:00+00:00',
    vaultDeletedAt: null,
  };

  it('given an ended subscription, when loaded, then the day the server deletes the vault is kept', async () => {
    // Arrange
    const { store, answers } = setup();
    answers.splice(0, answers.length, ENDED_ANSWER);

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().live).toBe(false);
    expect(store.getState().vaultDeletesAt).toBe('2027-02-14T12:00:00+00:00');
    expect(store.getState().vaultDeletedAt).toBeNull();
  });

  it('given an ended subscription, when subscribed again (AF-01), then no deletion date is kept', async () => {
    // Arrange
    const { store, answers } = setup();
    answers.splice(0, answers.length, ENDED_ANSWER, { ...LIVE, vaultDeletesAt: null, vaultDeletedAt: null });
    await store.getState().load();

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().live).toBe(true);
    expect(store.getState().vaultDeletesAt).toBeNull();
  });

  it('given a vault the server deleted, when loaded, then when it was deleted is kept', async () => {
    // Arrange
    const { store, answers } = setup();
    answers.splice(0, answers.length, {
      ...ENDED_ANSWER,
      vaultDeletesAt: null,
      vaultDeletedAt: '2027-02-14T03:00:00Z',
    });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().vaultDeletedAt).toBe('2027-02-14T03:00:00Z');
  });

  it('given a live subscription, when the hub tells it ended, then the account is read once for the deletion date', async () => {
    // Arrange
    const { store, answers, read } = setup();
    answers.splice(0, answers.length, LIVE);
    await store.getState().load();
    answers.splice(0, answers.length, ENDED_ANSWER);
    read.mockClear();

    // Act
    store.getState().changed({ subscription: ENDED });
    await vi.waitFor(() => {
      expect(store.getState().vaultDeletesAt).toBe(ENDED_ANSWER.vaultDeletesAt);
    });
    store.getState().changed({ subscription: ENDED });

    // Assert
    expect(read).toHaveBeenCalledOnce();
    expect(store.getState().live).toBe(false);
  });

  it('given a deletion date kept, when the device signs out, then it is forgotten', async () => {
    // Arrange
    const { store, answers } = setup();
    answers.splice(0, answers.length, ENDED_ANSWER);
    await store.getState().load();

    // Act
    store.getState().forget();

    // Assert
    expect(store.getState().vaultDeletesAt).toBeNull();
    expect(store.getState().vaultDeletedAt).toBeNull();
  });
});
