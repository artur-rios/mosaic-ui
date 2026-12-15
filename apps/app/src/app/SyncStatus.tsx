import { folderUnreachableText, formatBytes, type SyncFailure, type SyncState } from '@mosaic/core';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useStore } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';

import { PLANS_PATH } from '../screens/paths';
import type { BillingState } from '../stores/billing-store';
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

function headline({ status, pending, retryAt }: SyncState): string {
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
    case 'moved':
      return 'The vault was moved: this device no longer syncs here.';
  }
}

function explain(failure: SyncFailure): string {
  switch (failure.reason) {
    case 'quota-exceeded':
      return `The storage quota is full (${sizeOf(failure.storedBytes)} of ${sizeOf(failure.quotaBytes)} used): changes stay on this device.`;
    case 'item-too-large':
      return `“${failure.itemName ?? 'An item'}” is larger than the item limit (${sizeOf(failure.itemBytes)}): it stays on this device.`;
    case 'subscription-required':
      return 'Syncing through this server needs an active subscription: changes stay on this device.';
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
 * The plans a failure offers on a server that takes payments: subscribing (UC-72) on the plans screen; bigger plans come
 * with UC-73, offered and not yet available.
 */
function plansOf(failure: SyncFailure | null): { label: string; available: boolean } | null {
  if (failure?.paymentsEnabled !== true) {
    return null;
  }
  switch (failure.reason) {
    case 'subscription-required':
      return { label: 'See plans', available: true };
    case 'quota-exceeded':
    case 'item-too-large':
      return { label: 'See bigger plans', available: false };
    default:
      return null;
  }
}

/** A billing store with nothing read, for a sync status shown without one. */
const NO_BILLING = createStore<Pick<BillingState, 'status' | 'live'>>()(() => ({
  status: { state: 'idle' },
  live: false,
}));

/**
 * The vault's sync state in the header (UC-15 step 5): synced, offline with changes waiting (AF-02), failing and why
 * (AF-04, AF-05, AF-09, AF-10), and revisions rejected (AF-08); and syncing now on demand. On a server that takes
 * payments, an account without a plan reads that syncing needs one, with a link to the plans (UC-72). What it holds
 * besides, the vault folder's state (UC-17), follows.
 */
export function SyncStatus({
  store,
  billing,
  children,
}: {
  store: StoreApi<SyncStoreState>;
  billing?: StoreApi<Pick<BillingState, 'status' | 'live'>>;
  children?: ReactNode;
}) {
  const available = useStore(store, (state) => state.available);
  const state = useStore(store, (current) => current.state);
  const syncNow = useStore(store, (current) => current.syncNow);
  const billingStatus = useStore(billing ?? NO_BILLING, (current) => current.status);
  const live = useStore(billing ?? NO_BILLING, (current) => current.live);

  if (!available) {
    return null;
  }
  const needsPlan =
    state.failure?.reason !== 'subscription-required' &&
    billingStatus.state === 'loaded' &&
    billingStatus.paymentsEnabled &&
    !live;
  const plans = needsPlan ? { label: 'See plans', available: true } : plansOf(state.failure);
  return (
    <section aria-label="Sync" aria-live="polite" className="sync-status" data-status={state.status}>
      <span className="sync-status-headline">{headline(state)}</span>
      {state.failure === null ? null : <span className="sync-status-failure"> {explain(state.failure)}</span>}
      {needsPlan ? (
        <span className="sync-status-failure">
          {' '}
          Syncing through this server needs a plan: your changes stay on this device until you subscribe.
        </span>
      ) : null}
      {state.rejected === 0 ? null : (
        <span className="sync-status-rejected">
          {' '}
          {changes(state.rejected)} from other devices {state.rejected === 1 ? 'was' : 'were'} set aside: their
          signature does not hold for a device allowed to make them, or this device cannot open them.
        </span>
      )}
      {plans === null ? null : plans.available ? (
        <Link to={PLANS_PATH}>{plans.label}</Link>
      ) : (
        // Bigger plans come with UC-73: offered, not yet available.
        <button type="button" disabled title="Not available yet">
          {plans.label}
        </button>
      )}
      {state.status === 'syncing' || state.status === 'locked' ? null : (
        <button type="button" onClick={() => void syncNow()}>
          Sync now
        </button>
      )}
      {children}
    </section>
  );
}
