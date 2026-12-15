import { formatByteSize, type ServerOffer } from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { PlansTable } from '../public-pages/PlansTable';
import type { PlansState, PlansStatus } from '../stores/plans-store';
import { PRICES_PATH, REFUND_POLICY_PATH, TERMS_PATH } from './paths';

const UNREACHABLE = 'The plans cannot be shown now: the server cannot be reached.';

const FAILURES: Readonly<Record<string, string>> = {
  'remote-unavailable': UNREACHABLE,
  'remote-timeout': UNREACHABLE,
};

function limitText(bytes: number | null): string {
  return bytes === null ? 'No limit' : formatByteSize(bytes);
}

function Offer({ offer }: { offer: ServerOffer }) {
  if (!offer.paymentsEnabled) {
    // A self-hosted server (AF-01, FR-BL-14): no plans, only what it holds every account to.
    return (
      <>
        <p>This server takes no payments, so it has no plans.</p>
        <dl className="account-details">
          <dt>Storage per account</dt>
          <dd>{limitText(offer.limits?.quotaBytes ?? null)}</dd>
          <dt>Largest item</dt>
          <dd>{limitText(offer.limits?.itemBytes ?? null)}</dd>
        </dl>
      </>
    );
  }
  return (
    <>
      <PlansTable plans={offer.plans} caption="This server's plans, in US dollars and Brazilian reais" />
      {offer.usdBeforeTax ? <p>Prices in US dollars are before tax, which Paddle adds where it is due.</p> : null}
      <p>
        See the <Link to={PRICES_PATH}>prices</Link>, the <Link to={TERMS_PATH}>terms</Link> and the{' '}
        <Link to={REFUND_POLICY_PATH}>refund policy</Link>.
      </p>
    </>
  );
}

function PlansBody({ status, retry }: { status: PlansStatus; retry: () => void }) {
  switch (status.state) {
    case 'idle':
    case 'loading':
      return <p role="status">Loading the plans…</p>;
    case 'loaded':
      return <Offer offer={status.offer} />;
    case 'failed':
      if (status.code === 'no-server') {
        return <p role="alert">This vault is not kept on a Mosaic server, so there are no plans to show.</p>;
      }
      return (
        <>
          <p role="alert">{FAILURES[status.code] ?? 'The plans cannot be shown now. Try again later.'}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </>
      );
  }
}

/**
 * The plans of the server the vault is kept through (UC-71), from the account screen: with payments, the plans with
 * their storage, largest item and prices (step 3); without, no plans and the server's limits (AF-01); unreachable, that
 * they cannot be shown now (AF-02). Subscribing comes with UC-72.
 */
export function PlansScreen({ store }: { store: StoreApi<PlansState> }) {
  const status = useStore(store, (state) => state.status);
  const load = useStore(store, (state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section aria-labelledby="plans-heading">
      <h1 id="plans-heading">Plans</h1>
      <PlansBody
        status={status}
        retry={() => {
          void load();
        }}
      />
    </section>
  );
}
