import {
  folderUnreachableText,
  formatBytes,
  PLAN_LABELS,
  type SubscriptionView,
  type SyncFailure,
  type SyncState,
} from '@mosaic/core';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { PLANS_PATH } from '../screens/paths';
import type { BillingState } from '../stores/billing-store';
import { endedStateOf, SubscriptionEnded } from './SubscriptionEnded';
import type { SyncStoreState } from '../stores/sync-store';

function changes(count: number): string {
  return count === 1 ? '1 change' : `${String(count)} changes`;
}

function sizeOf(bytes: number | null | undefined): string {
  return bytes === null || bytes === undefined ? 'unknown' : formatBytes(bytes);
}

/** When a delayed sync goes on, as the User reads it: the hour and minute on this device's clock. */
function timeOf(at: Date | undefined): string {
  return at === undefined
    ? 'shortly'
    : `at ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}

function headline({ status, pending, retryAt, uploadedAgain }: SyncState): string {
  switch (status) {
    case 'idle':
      return 'Not synced yet.';
    case 'locked':
      return 'Sync waits for the vault to be unlocked.';
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return `Offline: ${changes(pending)} ${pending === 1 ? 'waits' : 'wait'} to upload.`;
    case 'synced':
      return pending === 0 ? 'Synced.' : `Synced, ${changes(pending)} waiting.`;
    case 'delayed':
      // UC-57 AF-02: the drive asked Mosaic to slow down, and sync waits at least as long as it asked.
      return `Sync delayed: Dropbox asked Mosaic to wait. It goes on ${timeOf(retryAt)}${pending === 0 ? '' : `, ${changes(pending)} waiting`}.`;
    case 'failing':
      return pending === 0 ? 'Sync failed.' : `Sync failed: ${changes(pending)} waiting.`;
    case 'paused':
      // FR-BL-15: a payment overdue; nothing is tried again until it is paid, and nothing is deleted.
      return `Sync paused: the payment is overdue${pending === 0 ? '' : `, ${changes(pending)} waiting`}.`;
    case 'moved':
      return 'The vault was moved: this device no longer syncs here.';
    case 'deleted':
      // An agent device after the vault went up again (UC-76): its projects' keys went with the deletion.
      return uploadedAgain === true
        ? 'The vault was deleted from the server and uploaded again. Give this device its projects again from a full device (Account › Devices › Change projects), and it syncs.'
        : 'The server deleted its copy of the vault: this device no longer syncs.';
  }
}

function explain(failure: SyncFailure): string {
  switch (failure.reason) {
    case 'quota-exceeded': {
      const used = `${sizeOf(failure.storedBytes)} of ${sizeOf(failure.quotaBytes)} used`;
      // More stored than the quota: a smaller plan applied at its renewal (UC-73 AF-03).
      const excess =
        failure.storedBytes != null && failure.quotaBytes != null ? failure.storedBytes - failure.quotaBytes : 0;
      return excess > 0
        ? `The storage quota is full (${used}): delete at least ${formatBytes(excess)} to sync again. Changes stay on this device.`
        : `The storage quota is full (${used}): changes stay on this device.`;
    }
    case 'item-too-large':
      return `“${failure.itemName ?? 'An item'}” is larger than the item limit (${sizeOf(failure.itemBytes)}): it stays on this device.`;
    case 'subscription-required':
      return 'Syncing through this server needs an active subscription: changes stay on this device.';
    case 'payment-overdue':
      return 'Changes stay on this device and sync once it is paid in the customer area.';
    case 'agent-refused':
      return "The server refused a change outside this device's projects.";
    case 'key-unknown':
      return 'A change uses a content key this device does not hold.';
    case 'signed-out':
      return "This device's session has ended: sign in again to sync.";
    case 'unexpected':
      return 'The server answered in a way this version does not understand: sync will try again.';
    case 'folder-unreachable':
      return `${folderUnreachableText(failure.folder ?? 'missing')} Changes stay on this device until it is back.`;
    case 'drive-signed-out':
      return `The ${failure.drive ?? 'Dropbox'} sign-in expired or was revoked: connect ${failure.drive ?? 'Dropbox'} again in the settings. Changes stay on this device, and nothing is deleted.`;
    case 'drive-not-connected':
      return `${failure.drive ?? 'Dropbox'} is not connected on this device: connect it again in the settings to sync. Changes stay on this device.`;
    case 'drive-full':
      return `Your ${failure.drive ?? 'Dropbox'} is full: free some space there and Mosaic syncs again. Changes stay on this device.`;
    case 'folder-locked':
      return `The remote folder is locked by ${failure.holder ?? 'another program'}: changes stay on this device and go at the next sync.`;
  }
}

/**
 * The plans a failure offers on a server that takes payments, on the plans screen: subscribing (UC-72), or a bigger
 * plan (UC-73).
 */
function plansOf(failure: SyncFailure | null): string | null {
  if (failure?.paymentsEnabled !== true) {
    return null;
  }
  switch (failure.reason) {
    case 'subscription-required':
      return 'See plans';
    case 'quota-exceeded':
    case 'item-too-large':
      return 'See bigger plans';
    default:
      return null;
  }
}

/** The warning of a scheduled downgrade the data outgrew (UC-73 AF-03); null without one. */
function downgradeWarning(subscription: SubscriptionView | null): string | null {
  const change = subscription?.scheduledChange;
  if (change?.excessBytes == null) {
    return null;
  }
  const at = change.effectiveAt === null ? null : new Date(change.effectiveAt);
  const before = at === null || Number.isNaN(at.getTime()) ? 'before the renewal' : `before ${at.toLocaleDateString()}`;
  const size = formatBytes(change.excessBytes);
  return `Your data is ${size} more than ${PLAN_LABELS[change.plan]} holds: delete at least ${size} ${before}, or keep your plan.`;
}

/** What the subscription's payment says, beside the sync state (FR-BL-15): overdue, late, or nothing to say. */
function paymentNotice(subscription: SubscriptionView | null, failure: SyncFailure | null): string | null {
  if (subscription?.source !== 'Paid') {
    return null;
  }
  switch (subscription.status) {
    case 'Unpaid':
      // A refusal already said it.
      return failure?.reason === 'payment-overdue'
        ? null
        : 'A payment of the subscription is overdue: syncing pauses until it is paid in the customer area. Changes stay on this device.';
    case 'PastDue':
      return 'The latest payment is late and being retried: syncing goes on. Check your card in the customer area.';
    default:
      return null;
  }
}

/** A billing store with nothing read, for a sync status shown without one. */
const NO_BILLING = createStore<Pick<BillingState, 'status' | 'live' | 'vaultDeletesAt' | 'vaultDeletedAt'>>()(() => ({
  status: { state: 'idle' },
  live: false,
  vaultDeletesAt: null,
  vaultDeletedAt: null,
}));

/**
 * The vault's sync state in the header (UC-15 step 5): synced, offline with changes waiting (AF-02), failing and why
 * (AF-04, AF-05, AF-09, AF-10), and revisions rejected (AF-08); and syncing now on demand. On a server that takes
 * payments, an account without a plan reads that syncing needs one, with a link to the plans (UC-72), and a full quota
 * or a scheduled downgrade the data outgrew says how much to delete, with a link to bigger plans (UC-73). A payment
 * overdue pauses sync, and a late one is retried while it goes on (FR-BL-15): each links to paying in the customer area
 * on the plans screen. What it holds besides, the vault folder's state (UC-17), follows.
 */
export function SyncStatus({
  store,
  billing,
  children,
}: {
  store: StoreApi<SyncStoreState>;
  billing?: StoreApi<Pick<BillingState, 'status' | 'live' | 'vaultDeletesAt' | 'vaultDeletedAt'>>;
  children?: ReactNode;
}) {
  const available = useStore(store, (state) => state.available);
  const state = useStore(store, (current) => current.state);
  const syncNow = useStore(store, (current) => current.syncNow);
  const billingStatus = useStore(billing ?? NO_BILLING, (current) => current.status);
  const live = useStore(billing ?? NO_BILLING, (current) => current.live);
  const vaultDeletesAt = useStore(billing ?? NO_BILLING, (current) => current.vaultDeletesAt);
  const vaultDeletedAt = useStore(billing ?? NO_BILLING, (current) => current.vaultDeletedAt);

  if (!available) {
    return null;
  }
  // The subscription ended (UC-76): its notice says what stopped and what to do, in place of the plans' link.
  const ended =
    state.uploadedAgain === true
      ? ({ kind: 'none' } as const)
      : endedStateOf({ status: billingStatus, live, vaultDeletesAt, vaultDeletedAt }, state.status === 'deleted');
  const endedShown = ended.kind !== 'none';
  const failure = endedShown && state.failure?.reason === 'subscription-required' ? null : state.failure;
  const subscription = billingStatus.state === 'loaded' ? billingStatus.subscription : null;
  const overdue = subscription?.status === 'Unpaid' || state.failure?.reason === 'payment-overdue';
  const needsPlan =
    !endedShown &&
    !overdue &&
    state.failure?.reason !== 'subscription-required' &&
    billingStatus.state === 'loaded' &&
    billingStatus.paymentsEnabled &&
    !live;
  const warning = downgradeWarning(subscription);
  const payment = paymentNotice(subscription, state.failure);
  const plans = overdue
    ? 'Pay in the customer area'
    : needsPlan || warning !== null
      ? (plansOf(failure) ?? 'See plans')
      : (plansOf(failure) ?? (payment === null ? null : 'Manage billing'));
  return (
    <section aria-label="Sync" aria-live="polite" className="sync-status" data-status={state.status}>
      <span className="sync-status-headline">{headline(state)}</span>
      {failure === null ? null : <span className="sync-status-failure"> {explain(failure)}</span>}
      <SubscriptionEnded ended={ended} />
      {needsPlan ? (
        <span className="sync-status-failure">
          {' '}
          Syncing through this server needs a plan: your changes stay on this device until you subscribe.
        </span>
      ) : null}
      {warning === null ? null : <span className="sync-status-failure"> {warning}</span>}
      {payment === null ? null : <span className="sync-status-failure"> {payment}</span>}
      {state.rejected === 0 ? null : (
        <span className="sync-status-rejected">
          {' '}
          {changes(state.rejected)} from other devices {state.rejected === 1 ? 'was' : 'were'} set aside: their
          signature does not hold for a device allowed to make them, or this device cannot open them.
        </span>
      )}
      {plans === null ? null : <Link to={PLANS_PATH}>{plans}</Link>}
      {state.status === 'syncing' || state.status === 'locked' ? null : (
        <button type="button" onClick={() => void syncNow()}>
          Sync now
        </button>
      )}
      {children}
    </section>
  );
}
