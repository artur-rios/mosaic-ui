import { formatByteSize, formatPrice, PLAN_LABELS, planPrice, type BillingPeriod, type PlanOffer } from '@mosaic/core';

/** A plan's price for `period` in every currency it is sold in; before a server read its prices, the checkout says it. */
function priceText(offer: PlanOffer, period: BillingPeriod): string {
  const price = planPrice(offer, period);
  return price === null || price.amounts.length === 0 ? 'Price at checkout' : formatPrice(price);
}

/**
 * The plans with their storage, largest item and prices, monthly and yearly, in each currency they are sold in, US
 * dollars first (§4.9.1): a server's (UC-71 step 3) or the catalog's, on the public prices page (FR-BL-13). Sizes in
 * powers of 1024, as the app shows every size.
 */
export function PlansTable({ plans, caption }: { plans: readonly PlanOffer[]; caption: string }) {
  return (
    <table className="plans-table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Plan</th>
          <th scope="col">Storage</th>
          <th scope="col">Largest item</th>
          <th scope="col">Monthly</th>
          <th scope="col">Yearly</th>
        </tr>
      </thead>
      <tbody>
        {plans.map((offer) => {
          return (
            <tr key={offer.plan}>
              <th scope="row">{PLAN_LABELS[offer.plan]}</th>
              <td>{formatByteSize(offer.storageBytes)}</td>
              <td>{formatByteSize(offer.itemBytes)}</td>
              <td>{priceText(offer, 'Monthly')}</td>
              <td>{priceText(offer, 'Yearly')}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
