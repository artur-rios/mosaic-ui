import type { ServerOffer } from '@mosaic/core';
import { PLAN_CATALOG } from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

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
    // Subscribing comes later (UC-72): nothing here offers it yet.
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
});
