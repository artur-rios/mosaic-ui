import type { SyncFailure, SyncState } from '@mosaic/core';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { SyncStoreState } from '../stores/sync-store';

const UNITS = ['bytes', 'KB', 'MB', 'GB', 'TB'] as const;

/** A size as people read it: 1024-based, one decimal below ten. */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = unit === 0 || value >= 10 ? String(Math.round(value)) : value.toFixed(1);
  return `${shown} ${UNITS[unit] ?? 'bytes'}`;
}

function changes(count: number): string {
  return count === 1 ? '1 change' : `${String(count)} changes`;
}

function sizeOf(bytes: number | null | undefined): string {
  return bytes === null || bytes === undefined ? 'unknown' : formatBytes(bytes);
}

function headline({ status, pending }: SyncState): string {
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
    case 'failing':
      return pending === 0 ? 'Sync failed.' : `Sync failed: ${changes(pending)} waiting.`;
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
  }
}

/** The plans a failure offers on a server that takes payments: none are offered in the app before UC-72 and UC-73. */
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

/**
 * The vault's sync state in the header (UC-15 step 5): synced, offline with changes waiting (AF-02), failing and why
 * (AF-04, AF-05, AF-09, AF-10), and revisions rejected (AF-08); and syncing now on demand.
 */
export function SyncStatus({ store }: { store: StoreApi<SyncStoreState> }) {
  const available = useStore(store, (state) => state.available);
  const state = useStore(store, (current) => current.state);
  const syncNow = useStore(store, (current) => current.syncNow);

  if (!available) {
    return null;
  }
  const plans = plansOf(state.failure);
  return (
    <section role="status" aria-label="Sync" aria-live="polite" className="sync-status" data-status={state.status}>
      <span className="sync-status-headline">{headline(state)}</span>
      {state.failure === null ? null : <span className="sync-status-failure"> {explain(state.failure)}</span>}
      {state.rejected === 0 ? null : (
        <span className="sync-status-rejected">
          {' '}
          {changes(state.rejected)} from other devices {state.rejected === 1 ? 'was' : 'were'} set aside: their
          signature does not hold for a device allowed to make them, or this device cannot open them.
        </span>
      )}
      {plans === null ? null : (
        // The plans come with UC-72 and UC-73: offered, not yet available.
        <button type="button" disabled title="Not available yet">
          {plans}
        </button>
      )}
      {state.status === 'syncing' || state.status === 'locked' ? null : (
        <button type="button" onClick={() => void syncNow()}>
          Sync now
        </button>
      )}
    </section>
  );
}
