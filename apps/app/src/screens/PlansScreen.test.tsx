import type { PlanChangePreview, ServerOffer, SubscriptionView } from '@mosaic/core';
import { formatCharge, PLAN_CATALOG } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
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

/** A billing store's portal and refund state, none of it in use. */
const NO_PORTAL = {
  firstPaidAt: null,
  vaultDeletesAt: null,
  vaultDeletedAt: null,
  portalOpening: null,
  portalError: null,
  portalFellBack: false,
  portalMissing: [],
  portalOpened: false,
  opensBuyerSupport: false,
  openPortal: () => Promise.resolve(),
  returned: () => undefined,
  openBuyerSupport: () => Promise.resolve(),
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

  describe('managing billing (UC-74)', () => {
    const NOW = Date.parse('2026-12-15T12:00:00Z');
    const PAID_AT = '2026-12-10T09:00:00Z';
    const SUBSCRIPTION: SubscriptionView = {
      source: 'Paddle',
      plan: 'SyncPlus',
      period: 'Monthly',
      status: 'Active',
      active: true,
      currentPeriodEndsAt: '2027-01-10T09:00:00+00:00',
      scheduledChange: null,
      paysWithPix: false,
    };

    function billingWith(subscription: SubscriptionView, state: Partial<BillingState> = {}, now = NOW) {
      const openPortal = vi.fn(() => Promise.resolve());
      const openBuyerSupport = vi.fn(() => Promise.resolve());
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
        openBuyerSupport,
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
      return { openPortal, openBuyerSupport };
    }

    function billing() {
      return screen.getByRole('region', { name: 'Billing' });
    }

    it.each([
      ['Manage billing', 'overview'],
      ['Update the payment method', 'updatePaymentMethod'],
      ['Cancel the subscription', 'cancel'],
    ])(
      'given a paid subscription, when %s is chosen, then that page of the portal is opened (step 1)',
      async (name, link) => {
        // Arrange
        const user = userEvent.setup();
        const { openPortal } = billingWith(SUBSCRIPTION);

        // Act
        await user.click(screen.getByRole('button', { name }));

        // Assert
        expect(billing().textContent).toContain("Paddle's customer portal");
        expect(openPortal).toHaveBeenCalledWith(link);
      },
    );

    it('given a grant, when shown, then there is no billing to manage', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, source: 'Grant', period: null }, { firstPaidAt: PAID_AT });

      // Assert
      expect(screen.queryByRole('region', { name: 'Billing' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Manage billing' })).toBeNull();
      expect(screen.queryByText(/ask for a refund/u)).toBeNull();
    });

    it('given a cancelled subscription, when shown, then it ends with the period paid and cancelling is no longer offered (AF-01)', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, status: 'Cancelled' });

      // Assert
      expect(
        screen.getByText(
          /^Your plan: Sync Plus, monthly \(cancelled: it ends at the end of the period paid\)\. Ends on /u,
        ),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Manage billing' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel the subscription' })).toBeNull();
    });

    it('given links Paddle did not give, when shown, then those pages are no longer offered', () => {
      // Act
      billingWith(SUBSCRIPTION, { portalMissing: ['cancel', 'updatePaymentMethod'] });

      // Assert
      expect(screen.getByRole('button', { name: 'Manage billing' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Cancel the subscription' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Update the payment method' })).toBeNull();
    });

    it('given a past-due subscription, when shown, then it points to updating the payment method', () => {
      // Act
      billingWith({ ...SUBSCRIPTION, status: 'PastDue' });

      // Assert
      expect(billing().textContent).toContain(
        'Paddle is retrying a payment. Update the payment method so it goes through.',
      );
      expect(screen.getByRole('button', { name: 'Update the payment method' })).toBeTruthy();
    });

    it('given a Pix subscription with a change scheduled, when shown, then it says to authorize the new amount through the payment method', () => {
      // Act
      billingWith({
        ...SUBSCRIPTION,
        paysWithPix: true,
        scheduledChange: {
          plan: 'SyncPro',
          period: 'Monthly',
          effectiveAt: SUBSCRIPTION.currentPeriodEndsAt,
          excessBytes: null,
        },
      });

      // Assert
      expect(billing().textContent).toContain(
        'At the renewal, Paddle asks you to authorize the new amount with Pix: update the payment method then, or the subscription shows as past due.',
      );
    });

    it.each<[string, Partial<BillingState>, string]>([
      ['opening', { portalOpening: 'overview' }, "Opening Paddle's customer portal…"],
      [
        'opened on its overview instead',
        { portalFellBack: true },
        'Paddle offered no direct link: choose it in the portal.',
      ],
    ])('given the portal %s, when shown, then it says so', (_, state, text) => {
      // Act
      billingWith(SUBSCRIPTION, state);

      // Assert
      expect(screen.getByRole('status').textContent).toBe(text);
    });

    it('given the portal opening, when shown, then its buttons wait', () => {
      // Act
      billingWith(SUBSCRIPTION, { portalOpening: 'cancel' });

      // Assert
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Manage billing' }).disabled).toBe(true);
    });

    it.each([
      [
        'portal-unavailable',
        "Paddle's customer portal cannot be opened now: Paddle cannot be reached. Try again later.",
      ],
      ['portal-not-opened', "Paddle's customer portal could not be opened on this device."],
      ['too-many-attempts', 'The portal was opened too many times. Wait a while and try again.'],
      ['remote-unavailable', 'The server cannot be reached. Try again when it is back.'],
      ['no-paid-subscription', 'This account has no paid subscription to manage.'],
      ['unexpected', "Paddle's customer portal could not be opened. Try again later."],
    ])('given the portal did not open (%s), when shown, then it says why', (code, text) => {
      // Act
      billingWith(SUBSCRIPTION, { portalError: code });

      // Assert
      expect(screen.getByRole('alert').textContent).toBe(text);
    });

    it('given the first payment within 14 days, when shown, then it says a refund can be asked of Paddle until when, linking to Paddle and the policy (AF-02)', () => {
      // Act
      billingWith(SUBSCRIPTION, { firstPaidAt: PAID_AT });

      // Assert
      const refund = screen.getByRole('region', { name: 'Ask for a refund' });
      const until = new Date('2026-12-24T09:00:00Z').toLocaleDateString();
      expect(refund.textContent).toContain(
        `Within 14 days of the first payment, until ${until}, you can ask for a refund. Paddle sells the plans as the merchant of record, so you ask Paddle: through the link in the receipt Paddle emailed you, or at paddle.net. Once the first payment is refunded, the subscription ends. See the refund policy.`,
      );
      const paddle = screen.getByRole('link', { name: 'paddle.net' });
      expect(paddle.getAttribute('href')).toBe('https://paddle.net');
      expect(paddle.getAttribute('target')).toBe('_blank');
      expect(paddle.getAttribute('rel')).toBe('noopener noreferrer');
      expect(screen.getAllByRole('link', { name: 'refund policy' }).at(-1)?.getAttribute('href')).toBe(
        '/refund-policy',
      );
    });

    it('given the installed apps, when paddle.net is chosen, then the platform opens it', async () => {
      // Arrange
      const user = userEvent.setup();
      const { openBuyerSupport } = billingWith(SUBSCRIPTION, { firstPaidAt: PAID_AT, opensBuyerSupport: true });

      // Act
      await user.click(screen.getByRole('link', { name: 'paddle.net' }));

      // Assert
      expect(openBuyerSupport).toHaveBeenCalledOnce();
    });

    it.each<[string, string | null, number]>([
      ['14 days after the first payment', PAID_AT, Date.parse('2026-12-24T09:00:00Z')],
      ['past 14 days', PAID_AT, Date.parse('2026-12-30T00:00:00Z')],
      ['no first payment', null, NOW],
    ])('given %s, when shown, then no refund is offered', (_, firstPaidAt, now) => {
      // Act
      billingWith(SUBSCRIPTION, { firstPaidAt }, now);

      // Assert
      expect(screen.queryByRole('region', { name: 'Ask for a refund' })).toBeNull();
    });
  });
});
