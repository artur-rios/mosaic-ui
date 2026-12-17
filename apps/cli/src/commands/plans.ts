import {
  formatByteSize,
  formatPrice,
  MosaicError,
  PLAN_LABELS,
  planPrice,
  RemoteTimeoutError,
  RemoteUnavailableError,
  type BillingPeriod,
  type PlanOffer,
  type ServerLimits,
} from '@mosaic/core';

import { SERVER_URL_OVERRIDE, type Services } from '../services';
import { requireServerKeeping } from './keeping';

/** A plan as `mosaic plans` reports it: the server's, with its name as people read it. */
export type ReportedPlan = PlanOffer & { name: string };

/**
 * `mosaic plans --json`'s shape: kept within a major version (NFR-24). The server asked; whether it takes payments;
 * with payments, its plans (`plan` the identifier a subscription names, `name` as people read it, sizes in bytes, prices
 * per period in each currency they are sold in, ISO 4217 codes and amounts in minor units, none before the server read
 * them) and `limits` null; without, no plans and its `limits`, each null for no limit (UC-71 AF-01).
 */
export interface PlansReport {
  server: string;
  paymentsEnabled: boolean;
  plans: ReportedPlan[];
  limits: ServerLimits | null;
}

/** The server could not be reached (UC-71 AF-02): the plans cannot be shown now. Exits 6, as `remote-*` does. */
class PlansUnreachableError extends MosaicError {
  constructor(code: string, server: string, cause: unknown) {
    super(code, `The plans cannot be shown now: the server at ${server} cannot be reached.`, { cause });
  }
}

/**
 * `mosaic plans` (UC-71): what the server this CLI keeps its vault through offers, read anonymously; its plans and
 * prices (step 3), or, without payments, its limits (AF-01). A vault kept on this computer, in a folder or in Dropbox has
 * no plans, and no server is asked. Subscribing comes with UC-72.
 */
export async function plans(services: Services): Promise<PlansReport> {
  requireServerKeeping(services, 'there are no plans to show');
  const { serverOffer, serverUrl } = services;
  if (serverOffer === null || serverUrl === null) {
    throw new MosaicError(
      'no-server',
      `This CLI has no server to read the plans from: set ${SERVER_URL_OVERRIDE} to the server's address.`,
    );
  }
  let offer;
  try {
    offer = await serverOffer().read();
  } catch (error) {
    if (error instanceof RemoteUnavailableError || error instanceof RemoteTimeoutError) {
      throw new PlansUnreachableError(error.code, serverUrl, error);
    }
    throw error;
  }
  return {
    server: serverUrl,
    paymentsEnabled: offer.paymentsEnabled,
    plans: offer.plans.map((plan) => ({ ...plan, name: PLAN_LABELS[plan.plan] })),
    limits: offer.limits,
  };
}

/** A plan's price for `period` in each currency, or that the checkout says it while the server has none. */
function priceText(plan: PlanOffer, period: BillingPeriod): string {
  const price = planPrice(plan, period);
  return price === null || price.amounts.length === 0 ? 'price at checkout' : formatPrice(price);
}

function limitText(bytes: number | null): string {
  return bytes === null ? 'no limit' : formatByteSize(bytes);
}

export function formatPlans(report: PlansReport): string {
  if (!report.paymentsEnabled) {
    return [
      `The server at ${report.server} takes no payments, so it has no plans.`,
      `Storage per account: ${limitText(report.limits?.quotaBytes ?? null)}`,
      `Largest item:        ${limitText(report.limits?.itemBytes ?? null)}`,
    ].join('\n');
  }
  const names = report.plans.map((plan) => plan.name);
  const sizes = report.plans.map(
    (plan) => `${formatByteSize(plan.storageBytes)}, items up to ${formatByteSize(plan.itemBytes)}`,
  );
  const nameWidth = Math.max(0, ...names.map((name) => name.length));
  const sizeWidth = Math.max(0, ...sizes.map((size) => size.length));
  const lines = report.plans.map((plan, index) => {
    const prices = `${priceText(plan, 'Monthly')} a month, ${priceText(plan, 'Yearly')} a year`;
    return `${(names[index] ?? '').padEnd(nameWidth)}  ${(sizes[index] ?? '').padEnd(sizeWidth)}  ${prices}`;
  });
  return [
    `Plans of ${report.server}:`,
    ...lines,
    'You pay in Brazilian reais or US dollars, as your billing country decides, by card.',
  ].join('\n');
}
