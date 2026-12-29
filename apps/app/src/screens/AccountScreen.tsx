import { formatByteSize, PLAN_LABELS, type AccountDetails } from '@mosaic/core';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { AccountState, AccountStatus } from '../stores/account-store';
import { PublicPagesLinks } from './PublicPageScreen';
import {
  ADD_DEVICE_PATH,
  CHANGE_PASSPHRASE_PATH,
  CLOSE_ACCOUNT_PATH,
  DEVICES_PATH,
  PLANS_PATH,
  PRIVACY_PATH,
  SIGN_IN_PATH,
} from './paths';

const NOT_KNOWN_YET = 'Not known yet: it shows after your next sign-in.';

// The app speaks English: its dates read the same on every device.
const DATE = new Intl.DateTimeFormat('en', { dateStyle: 'long' });

function formatDate(iso: string): string {
  return DATE.format(new Date(iso));
}

const OFFLINE = 'The server cannot be reached, and this device has no account details from before.';

const FAILURES: Readonly<Record<string, string>> = {
  'remote-unavailable': OFFLINE,
  'remote-timeout': OFFLINE,
  'agent-device-refused': 'An agent device cannot read the account. Use a full device.',
  'no-server': 'This app has no server to read the account from.',
};

/** The session is gone, or there never was one: signing in shows the account. */
const SIGN_IN_NEEDED = new Set(['not-signed-in', 'remote-unauthorized', 'session-ended']);

function storageText({ storedBytes, quotaBytes }: AccountDetails['storage']): string {
  return quotaBytes === null
    ? `${formatByteSize(storedBytes)} stored, no limit`
    : `${formatByteSize(storedBytes)} of ${formatByteSize(quotaBytes)} stored`;
}

/** The details (UC-07 step 3); a server without payments has no plan to show (FR-BL-14). */
function AccountDetailsList({ details }: { details: AccountDetails }) {
  const { plan } = details;
  return (
    <dl className="account-details">
      <dt>Name</dt>
      <dd>{details.name ?? NOT_KNOWN_YET}</dd>
      <dt>Email</dt>
      <dd>{details.email ?? NOT_KNOWN_YET}</dd>
      <dt>Created</dt>
      <dd>{formatDate(details.createdAt)}</dd>
      {plan === null ? null : (
        <>
          <dt>Plan</dt>
          <dd>{plan.plan === null ? 'No plan yet' : PLAN_LABELS[plan.plan]}</dd>
          {plan.granted === true ? (
            // A grant never renews (UC-77): it ends on its day, or has no end.
            <>
              <dt>Granted by the server&apos;s owner</dt>
              <dd>{plan.renewsAt === null ? 'No end' : `Ends ${formatDate(plan.renewsAt)}`}</dd>
            </>
          ) : plan.renewsAt === null ? null : (
            <>
              <dt>Renews</dt>
              <dd>{formatDate(plan.renewsAt)}</dd>
            </>
          )}
        </>
      )}
      <dt>Storage</dt>
      <dd>{storageText(details.storage)}</dd>
    </dl>
  );
}

function AccountBody({ status, retry }: { status: AccountStatus; retry: () => void }) {
  switch (status.state) {
    case 'idle':
    case 'loading':
      return (
        <p role="status" className="state-note">
          Loading your account…
        </p>
      );
    case 'loaded':
      return (
        <>
          {status.reading.current ? null : (
            <p role="status" className="account-stale">
              You are offline. These details were received on {formatDate(status.reading.fetchedAt)} and may be out of
              date.
            </p>
          )}
          <AccountDetailsList details={status.reading.details} />
        </>
      );
    case 'failed':
      if (SIGN_IN_NEEDED.has(status.code)) {
        return (
          <p role="alert">
            This device is not signed in. <Link to={SIGN_IN_PATH}>Sign in</Link> to see your account.
          </p>
        );
      }
      return (
        <>
          <p role="alert">{FAILURES[status.code] ?? 'Your account cannot be shown right now. Try again later.'}</p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </>
      );
  }
}

/**
 * The account screen (UC-07): the identity's name and email, the creation date, the plan on a server with payments,
 * the storage used, and the links to the server's plans (UC-71), the privacy notice (FR-AC-16), the devices (UC-14), the
 * vault passphrase (UC-12), closing the account (UC-08) and the public pages (FR-BL-13). Only a vault kept on a server
 * has an account, and so plans: the shell offers this screen for no other. Offline, the details kept from before, said
 * to be possibly out of date (AF-01).
 */
export function AccountScreen({ store }: { store: StoreApi<AccountState> }) {
  const status = useStore(store, (state) => state.status);
  const load = useStore(store, (state) => state.load);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="screen-steps" aria-labelledby="account-heading">
      <h1 id="account-heading">Your account</h1>
      <AccountBody
        status={status}
        retry={() => {
          void load();
        }}
      />
      <nav aria-label="Account">
        <ul className="account-links">
          <li>
            <Link to={PLANS_PATH}>Plans</Link>
          </li>
          <li>
            <Link to={PRIVACY_PATH}>Privacy notice</Link>
          </li>
          <li>
            <Link to={ADD_DEVICE_PATH}>Add a device</Link>
          </li>
          <li>
            <Link to={DEVICES_PATH}>Devices</Link>
          </li>
          <li>
            <Link to={CHANGE_PASSPHRASE_PATH}>Change the vault passphrase</Link>
          </li>
          <li>
            <Link to={CLOSE_ACCOUNT_PATH}>Close the account</Link>
          </li>
        </ul>
      </nav>
      <PublicPagesLinks />
    </section>
  );
}
