import { formatByteSize, formatPrice, PLAN_LABELS, planPrice, type BillingPeriod, type PlanOffer } from '@mosaic/core';

/** A plan's price for `period` in every currency it is sold in; before a server read its prices, the checkout says it. */
function priceText(offer: PlanOffer, period: BillingPeriod): string {
  const price = planPrice(offer, period);
  return price === null || price.amounts.length === 0 ? 'Price at checkout' : formatPrice(price);
}

/**
 * The plans with their storage, largest item and prices, monthly and yearly, in each currency they are sold in, US
 * dollars first (§4.9.1): a server's (UC-71 step 3) or the catalog's, on the public prices page (FR-BL-13). Sizes in
 * powers of 1024, as the app shows every size. On a phone each plan is a card (the stylesheets'), its cells named by
 * `data-label`: the roles are written out because elements laid out as something else than a table lose their own.
 */
export function PlansTable({ plans, caption }: { plans: readonly PlanOffer[]; caption: string }) {
  return (
    <table role="table" className="plans-table">
      <caption>{caption}</caption>
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader" scope="col">
            Plan
          </th>
          <th role="columnheader" scope="col">
            Storage
          </th>
          <th role="columnheader" scope="col">
            Largest item
          </th>
          <th role="columnheader" scope="col">
            Monthly
          </th>
          <th role="columnheader" scope="col">
            Yearly
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {plans.map((offer) => {
          return (
            <tr key={offer.plan} role="row">
              <th role="rowheader" scope="row" data-label="Plan">
                {PLAN_LABELS[offer.plan]}
              </th>
              <td role="cell" data-label="Storage">
                {formatByteSize(offer.storageBytes)}
              </td>
              <td role="cell" data-label="Largest item">
                {formatByteSize(offer.itemBytes)}
              </td>
              <td role="cell" data-label="Monthly">
                {priceText(offer, 'Monthly')}
              </td>
              <td role="cell" data-label="Yearly">
                {priceText(offer, 'Yearly')}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
