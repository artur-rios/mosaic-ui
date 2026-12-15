import type { PlanChangePreview, ServerOffer, SubscriptionView } from '@mosaic/core';
import { formatCharge, PLAN_CATALOG } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { BillingState } from '../stores/billing-store';
import type { PlansState, PlansStatus } from '../stores/plans-store';
import { PlansScreen } from './PlansScreen';
import { PLANS_PATH } from './paths';

const PAID: ServerOffer = { paymentsEnabled: true, usdBeforeTax: true, plans: [...PLAN_CATALOG], limits: null };

function show(status: PlansStatus) {
  const load = vi.fn(() => Promise.resolve());
  const store = createStore<PlansState>()(() => ({ status, load }));
  const router = createMemoryRouter([{ path: PLANS_PATH, element: <PlansScreen store={store} /> }], {
    initialEntries: [PLANS_PATH],
  });
  render(<RouterProvider router={router} />);
  return { load };
}

function detail(term: string): string | null {
  return screen.getByText(term, { selector: 'dt' }).nextElementSibling?.textContent ?? null;
}

describe('PlansScreen', () => {
  it('given the plans screen opens, when shown, then it asks the server (UC-71 step 3)', () => {
    // Act
    const { load } = show({ state: 'loading' });

    // Assert
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe('Loading the plans…');
  });

  it("given a server with payments, when shown, then it lists the server's plans and prices, USD before tax (step 3)", () => {
    // Act
    show({ state: 'loaded', offer: PAID });

    // Assert
    const rows = screen
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.textContent);
    expect(rows).toEqual([
      'Sync1 GB50 MB$4 / R$19,90$40 / R$199,00',
      'Sync Plus10 GB200 MB$8 / R$39,90$80 / R$399,00',
      'Sync Pro100 GB200 MB$15 / R$74,90$150 / R$749,00',
    ]);
    expect(screen.getByText(/Prices in US dollars are before tax/u)).toBeTruthy();
    // Without the account's subscription (a screen shown without one), nothing offers to subscribe.
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("given a server without payments, when shown, then it has no plans and shows the server's limits (AF-01)", () => {
    // Act
    show({
      state: 'loaded',
      offer: {
        paymentsEnabled: false,
        usdBeforeTax: true,
        plans: [],
        limits: { quotaBytes: 5 * 1024 ** 3, itemBytes: 2 * 1024 ** 2 },
      },
    });

    // Assert
    expect(screen.getByText('This server takes no payments, so it has no plans.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(detail('Storage per account')).toBe('5 GB');
    expect(detail('Largest item')).toBe('2 MB');
  });

  it('given a server without payments or limits, when shown, then it says there is no limit (AF-01)', () => {
    // Act
    show({
      state: 'loaded',
      offer: { paymentsEnabled: false, usdBeforeTax: true, plans: [], limits: { quotaBytes: null, itemBytes: null } },
    });

    // Assert
    expect(detail('Storage per account')).toBe('No limit');
    expect(detail('Largest item')).toBe('No limit');
  });

  it.each(['remote-unavailable', 'remote-timeout'])(
    'given the server cannot be reached (%s), when shown, then it says the plans cannot be shown now (AF-02)',
    async (code) => {
      // Arrange
      const { load } = show({ state: 'failed', code });

      // Act
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

      // Assert
      expect(screen.getByRole('alert').textContent).toBe(
        'The plans cannot be shown now: the server cannot be reached.',
      );
      expect(load).toHaveBeenCalledTimes(2);
    },
  );

  it('given an answer the app cannot read, when shown, then it says the plans cannot be shown now', () => {
    // Act
    show({ state: 'failed', code: 'remote-bad-response' });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The plans cannot be shown now. Try again later.');
  });

  it('given a vault not kept on a server, when shown, then it says there are no plans to show', () => {
    // Act
    show({ state: 'failed', code: 'no-server' });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'This vault is not kept on a Mosaic server, so there are no plans to show.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  describe('subscribing (UC-72)', () => {
    const ACTIVE = {
      source: 'Paddle',
      plan: 'SyncPlus',
      period: 'Yearly',
      status: 'Active',
      active: true,
      currentPeriodEndsAt: '2027-12-15T12:00:00+00:00',
      scheduledChange: null,
      paysWithPix: false,
    } as const;

    function billingOf(state: Partial<BillingState>) {
      const subscribe = vi.fn(() => Promise.resolve());
      const closedCheckout = vi.fn();
      const load = vi.fn(() => Promise.resolve());
      const propose = vi.fn(() => Promise.resolve());
      const cancelProposal = vi.fn();
      const confirmChange = vi.fn(() => Promise.resolve());
      const keep = vi.fn(() => Promise.resolve());
      const store = createStore<BillingState>()(() => ({
        status: { state: 'loaded', paymentsEnabled: true, subscription: null },
        live: false,
        pending: null,
        starting: null,
        error: null,
        load,
        subscribe,
        changed: () => undefined,
        closedCheckout,
        forget: () => undefined,
        proposal: null,
        changing: false,
        pendingChange: null,
        changeError: null,
        propose,
        cancelProposal,
        confirmChange,
        keep,
        ...state,
      }));
      return { store, subscribe, closedCheckout, load, propose, cancelProposal, confirmChange, keep };
    }

    function showWith(billing: ReturnType<typeof billingOf>) {
      const plans = createStore<PlansState>()(() => ({
        status: { state: 'loaded', offer: PAID },
        load: () => Promise.resolve(),
      }));
      const router = createMemoryRouter(
        [{ path: PLANS_PATH, element: <PlansScreen store={plans} billing={billing.store} /> }],
        { initialEntries: [PLANS_PATH] },
      );
      render(<RouterProvider router={router} />);
    }

    it('given an account without a plan, when shown, then it says syncing needs one and offers each plan by period (step 1)', async () => {
      // Arrange
      const billing = billingOf({});
      const user = userEvent.setup();

      // Act
      showWith(billing);
      await user.click(screen.getByRole('button', { name: 'Subscribe to Sync Plus, yearly' }));

      // Assert
      expect(billing.load).toHaveBeenCalled();
      expect(screen.getByText(/Syncing through this server needs a plan/u).textContent).toContain(
        'the vault keeps working on this device',
      );
      expect(screen.getAllByRole('button', { name: /^Subscribe to / }).map((button) => button.textContent)).toEqual([
        'Sync, monthly',
        'Sync, yearly',
        'Sync Plus, monthly',
        'Sync Plus, yearly',
        'Sync Pro, monthly',
        'Sync Pro, yearly',
      ]);
      expect(billing.subscribe).toHaveBeenCalledWith('SyncPlus', 'Yearly');
    });

    it('given a payment pending, when shown, then it says so, still offers the plans, and the User can say the checkout was closed (step 4, AF-01)', async () => {
      // Arrange
      const billing = billingOf({ pending: { plan: 'Sync', period: 'Monthly', since: 0 } });
      const user = userEvent.setup();

      // Act
      showWith(billing);
      await user.click(screen.getByRole('button', { name: 'I closed the checkout without paying' }));

      // Assert
      expect(screen.getByText(/Waiting for Paddle to confirm the payment for Sync, monthly/u)).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /^Subscribe to / })).toHaveLength(6);
      expect(billing.closedCheckout).toHaveBeenCalledOnce();
    });

    it('given a live subscription, when shown, then it shows the plan and offers no Subscribe (AF-04)', () => {
      // Act
      showWith(billingOf({ status: { state: 'loaded', paymentsEnabled: true, subscription: ACTIVE }, live: true }));

      // Assert
      expect(screen.getByText(/Your plan: Sync Plus, yearly/u)).toBeTruthy();
      expect(screen.queryByRole('button', { name: /^Subscribe to / })).toBeNull();
      expect(screen.queryByText(/needs a plan/u)).toBeNull();
    });

    it('given a checkout starting, when shown, then the Subscribe buttons wait', () => {
      // Act
      showWith(billingOf({ starting: { plan: 'Sync', period: 'Monthly' } }));

      // Assert
      for (const button of screen.getAllByRole('button', { name: /^Subscribe to / })) {
        expect(button).toHaveProperty('disabled', true);
      }
      expect(screen.getByRole('status').textContent).toBe('Opening the checkout…');
    });

    it.each([
      ['subscription-exists', 'This account already has a plan.'],
      ['payments-disabled', 'This server takes no payments'],
      ['checkout-unavailable', 'Paddle cannot be reached'],
      ['too-many-attempts', 'Too many checkouts were started'],
      ['remote-unavailable', 'The server cannot be reached'],
      ['checkout-not-opened', 'The checkout could not be opened on this device'],
      ['unexpected', 'The checkout could not be started'],
    ])(
      'given the checkout could not start (%s), when shown, then it says why and nothing was charged',
      (code, text) => {
        // Act
        showWith(billingOf({ error: code }));

        // Assert
        expect(screen.getByRole('alert').textContent).toContain(text);
      },
    );
  });

  describe('changing the plan (UC-73)', () => {
    const RENEWS = '2027-12-15T12:00:00+00:00';
    const RENEWS_ON = new Date(RENEWS).toLocaleDateString();
    const MB = 1024 ** 2;
    const SUBSCRIPTION: SubscriptionView = {
      source: 'Paddle',
      plan: 'SyncPlus',
      period: 'Yearly',
      status: 'Active',
      active: true,
      currentPeriodEndsAt: RENEWS,
      scheduledChange: null,
      paysWithPix: false,
    };

    function billingWith(subscription: SubscriptionView, state: Partial<BillingState> = {}) {
      const propose = vi.fn(() => Promise.resolve());
      const cancelProposal = vi.fn();
      const confirmChange = vi.fn(() => Promise.resolve());
      const keep = vi.fn(() => Promise.resolve());
      const store = createStore<BillingState>()(() => ({
        status: { state: 'loaded', paymentsEnabled: true, subscription },
        live: subscription.active,
        pending: null,
        starting: null,
        error: null,
        load: () => Promise.resolve(),
        subscribe: () => Promise.resolve(),
        changed: () => undefined,
        closedCheckout: () => undefined,
        forget: () => undefined,
        proposal: null,
        changing: false,
        pendingChange: null,
        changeError: null,
        propose,
        cancelProposal,
        confirmChange,
        keep,
        ...state,
      }));
      const plans = createStore<PlansState>()(() => ({
        status: { state: 'loaded', offer: PAID },
        load: () => Promise.resolve(),
      }));
      const router = createMemoryRouter(
        [{ path: PLANS_PATH, element: <PlansScreen store={plans} billing={store} /> }],
        { initialEntries: [PLANS_PATH] },
      );
      render(<RouterProvider router={router} />);
      return { propose, cancelProposal, confirmChange, keep };
    }

    function preview(overrides: Partial<PlanChangePreview>): PlanChangePreview {
      return {
        plan: 'SyncPro',
        period: 'Yearly',
        when: 'Now',
        effectiveAt: null,
        chargeNow: { amountMinor: 46700, currency: 'USD', at: null },
        renewal: { amountMinor: 15000, currency: 'USD', at: RENEWS },
        ...overrides,
      };
    }

    function confirmation(): string {
      return screen.getByRole('group', { name: 'Confirm the change' }).textContent;
    }

    it('given a live paid plan, when shown, then every other plan and period is offered as a change (step 1)', async () => {
      // Arrange
      const user = userEvent.setup();
      const billing = billingWith(SUBSCRIPTION);

      // Act
      await user.click(screen.getByRole('button', { name: 'Change to Sync Pro, yearly' }));

      // Assert
      expect(screen.getAllByRole('button', { name: /^Change to / }).map((button) => button.textContent)).toEqual([
        'Sync, monthly',
        'Sync, yearly',
        'Sync Plus, monthly',
        'Sync Pro, monthly',
        'Sync Pro, yearly',
      ]);
      expect(billing.propose).toHaveBeenCalledWith('SyncPro', 'Yearly');
    });

    it('given an upgrade previewed, when shown, then it says it applies now with what is charged, and confirms it', async () => {
      // Arrange
      const user = userEvent.setup();
      const billing = billingWith(SUBSCRIPTION, {
        proposal: { plan: 'SyncPro', period: 'Yearly', preview: preview({}) },
      });

      // Act
      await user.click(screen.getByRole('button', { name: 'Confirm' }));

      // Assert
      expect(confirmation()).toContain(formatCharge({ amountMinor: 46700, currency: 'USD', at: null }));
      expect(confirmation()).toContain('Applies now:');
      expect(confirmation()).toContain(`each year from ${RENEWS_ON}`);
      expect(billing.confirmChange).toHaveBeenCalledOnce();
    });

    it('given a downgrade previewed, when shown, then it says it applies at the renewal with nothing charged now', async () => {
      // Arrange
      const user = userEvent.setup();
      const billing = billingWith(SUBSCRIPTION, {
        proposal: {
          plan: 'Sync',
          period: 'Yearly',
          preview: preview({ plan: 'Sync', when: 'Renewal', effectiveAt: RENEWS, chargeNow: null }),
        },
      });

      // Act
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      // Assert
      expect(confirmation()).toContain(`Applies at the renewal on ${RENEWS_ON}: nothing is charged now`);
      expect(confirmation()).not.toContain('Pix');
      expect(billing.cancelProposal).toHaveBeenCalledOnce();
    });

    it('given a plan paid with Pix, when a change is previewed, then it says Paddle asks to authorize the new amount (AF-01)', () => {
      // Act
      billingWith(
        { ...SUBSCRIPTION, paysWithPix: true },
        {
          proposal: {
            plan: 'SyncPro',
            period: 'Yearly',
            preview: preview({ when: 'Renewal', effectiveAt: RENEWS, chargeNow: null }),
          },
        },
      );

      // Assert
      expect(confirmation()).toContain(
        'At the renewal, Paddle asks you to authorize the new amount with Pix; until you do, the subscription shows as past due.',
      );
    });

    it('given a bigger plan monthly from a yearly one, when previewed, then it waits for the renewal and says how to get the space now', () => {
      // Act
      billingWith(SUBSCRIPTION, {
        proposal: {
          plan: 'SyncPro',
          period: 'Monthly',
          preview: preview({ period: 'Monthly', when: 'Renewal', effectiveAt: RENEWS, chargeNow: null }),
        },
      });

      // Assert
      expect(confirmation()).toContain('To get the space now, change to Sync Pro, yearly.');
    });

    it('given a downgrade the data does not fit, when refused, then it says how much to delete first (AF-02)', () => {
      // Act
      billingWith(SUBSCRIPTION, { changeError: { code: 'data-too-large', plan: 'Sync', excessBytes: 300 * MB } });

      // Assert
      expect(screen.getByRole('alert').textContent).toContain('delete at least 300 MB');
    });

    it('given a change at once pending, when shown, then it waits for Paddle to confirm it (step 2)', () => {
      // Act
      billingWith(SUBSCRIPTION, { pendingChange: { plan: 'SyncPro', period: 'Yearly', since: 0 } });

      // Assert
      expect(screen.getByRole('status').textContent).toContain(
        'Waiting for Paddle to confirm the change to Sync Pro, yearly',
      );
    });

    it('given a scheduled downgrade the data outgrew, when shown, then it says when, how much to delete, and keeps the plan (AF-03, AF-04)', async () => {
      // Arrange
      const user = userEvent.setup();
      const billing = billingWith({
        ...SUBSCRIPTION,
        scheduledChange: { plan: 'Sync', period: 'Yearly', effectiveAt: RENEWS, excessBytes: 12 * MB },
      });

      // Act
      await user.click(screen.getByRole('button', { name: 'Keep my plan' }));

      // Assert
      expect(screen.getByText(new RegExp(`Changes to Sync, yearly on ${RENEWS_ON}`, 'u'))).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain('delete at least 12 MB');
      expect(screen.queryByRole('button', { name: /^Change to / })).toBeNull();
      expect(billing.keep).toHaveBeenCalledOnce();
    });

    it.each<[string, Partial<SubscriptionView>, string]>([
      ['a grant', { source: 'Grant', period: null }, "given by the server's owner"],
      ['a past-due plan', { status: 'PastDue' }, 'Change the plan once it is paid'],
      ['a cancelled plan', { status: 'Cancelled' }, 'cannot be changed'],
    ])('given %s, when shown, then no change is offered, and it says why', (_, overrides, text) => {
      // Act
      billingWith({ ...SUBSCRIPTION, ...overrides });

      // Assert
      expect(screen.queryByRole('button', { name: /^Change to / })).toBeNull();
      expect(screen.getByText(new RegExp(text, 'u'))).toBeTruthy();
    });
  });
});
