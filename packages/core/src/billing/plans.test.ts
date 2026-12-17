import { describe, expect, it } from 'vitest';

import { formatByteSize } from '../accounts/account';
import { formatAmount, formatBrl, formatPrice, formatUsd, PLAN_CATALOG, PLAN_LABELS, planPrice } from './plans';

// System Requirements Document §4.9.1, as written there.
const REQUIREMENTS_TABLE = [
  ['Sync', '1 GB', '50 MB', '$4 / R$19,90', '$40 / R$199,00'],
  ['Sync Plus', '10 GB', '200 MB', '$8 / R$39,90', '$80 / R$399,00'],
  ['Sync Pro', '100 GB', '200 MB', '$15 / R$74,90', '$150 / R$749,00'],
];

describe('PLAN_CATALOG', () => {
  it('given the catalog, when shown as the requirements show it, then every figure is §4.9.1', () => {
    // Act
    const table = PLAN_CATALOG.map((offer) => {
      const monthly = planPrice(offer, 'Monthly');
      const yearly = planPrice(offer, 'Yearly');
      return [
        PLAN_LABELS[offer.plan],
        formatByteSize(offer.storageBytes),
        formatByteSize(offer.itemBytes),
        monthly === null ? '' : formatPrice(monthly),
        yearly === null ? '' : formatPrice(yearly),
      ];
    });

    // Assert
    expect(table).toEqual(REQUIREMENTS_TABLE);
  });

  it('given the catalog, when its sizes are read, then they count in powers of 1024 as the apps show sizes', () => {
    // Act
    const sizes = PLAN_CATALOG.map((offer) => [offer.storageBytes, offer.itemBytes]);

    // Assert
    expect(sizes).toEqual([
      [1024 ** 3, 50 * 1024 ** 2],
      [10 * 1024 ** 3, 200 * 1024 ** 2],
      [100 * 1024 ** 3, 200 * 1024 ** 2],
    ]);
  });

  it('given every plan, when its prices are read, then a year costs ten months (BR-62)', () => {
    // Act
    const ratios = PLAN_CATALOG.map((offer) =>
      (planPrice(offer, 'Yearly')?.amounts ?? []).map(
        (yearly, index) => yearly.amount / (planPrice(offer, 'Monthly')?.amounts[index]?.amount ?? 0),
      ),
    );

    // Assert
    expect(ratios).toEqual([
      [10, 10],
      [10, 10],
      [10, 10],
    ]);
  });

  it('given the catalog, when its amounts are read, then each price is in BRL and USD, in that order, as servers answer', () => {
    // Act
    const currencies = PLAN_CATALOG.flatMap((offer) =>
      offer.prices.map((price) => price.amounts.map((amount) => amount.currency)),
    );

    // Assert
    expect(new Set(currencies.map((list) => list.join(',')))).toEqual(new Set(['BRL,USD']));
  });
});

describe('planPrice', () => {
  it('given a plan without prices, as before a server read its catalogue, when a period is asked, then there is none', () => {
    // Act
    const price = planPrice({ plan: 'Sync', storageBytes: 1, itemBytes: 1, prices: [] }, 'Monthly');

    // Assert
    expect(price).toBeNull();
  });
});

describe('formatAmount', () => {
  it.each([
    [{ currency: 'USD', amount: 400 }, '$4'],
    [{ currency: 'BRL', amount: 1990 }, 'R$19,90'],
    [{ currency: 'EUR', amount: 1250 }, '€12.50'],
    [{ currency: 'JPY', amount: 500 }, '¥500'],
  ])('given %o, when formatted, then it reads %s', (amount, text) => {
    // Act
    const formatted = formatAmount(amount, 'en-US');

    // Assert
    expect(formatted).toBe(text);
  });
});

describe('formatPrice', () => {
  it("given amounts in the server's order, when formatted, then US dollars come first, then reais, then the others", () => {
    // Act
    const formatted = formatPrice(
      {
        period: 'Monthly',
        amounts: [
          { currency: 'BRL', amount: 1990 },
          { currency: 'EUR', amount: 350 },
          { currency: 'USD', amount: 400 },
        ],
      },
      'en-US',
    );

    // Assert
    expect(formatted).toBe('$4 / R$19,90 / €3.50');
  });
});

describe('formatUsd', () => {
  it.each([
    [400, '$4'],
    [15000, '$150'],
    [450, '$4.50'],
    [5, '$0.05'],
    [123456789, '$1,234,567.89'],
  ])('given %i cents, when formatted, then it reads %s', (cents, text) => {
    // Act
    const formatted = formatUsd(cents);

    // Assert
    expect(formatted).toBe(text);
  });
});

describe('formatBrl', () => {
  it.each([
    [1990, 'R$19,90'],
    [74900, 'R$749,00'],
    [5, 'R$0,05'],
    [123456789, 'R$1.234.567,89'],
  ])('given %i centavos, when formatted, then it reads %s', (centavos, text) => {
    // Act
    const formatted = formatBrl(centavos);

    // Assert
    expect(formatted).toBe(text);
  });
});
