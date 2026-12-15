import {
  CheckoutUnavailableError,
  PaymentsDisabledError,
  PlanChangeRefusedError,
  RemoteUnavailableError,
  SubscriptionExistsError,
  type AccountSubscription,
  type PlanChangeMade,
  type PlanChangePreview,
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

const NONE: AccountSubscription = { paymentsEnabled: true, subscription: null };

/** A plan change's calls, for tests of subscribing that never make them. */
const NO_CHANGES = { previewChange: vi.fn(), changePlan: vi.fn(), keepPlan: vi.fn() };
const LIVE: AccountSubscription = { paymentsEnabled: true, subscription: ACTIVE };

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
    billing: () => ({ read, startCheckout, previewChange, changePlan, keepPlan }),
    openCheckout: prepare,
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
    answers.splice(0, answers.length, { paymentsEnabled: true, subscription: { ...ACTIVE, plan: 'SyncPro' } });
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
    answers.splice(0, answers.length, { paymentsEnabled: true, subscription: SCHEDULED });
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
    answers.splice(0, answers.length, { paymentsEnabled: true, subscription: SCHEDULED });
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
