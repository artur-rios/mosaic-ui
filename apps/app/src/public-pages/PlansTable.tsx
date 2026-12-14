import { formatBrl, formatByteSize, formatUsd, PLAN_LABELS, planPrice, type PlanOffer } from '@mosaic/core';

/**
 * The plans with their storage, largest item and prices, monthly and yearly, in US dollars and Brazilian reais (§4.9.1):
 * a server's (UC-71 step 3) or the catalog's, on the public prices page (FR-BL-13). Sizes in powers of 1024, as the app
 * shows every size.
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
          const monthly = planPrice(offer, 'Monthly');
          const yearly = planPrice(offer, 'Yearly');
          return (
            <tr key={offer.plan}>
              <th scope="row">{PLAN_LABELS[offer.plan]}</th>
              <td>{formatByteSize(offer.storageBytes)}</td>
              <td>{formatByteSize(offer.itemBytes)}</td>
              <td>
                {formatUsd(monthly.usdCents)} / {formatBrl(monthly.brlCents)}
              </td>
              <td>
                {formatUsd(yearly.usdCents)} / {formatBrl(yearly.brlCents)}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
