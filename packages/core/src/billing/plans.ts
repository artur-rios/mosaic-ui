// The hosted server's plans (System Requirements Document §4.9.1, BR-62), as the app, the CLI and the public pages
// show them. A server says what it offers (`GET /api/server`, UC-71); this catalog is mosaic-ui's one copy of the
// figures, for the public pages (FR-BL-13), which ask no server.

/** The hosted server's plans. */
export type PlanName = 'Sync' | 'SyncPlus' | 'SyncPro';

export const PLAN_NAMES: readonly PlanName[] = ['Sync', 'SyncPlus', 'SyncPro'];

/** The plans' names as people read them. */
export const PLAN_LABELS: Readonly<Record<PlanName, string>> = {
  Sync: 'Sync',
  SyncPlus: 'Sync Plus',
  SyncPro: 'Sync Pro',
};

/** How often a plan is paid for. */
export type BillingPeriod = 'Monthly' | 'Yearly';

export const BILLING_PERIODS: readonly BillingPeriod[] = ['Monthly', 'Yearly'];

/** An amount of money in one currency: ISO 4217's code, and the amount in its minor unit (cents, centavos). */
export interface PriceAmount {
  currency: string;
  amount: number;
}

/** A plan's price for one period, in every currency it is sold in (the server lists them alphabetically). */
export interface PlanPrice {
  period: BillingPeriod;
  amounts: PriceAmount[];
}

/** A plan with its limits and prices: what a server answers for each plan, and what the catalog holds. */
export interface PlanOffer {
  plan: PlanName;
  /** The most an account on the plan may store, in bytes (powers of 1024, as `formatByteSize` shows them). */
  storageBytes: number;
  /** The largest item an account on the plan may upload, in bytes. */
  itemBytes: number;
  /** Monthly, then yearly; none while the server has not yet read its payment provider's catalogue. */
  prices: PlanPrice[];
}

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** Centavos and cents as a server answers them: BRL, then USD. */
function amounts(brlCents: number, usdCents: number): PriceAmount[] {
  return [
    { currency: 'BRL', amount: brlCents },
    { currency: 'USD', amount: usdCents },
  ];
}

/** A plan whose year costs ten months (BR-62). */
function offer(plan: PlanName, storageBytes: number, itemBytes: number, usdCents: number, brlCents: number): PlanOffer {
  return {
    plan,
    storageBytes,
    itemBytes,
    prices: [
      { period: 'Monthly', amounts: amounts(brlCents, usdCents) },
      { period: 'Yearly', amounts: amounts(brlCents * 10, usdCents * 10) },
    ],
  };
}

/** The plans of §4.9.1, smallest first. There is no free trial (BR-62). */
export const PLAN_CATALOG: readonly PlanOffer[] = [
  offer('Sync', 1 * GB, 50 * MB, 400, 1990),
  offer('SyncPlus', 10 * GB, 200 * MB, 800, 3990),
  offer('SyncPro', 100 * GB, 200 * MB, 1500, 7490),
];

/** The plan's price for `period`; null when the server listed none (before it read its catalogue). */
export function planPrice(plan: PlanOffer, period: BillingPeriod): PlanPrice | null {
  return plan.prices.find((candidate) => candidate.period === period) ?? null;
}

/** Whole units grouped by threes with `separator`, then the cents after `decimal`, left out when none and `trim`. */
function money(cents: number, separator: string, decimal: string, trim: boolean): string {
  const units = Math.floor(cents / 100);
  const rest = cents % 100;
  const grouped = String(units).replace(/\B(?=(\d{3})+(?!\d))/gu, separator);
  return trim && rest === 0 ? grouped : `${grouped}${decimal}${String(rest).padStart(2, '0')}`;
}

/** US cents as §4.9.1 writes them: `$4`, `$4.50`. */
export function formatUsd(cents: number): string {
  return `$${money(cents, ',', '.', true)}`;
}

/** Brazilian centavos as §4.9.1 writes them: `R$19,90`, `R$199,00`. */
export function formatBrl(centavos: number): string {
  return `R$${money(centavos, '.', ',', false)}`;
}

/**
 * An amount as people read it: US dollars and reais as §4.9.1 writes them (`$4`, `R$19,90`), any other currency as
 * `locale` (this device's by default) writes it.
 */
export function formatAmount({ currency, amount }: PriceAmount, locale?: string): string {
  if (currency === 'USD') {
    return formatUsd(amount);
  }
  if (currency === 'BRL') {
    return formatBrl(amount);
  }
  const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(amount / 10 ** digits);
}

/** The order a price's currencies show in: US dollars, reais, then the others alphabetically. */
function currencyRank(currency: string): string {
  return currency === 'USD' ? '0' : currency === 'BRL' ? '1' : `2${currency}`;
}

/** A price in every currency it is sold in, as `$4 / R$19,90`: US dollars first, then reais, then any other. */
export function formatPrice(price: PlanPrice, locale?: string): string {
  return [...price.amounts]
    .sort((a, b) => currencyRank(a.currency).localeCompare(currencyRank(b.currency)))
    .map((amount) => formatAmount(amount, locale))
    .join(' / ');
}
