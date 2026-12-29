import type { PlanChangePreview, ServerOffer, SubscriptionView } from '@mosaic/core';
import { PLAN_CATALOG } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { BillingState } from '../stores/billing-store';
import type { PlansState, PlansStatus } from '../stores/plans-store';
import { PlansScreen } from './PlansScreen';
import { PLANS_PATH } from './paths';

const PAID: ServerOffer = { paymentsEnabled: true, plans: [...PLAN_CATALOG], limits: null };

function show(status: PlansStatus) {
  const load = vi.fn(() => Promise.resolve());
  const store = createStore<PlansState>()(() => ({ status, load }));
  const router = createMemoryRouter([{ path: PLANS_PATH, element: <PlansScreen store={store} /> }], {
    initialEntries: [PLANS_PATH],
  });
  render(<RouterProvider router={router} />);
  return { load };
}

/** A billing store's customer area and deletion state, none of it in use. */
const NO_PORTAL = {
  vaultDeletesAt: null,
  vaultDeletedAt: null,
  portalOpening: false,
  portalError: null,
  portalOpened: false,
  openPortal: () => Promise.resolve(),
  returned: () => undefined,
} satisfies Partial<BillingState>;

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

  it("given a server with payments, when shown, then it lists the server's plans and prices in each currency, paid by card (step 3)", () => {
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
    expect(
      screen.getByText('You pay in Brazilian reais or US dollars, as your billing country decides, by card.'),
    ).toBeTruthy();
    expect(screen.queryByText(/tax/u)).toBeNull();
    // Without the account's subscription (a screen shown without one), nothing offers to subscribe.
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('given a server that has not read its prices yet, when shown, then each plan says its price is at the checkout', () => {
    // Act
    show({ state: 'loaded', offer: { ...PAID, plans: PAID.plans.map((plan) => ({ ...plan, prices: [] })) } });

    // Assert
    const cells = screen
      .getAllByRole('row')
      .slice(1)
      .flatMap((row) => [...row.querySelectorAll('td')].slice(2).map((cell) => cell.textContent));
    expect(new Set(cells)).toEqual(new Set(['Price at checkout']));
  });

  it('given a server selling in another currency too, when shown, then that price shows as well', () => {
    // Arrange
    const plans = PLAN_CATALOG.map((plan, index) =>
      index === 0
        ? {
            ...plan,
            prices: plan.prices.map((price) => ({
              ...price,
              amounts: [...price.amounts, { currency: 'EUR', amount: 350 }],
            })),
          }
        : plan,
    );

    // Act
    show({ state: 'loaded', offer: { ...PAID, plans } });

    // Assert
    expect(screen.getAllByRole('row')[1]?.textContent).toContain('$4 / R$19,90 / €3.50');
  });

  it("given a server without payments, when shown, then it has no plans and shows the server's limits (AF-01)", () => {
    // Act
    show({
      state: 'loaded',
      offer: {
        paymentsEnabled: false,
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
      offer: { paymentsEnabled: false, plans: [], limits: { quotaBytes: null, itemBytes: null } },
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
      source: 'Paid',
      plan: 'SyncPlus',
      period: 'Yearly',
      status: 'Active',
      active: true,
      currentPeriodEndsAt: '2027-12-15T12:00:00+00:00',
      scheduledChange: null,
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
        ...NO_PORTAL,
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

    it('given a subscription that ended (UC-76), when shown, then it says syncing stopped, when the server deletes its copy, and offers subscribing again (AF-01)', () => {
      // Arrange
      const deletesAt = '2027-02-14T12:00:00+00:00';
      const billing = billingOf({
        status: {
          state: 'loaded',
          paymentsEnabled: true,
          subscription: { ...ACTIVE, status: 'Ended', active: false },
        },
        vaultDeletesAt: deletesAt,
      });

      // Act
      showWith(billing);

      // Assert
      expect(screen.getByRole('heading', { name: 'Subscribe again' })).toBeTruthy();
      const notice = screen.getByRole('status');
      expect(notice.textContent).toContain(
        'Your subscription ended, so syncing stopped. Your data stays on this device.',
      );
      expect(notice.textContent).toContain(
        `The server deletes its copy of the vault on ${new Date(deletesAt).toLocaleDateString()}.`,
      );
      expect(within(notice).getByRole('link', { name: 'Move the vault' })).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /^Subscribe to / }).length).toBeGreaterThan(0);
    });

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
      expect(screen.getByText(/Waiting for the payment for Sync, monthly to be confirmed/u)).toBeTruthy();
      expect(screen.getAllByRole('button', { name: /^Subscribe to / })).toHaveLength(6);
      expect(billing.closedCheckout).toHaveBeenCalledOnce();
    });

    it('given a live subscription, when shown, then it shows the plan and offers no Subscribe (AF-04)', () => {
      // Act
      showWith(billingOf({ status: { state: 'loaded', paymentsEnabled: true, subscription: ACTIVE }, live: true }));

      // Assert
      expect(screen.getByText(/Your plan: Sync Plus, yearly/u)).toBeTruthy();
      expect([...screen.getByText(/Your plan: Sync Plus, yearly/u).classList]).toEqual(['card', 'plan-current']);
      expect(screen.queryByRole('button', { name: /^Subscribe to / })).toBeNull();
      expect(screen.queryByText(/needs a plan/u)).toBeNull();
    });

    it("given a grant, when shown, then it says the server's owner granted it and when it ends, and offers no Subscribe", () => {
      // Arrange
      const grant = {
        ...ACTIVE,
        source: 'Grant' as const,
        plan: 'SyncPro' as const,
        period: null,
        currentPeriodEndsAt: null,
      };

      // Act
      showWith(billingOf({ status: { state: 'loaded', paymentsEnabled: true, subscription: grant }, live: true }));

      // Assert
      expect(screen.getByText("Your plan: Sync Pro, granted by the server's owner. No end.")).toBeTruthy();
      expect(screen.queryByText(/Renews/u)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Subscribe to / })).toBeNull();
      expect(screen.queryByRole('button', { name: /billing/iu })).toBeNull();
    });

    it('given the plans to subscribe to, when shown, then each is a card with its periods', () => {
      // Act
      showWith(billingOf({}));

      // Assert
      const cards = new Set(
        screen.getAllByRole('button', { name: /^Subscribe to / }).map((button) => button.closest('li')),
      );
      expect(cards.size).toBe(3);
      expect([...cards].map((card) => card?.className)).toEqual(['card', 'card', 'card']);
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
      ['checkout-unavailable', 'payments cannot be reached'],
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
      source: 'Paid',
      plan: 'SyncPlus',
      period: 'Yearly',
      status: 'Active',
      active: true,
      currentPeriodEndsAt: RENEWS,
      scheduledChange: null,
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
        ...NO_PORTAL,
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
        price: {
          period: 'Yearly',
          amounts: [
            { currency: 'BRL', amount: 74900 },
            { currency: 'USD', amount: 15000 },
          ],
        },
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

    it('given a bigger plan for the same period previewed, when shown, then it says the difference is charged now and the new price, and confirms it', async () => {
      // Arrange
      const user = userEvent.setup();
      const billing = billingWith(SUBSCRIPTION, {
        proposal: { plan: 'SyncPro', period: 'Yearly', preview: preview({}) },
      });

      // Act
      await user.click(screen.getByRole('button', { name: 'Confirm' }));

      // Assert
      expect(confirmation()).toContain(
        'Applies now: the difference for the rest of this period is charged to your card. Then $150 / R$749,00 each year.',
      );
      expect(billing.confirmChange).toHaveBeenCalledOnce();
    });

    it('given a change previewed, when shown, then confirming it is the main action and cancelling is not', () => {
      // Act
      billingWith(SUBSCRIPTION, { proposal: { plan: 'SyncPro', period: 'Yearly', preview: preview({}) } });

      // Assert
      expect(screen.getByRole('button', { name: 'Confirm' }).className).toBe('button-primary');
      expect(screen.getByRole('button', { name: 'Cancel' }).className).toBe('');
      expect(document.querySelectorAll('.button-primary')).toHaveLength(1);
    });

    it('given yearly from monthly previewed, when shown, then it says the year is charged now less a credit', () => {
      // Act
      billingWith(
        { ...SUBSCRIPTION, period: 'Monthly' },
        { proposal: { plan: 'Sync', period: 'Yearly', preview: preview({ plan: 'Sync' }) } },
      );

      // Assert
      expect(confirmation()).toContain(
        'Applies now: the year is charged to your card, less a credit for the unused part of this month.',
      );
    });

    it('given a preview without a price, when shown, then it says when it applies and no price', () => {
      // Act
      billingWith(SUBSCRIPTION, { proposal: { plan: 'SyncPro', period: 'Yearly', preview: preview({ price: null }) } });

      // Assert
      expect(confirmation()).toContain('is charged to your card.');
      expect(confirmation()).not.toContain('Then');
    });

    it('given a downgrade previewed, when shown, then it says it applies at the renewal with nothing charged now', async () => {
      // Arrange
      const user = userEvent.setup();
      const billing = billingWith(SUBSCRIPTION, {
        proposal: {
          plan: 'Sync',
          period: 'Yearly',
          preview: preview({
            plan: 'Sync',
            when: 'Renewal',
            effectiveAt: RENEWS,
            price: {
              period: 'Yearly',
              amounts: [
                { currency: 'BRL', amount: 19900 },
                { currency: 'USD', amount: 4000 },
              ],
            },
          }),
        },
      });

      // Act
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      // Assert
      expect(confirmation()).toContain(
        `Applies at the renewal on ${RENEWS_ON}: nothing is charged now. Then $40 / R$199,00 each year.`,
      );
      expect(billing.cancelProposal).toHaveBeenCalledOnce();
    });

    it('given a bigger plan monthly from a yearly one, when previewed, then it waits for the renewal and says how to get the space now', () => {
      // Act
      billingWith(SUBSCRIPTION, {
        proposal: {
          plan: 'SyncPro',
          period: 'Monthly',
          preview: preview({ period: 'Monthly', when: 'Renewal', effectiveAt: RENEWS }),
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

    it('given a change at once pending, when shown, then it waits for the payment to confirm it (step 2)', () => {
      // Act
      billingWith(SUBSCRIPTION, { pendingChange: { plan: 'SyncPro', period: 'Yearly', since: 0 } });

      // Assert
      expect(screen.getByRole('status').textContent).toContain(
        'Waiting for the payment to confirm the change to Sync Pro, yearly',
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
      ['an unpaid plan', { status: 'Unpaid', active: false }, 'pay it in the customer area first'],
      ['a cancelled plan', { status: 'Cancelled' }, 'cannot be changed'],
    ])('given %s, when shown, then no change is offered, and it says why', (_, overrides, text) => {
      // Act
      billingWith({ ...SUBSCRIPTION, ...overrides });

      // Assert
      expect(screen.queryByRole('button', { name: /^Change to / })).toBeNull();
      expect(screen.getByText(new RegExp(text, 'u'))).toBeTruthy();
    });
  });

  describe('managing billing (UC-74)', () => {
    const NOW = Date.parse('2026-12-15T12:00:00Z');
    const ENDS = '2027-01-10T09:00:00+00:00';
    const SUBSCRIPTION: SubscriptionView = {
      source: 'Paid',
      plan: 'SyncPlus',
      period: 'Monthly',
      status: 'Active',
      active: true,
      currentPeriodEndsAt: ENDS,
      scheduledChange: null,
    };

    function billingWith(subscription: SubscriptionView, state: Partial<BillingState> = {}, now = NOW) {
      const openPortal = vi.fn(() => Promise.resolve());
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
        propose: () => Promise.resolve(),
        cancelProposal: () => undefined,
        confirmChange: () => Promise.resolve(),
        keep: () => Promise.resolve(),
        ...NO_PORTAL,
        openPortal,
        ...state,
      }));
      const plans = createStore<PlansState>()(() => ({
        status: { state: 'loaded', offer: PAID },
        load: () => Promise.resolve(),
      }));
      const router = createMemoryRouter(
        [{ path: PLANS_PATH, element: <PlansScreen store={plans} billing={store} now={() => now} /> }],
        { initialEntries: [PLANS_PATH] },
      );
      render(<RouterProvider router={router} />);
      return { openPortal };
    }

    function billing() {
      return screen.getByRole('region', { name: 'Billing' });
    }

    it('given a paid subscription, when Manage billing is chosen, then the customer area is opened (step 1)', async () => {
      // Arrange
      const user = userEvent.setup();
      const { openPortal } = billingWith(SUBSCRIPTION);

      // Act
      await user.click(screen.getByRole('button', { name: 'Manage billing' }));

      // Assert
      expect(billing().textContent).toContain(
        'Your card, bills, receipts, refunds and cancelling are in the customer area, which opens apart from Mosaic.',
      );
      expect(openPortal).toHaveBeenCalledOnce();
      expect(screen.getAllByRole('button', { name: /billing|cancel|payment method/iu })).toHaveLength(1);
    });

    it('given a paid subscription, when shown, then it says a refund is asked for in the customer area within 7 days (AF-02)', () => {
      // Act
      billingWith(SUBSCRIPTION);

      // Assert
      expect(billing().textContent).toContain(
        'Within 7 days of a payment you can ask for its refund there: it is refunded in full and the subscription ends at once. See the refund policy.',
      );
      expect(within(billing()).getByRole('link', { name: 'refund policy' }).getAttribute('href')).toBe(
        '/refund-policy',
      );
    });

    it('given a grant, when shown, then there is no billing to manage', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, source: 'Grant', period: null });

      // Assert
      expect(screen.queryByRole('region', { name: 'Billing' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Manage billing' })).toBeNull();
    });

    it('given a cancelled subscription, when shown, then it ends with the period paid and billing is still managed (AF-01)', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, status: 'Cancelled' });

      // Assert
      expect(
        screen.getByText(
          `Your plan: Sync Plus, monthly (cancelled: it ends at the end of the period paid). Ends on ${new Date(ENDS).toLocaleDateString()}.`,
        ),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Manage billing' })).toBeTruthy();
    });

    it('given a cancelled subscription past its period paid, when shown, then it says it ends shortly and syncing goes on', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, status: 'Cancelled' }, {}, Date.parse('2027-01-11T00:00:00Z'));

      // Assert
      expect(
        screen.getByText(
          `Your plan: Sync Plus, monthly (cancelled). The period paid ended on ${new Date(ENDS).toLocaleDateString()}: the subscription ends shortly, once the payment is settled. Syncing goes on until then.`,
        ),
      ).toBeTruthy();
    });

    it('given a past-due subscription, when shown, then it says the payment is retried, syncing goes on, and to check the card', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, status: 'PastDue' });

      // Assert
      expect(screen.getByText(/^Your plan: Sync Plus, monthly \(payment late: it is being retried\)\./u)).toBeTruthy();
      expect(billing().textContent).toContain(
        'The latest payment is late and being retried: syncing goes on. Check your card in the customer area.',
      );
      expect(screen.getByRole('button', { name: 'Manage billing' })).toBeTruthy();
    });

    it.each([
      ['Unpaid', 'Pay the overdue bill', 'button-primary', 1],
      ['PastDue', 'Manage billing', '', 0],
    ] as const)(
      'given a subscription that is %s, when shown, then "%s" is the main action only when a payment is overdue',
      (status, name, className, primary) => {
        // Act
        billingWith({ ...SUBSCRIPTION, status, active: status !== 'Unpaid' });

        // Assert
        expect(screen.getByRole('button', { name }).className).toBe(className);
        expect(document.querySelectorAll('.button-primary, button[type="submit"]')).toHaveLength(primary);
      },
    );

    it('given a subscription suspended for a payment overdue, when shown, then it says syncing is paused, nothing is deleted, and offers to pay the bill (FR-BL-15)', async () => {
      // Arrange
      const user = userEvent.setup();
      const { openPortal } = billingWith({ ...SUBSCRIPTION, status: 'Unpaid', active: false });

      // Act
      await user.click(screen.getByRole('button', { name: 'Pay the overdue bill' }));

      // Assert
      expect(screen.getByText('Your plan: Sync Plus, monthly (payment overdue: syncing is paused).')).toBeTruthy();
      expect(within(billing()).getByRole('alert').textContent).toBe(
        'A payment is overdue, so syncing is paused: your changes stay on your devices, and nothing is deleted. Pay the bill in the customer area and syncing goes on.',
      );
      expect(screen.queryByRole('button', { name: /^Subscribe to / })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Change to / })).toBeNull();
      expect(screen.queryByText(/deletes/u)).toBeNull();
      expect(openPortal).toHaveBeenCalledOnce();
    });

    it('given the customer area opening, when shown, then it says so and its button waits', () => {
      // Act
      billingWith(SUBSCRIPTION, { portalOpening: true });

      // Assert
      expect(screen.getByRole('status').textContent).toBe('Opening the customer area…');
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Manage billing' }).disabled).toBe(true);
    });

    it.each([
      ['portal-unavailable', 'The customer area cannot be opened now: payments cannot be reached. Try again later.'],
      ['portal-not-opened', 'The customer area could not be opened on this device.'],
      ['too-many-attempts', 'The customer area was opened too many times. Wait a while and try again.'],
      ['remote-unavailable', 'The server cannot be reached. Try again when it is back.'],
      ['no-paid-subscription', 'This account has no paid subscription to manage.'],
      ['unexpected', 'The customer area could not be opened. Try again later.'],
    ])('given the customer area did not open (%s), when shown, then it says why', (code, text) => {
      // Act
      billingWith(SUBSCRIPTION, { portalError: code });

      // Assert
      expect(screen.getByRole('alert').textContent).toBe(text);
    });
  });

  it('given nothing to show yet, when it says "Loading the plans…", then it is a state line', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Loading the plans…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then its steps have one rhythm', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toContain(
      'screen-steps',
    );
  });
});
