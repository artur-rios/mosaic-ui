import type { SyncReport, SyncState } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { MemoryRouter } from 'react-router';
import { createStore } from 'zustand/vanilla';

import { PLANS_PATH, SETTINGS_PATH, UPLOAD_AGAIN_PATH } from '../screens/paths';
import type { BillingState, BillingStatus } from '../stores/billing-store';
import { createSyncStore } from '../stores/sync-store';
import { SyncStatus } from './SyncStatus';

function storeIn(state: Partial<SyncState>, sync = vi.fn(() => Promise.resolve({} as SyncReport))) {
  const full: SyncState = { status: 'synced', pending: 0, rejected: 0, failure: null, lastSyncedAt: null, ...state };
  return { store: createSyncStore({ state: full, subscribe: () => () => undefined, sync }), sync };
}

function billingIn(status: BillingStatus, live = false, deletion: Partial<BillingState> = {}) {
  return createStore<BillingState>()(() => ({
    status,
    live,
    pending: null,
    starting: null,
    error: null,
    load: () => Promise.resolve(),
    subscribe: () => Promise.resolve(),
    changed: () => undefined,
    closedCheckout: () => undefined,
    forget: () => undefined,
    proposal: null,
    changing: false,
    pendingChange: null,
    changeError: null,
    propose: () => Promise.resolve(),
    cancelProposal: () => undefined,
    confirmChange: () => Promise.resolve(),
    keep: () => Promise.resolve(),
    vaultDeletesAt: null,
    vaultDeletedAt: null,
    portalOpening: false,
    portalError: null,
    portalOpened: false,
    openPortal: () => Promise.resolve(),
    returned: () => undefined,
    ...deletion,
  }));
}

function shown(): string {
  return screen.getByRole('region', { name: 'Sync' }).textContent;
}

describe('SyncStatus', () => {
  it.each<[Partial<SyncState>, string]>([
    [{ status: 'synced' }, 'Synced'],
    [{ status: 'syncing' }, 'Syncing…'],
    [{ status: 'idle' }, 'Not synced yet'],
    [{ status: 'locked' }, 'Sync waits for the vault to be unlocked'],
    [{ status: 'offline', pending: 1 }, 'Offline: 1 change waits to upload'],
    [{ status: 'offline', pending: 3 }, 'Offline: 3 changes wait to upload'],
    [{ status: 'synced', pending: 2 }, 'Synced, 2 changes waiting'],
    [{ status: 'delayed', pending: 0 }, 'Sync delayed: Dropbox asked Mosaic to wait. It goes on shortly.'],
    [
      { status: 'failing', pending: 1, failure: { reason: 'drive-signed-out', drive: 'Dropbox' } },
      'The Dropbox sign-in expired or was revoked: connect Dropbox again in the settings.',
    ],
    [
      { status: 'failing', pending: 1, failure: { reason: 'drive-not-connected', drive: 'Dropbox' } },
      'Dropbox is not connected on this device: connect it again in the settings to sync.',
    ],
    [
      { status: 'failing', pending: 1, failure: { reason: 'drive-full', drive: 'Dropbox' } },
      'Your Dropbox is full: free some space there and Mosaic syncs again.',
    ],
  ])('given the state %o, when shown, then says %s', (state, text) => {
    // Act
    render(<SyncStatus store={storeIn(state).store} />);

    // Assert
    expect(shown()).toContain(text);
  });

  it('given a full quota on a server that takes payments, when shown, then names the use and the quota, and links to bigger plans (AF-04, UC-73)', () => {
    // Act
    render(
      <MemoryRouter>
        <SyncStatus
          store={
            storeIn({
              status: 'failing',
              pending: 1,
              failure: {
                reason: 'quota-exceeded',
                storedBytes: 1_500_000,
                quotaBytes: 2_000_000,
                paymentsEnabled: true,
              },
            }).store
          }
        />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain('The storage quota is full (1.4 MB of 1.9 MB used): changes stay on this device.');
    expect(screen.getByRole('link', { name: 'See bigger plans' }).getAttribute('href')).toBe(PLANS_PATH);
  });

  it('given more stored than a smaller plan holds after its renewal, when shown, then it says how much to delete (UC-73 AF-03)', () => {
    // Act
    render(
      <MemoryRouter>
        <SyncStatus
          store={
            storeIn({
              status: 'failing',
              pending: 1,
              failure: {
                reason: 'quota-exceeded',
                storedBytes: 2_500_000,
                quotaBytes: 2_000_000,
                paymentsEnabled: true,
              },
            }).store
          }
        />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain(
      'The storage quota is full (2.4 MB of 1.9 MB used): delete at least 488 KB to sync again. Changes stay on this device.',
    );
  });

  it('given a scheduled downgrade the data outgrew, when shown, then it warns how much to delete before the renewal (UC-73 AF-03)', () => {
    // Arrange
    const renews = '2027-01-15T12:00:00+00:00';
    const billing = billingIn(
      {
        state: 'loaded',
        paymentsEnabled: true,
        subscription: {
          source: 'Paid',
          plan: 'SyncPlus',
          period: 'Monthly',
          status: 'Active',
          active: true,
          currentPeriodEndsAt: renews,
          scheduledChange: { plan: 'Sync', period: 'Monthly', effectiveAt: renews, excessBytes: 300 * 1024 ** 2 },
        },
      },
      true,
    );

    // Act
    render(
      <MemoryRouter>
        <SyncStatus store={storeIn({ status: 'synced' }).store} billing={billing} />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain(
      `Your data is 300 MB more than Sync holds: delete at least 300 MB before ${new Date(renews).toLocaleDateString()}, or keep your plan.`,
    );
    expect(screen.getByRole('link', { name: 'See plans' }).getAttribute('href')).toBe(PLANS_PATH);
  });

  it('given an item past the limit, when shown, then names it and the limit (AF-05)', () => {
    render(
      <SyncStatus
        store={
          storeIn({
            status: 'failing',
            pending: 1,
            failure: {
              reason: 'item-too-large',
              itemName: 'Holiday.mp4',
              itemBytes: 104_857_600,
              paymentsEnabled: false,
            },
          }).store
        }
      />,
    );

    expect(shown()).toContain('“Holiday.mp4” is larger than the item limit (100 MB): it stays on this device.');
    expect(screen.queryByRole('button', { name: /plans/u })).toBeNull();
  });

  it('given no subscription, when shown, then says changes stay here and links to the plans (AF-10, UC-72)', () => {
    render(
      <MemoryRouter>
        <SyncStatus
          store={
            storeIn({ status: 'failing', failure: { reason: 'subscription-required', paymentsEnabled: true } }).store
          }
        />
      </MemoryRouter>,
    );

    expect(shown()).toContain('Syncing through this server needs an active subscription: changes stay on this device.');
    expect(screen.getByRole('link', { name: 'See plans' }).getAttribute('href')).toBe(PLANS_PATH);
  });

  it('given an account without a plan on a server with payments, when nothing failed yet, then it says plainly that syncing needs a plan (UC-72)', () => {
    // Arrange
    const billing = billingIn({ state: 'loaded', paymentsEnabled: true, subscription: null });

    // Act
    render(
      <MemoryRouter>
        <SyncStatus store={storeIn({ status: 'synced' }).store} billing={billing} />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain(
      'Syncing through this server needs a plan: your changes stay on this device until you subscribe.',
    );
    expect(screen.getByRole('link', { name: 'See plans' }).getAttribute('href')).toBe(PLANS_PATH);
  });

  const PAID_PLAN = {
    source: 'Paid',
    plan: 'Sync',
    period: 'Monthly',
    status: 'Active',
    active: true,
    currentPeriodEndsAt: '2027-01-15T12:00:00+00:00',
    scheduledChange: null,
  } as const;

  it('given uploads refused for a payment overdue, when shown, then sync is paused, changes stay here, and it links to paying (FR-BL-15)', () => {
    // Arrange
    const billing = billingIn({
      state: 'loaded',
      paymentsEnabled: true,
      subscription: { ...PAID_PLAN, status: 'Unpaid', active: false },
    });

    // Act
    render(
      <MemoryRouter>
        <SyncStatus
          store={
            storeIn({ status: 'paused', pending: 2, failure: { reason: 'payment-overdue', paymentsEnabled: true } })
              .store
          }
          billing={billing}
        />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain('Sync paused: the payment is overdue, 2 changes waiting.');
    expect(shown()).toContain('Changes stay on this device and sync once it is paid in the customer area.');
    expect(shown()).not.toContain('needs a plan');
    expect(shown()).not.toContain('deletes');
    expect(screen.getByRole('link', { name: 'Pay in the customer area' }).getAttribute('href')).toBe(PLANS_PATH);
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy();
  });

  it('given a subscription suspended for a payment overdue, when nothing was refused yet, then it says syncing pauses until it is paid (FR-BL-15)', () => {
    // Arrange
    const billing = billingIn({
      state: 'loaded',
      paymentsEnabled: true,
      subscription: { ...PAID_PLAN, status: 'Unpaid', active: false },
    });

    // Act
    render(
      <MemoryRouter>
        <SyncStatus store={storeIn({ status: 'synced' }).store} billing={billing} />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain(
      'A payment of the subscription is overdue: syncing pauses until it is paid in the customer area. Changes stay on this device.',
    );
    expect(shown()).not.toContain('needs a plan');
    expect(screen.getByRole('link', { name: 'Pay in the customer area' }).getAttribute('href')).toBe(PLANS_PATH);
  });

  it('given a payment late and being retried, when shown, then it says syncing goes on and to check the card', () => {
    // Arrange
    const billing = billingIn(
      { state: 'loaded', paymentsEnabled: true, subscription: { ...PAID_PLAN, status: 'PastDue' } },
      true,
    );

    // Act
    render(
      <MemoryRouter>
        <SyncStatus store={storeIn({ status: 'synced' }).store} billing={billing} />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain('Synced.');
    expect(shown()).toContain(
      'The latest payment is late and being retried: syncing goes on. Check your card in the customer area.',
    );
    expect(screen.getByRole('link', { name: 'Manage billing' }).getAttribute('href')).toBe(PLANS_PATH);
  });

  it.each<[string, BillingStatus, boolean]>([
    ['a live plan', { state: 'loaded', paymentsEnabled: true, subscription: null }, true],
    ['a server without payments', { state: 'loaded', paymentsEnabled: false, subscription: null }, false],
    ['nothing read yet', { state: 'idle' }, false],
  ])('given %s, when shown, then it does not say a plan is needed', (_, status, live) => {
    // Arrange
    const billing = billingIn(status, live);

    // Act
    render(
      <MemoryRouter>
        <SyncStatus store={storeIn({ status: 'synced' }).store} billing={billing} />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).not.toContain('needs a plan');
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });

  it.each<[string, string]>([
    ['agent-refused', "The server refused a change outside this device's projects."],
    ['key-unknown', 'A change uses a content key this device does not hold.'],
    ['signed-out', "This device's session has ended: sign in again to sync."],
    ['unexpected', 'The server answered in a way this version does not understand: sync will try again.'],
  ])('given the failure %s, when shown, then explains it', (reason, text) => {
    render(<SyncStatus store={storeIn({ status: 'failing', failure: { reason: reason as 'unexpected' } }).store} />);

    expect(shown()).toContain(text);
  });

  it.each([
    [
      { reason: 'folder-unreachable', folder: 'no-vault' },
      'The remote folder no longer holds the vault: is its drive mounted? Changes stay on this device until it is back.',
    ],
    [
      { reason: 'folder-unreachable', folder: 'missing' },
      'The remote folder is gone: it was moved or deleted, or its drive is not mounted.',
    ],
    [
      { reason: 'folder-locked', holder: 'the Mosaic CLI' },
      'The remote folder is locked by the Mosaic CLI: changes stay on this device and go at the next sync.',
    ],
  ] as const)(
    'given a folder remote failing with %o, when shown, then says why (UC-56 AF-02, AF-03)',
    (failure, text) => {
      // Act
      render(<SyncStatus store={storeIn({ status: 'failing', pending: 2, failure }).store} />);

      // Assert
      expect(shown()).toContain('Sync failed: 2 changes waiting.');
      expect(shown()).toContain(text);
    },
  );

  it('given rejected revisions, when shown, then reports them (AF-08)', () => {
    render(<SyncStatus store={storeIn({ status: 'synced', rejected: 2 }).store} />);

    expect(shown()).toContain(
      '2 changes from other devices were set aside: their signature does not hold for a device allowed to make them, or this device cannot open them.',
    );
  });

  it('given sync, when the user asks to sync now, then it syncs', async () => {
    const { store, sync } = storeIn({ status: 'offline', pending: 1 });
    render(<SyncStatus store={store} />);

    await userEvent.click(
      within(screen.getByRole('region', { name: 'Sync' })).getByRole('button', { name: 'Sync now' }),
    );

    expect(sync).toHaveBeenCalledOnce();
  });

  it('given no sync, when shown, then shows nothing', () => {
    const { container } = render(<SyncStatus store={createSyncStore(null)} />);

    expect(container.childElementCount).toBe(0);
  });

  it('given a delayed sync, when shown, then it says when it goes on and what waits (UC-57 AF-02)', () => {
    // Arrange
    const retryAt = new Date(2026, 11, 14, 10, 2);

    // Act
    render(<SyncStatus store={storeIn({ status: 'delayed', pending: 2, retryAt }).store} />);

    // Assert
    const at = retryAt.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    expect(shown()).toContain(`Sync delayed: Dropbox asked Mosaic to wait. It goes on at ${at}, 2 changes waiting.`);
  });
});

describe('SyncStatus when the subscription ended (UC-76)', () => {
  const ENDED = {
    state: 'loaded',
    paymentsEnabled: true,
    subscription: {
      source: 'Paid',
      plan: 'Sync',
      period: 'Monthly',
      status: 'Ended',
      active: false,
      currentPeriodEndsAt: '2027-01-15T12:00:00+00:00',
      scheduledChange: null,
    },
  } as const;

  it('given an ended subscription, when shown, then it says syncing stopped, the data stays, the day the server deletes its copy, and both ways out', () => {
    // Arrange
    const deletesAt = '2027-02-14T12:00:00+00:00';

    // Act
    render(
      <MemoryRouter>
        <SyncStatus
          store={
            storeIn({
              status: 'failing',
              pending: 2,
              failure: { reason: 'subscription-required' },
            }).store
          }
          billing={billingIn(ENDED, false, { vaultDeletesAt: deletesAt })}
        />
      </MemoryRouter>,
    );

    // Assert
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain(
      'Your subscription ended, so syncing stopped. Your data stays on this device.',
    );
    expect(notice.textContent).toContain(
      `The server deletes its copy of the vault on ${new Date(deletesAt).toLocaleDateString()}.`,
    );
    expect(within(notice).getByRole('link', { name: 'Subscribe again' }).getAttribute('href')).toBe(PLANS_PATH);
    expect(within(notice).getByRole('link', { name: 'Move the vault' }).getAttribute('href')).toBe(SETTINGS_PATH);
    expect(shown()).not.toContain('needs a plan');
  });

  it('given a vault the server deleted, when shown, then it says so and offers to subscribe again and upload it again', () => {
    // Act
    render(
      <MemoryRouter>
        <SyncStatus
          store={storeIn({ status: 'deleted', pending: 0 }).store}
          billing={billingIn(ENDED, false, { vaultDeletedAt: '2027-02-14T03:00:00Z' })}
        />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain('The server deleted its copy of the vault: this device no longer syncs.');
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('Your data stays on this device.');
    expect(within(notice).getByRole('link', { name: 'Subscribe again' }).getAttribute('href')).toBe(PLANS_PATH);
    expect(within(notice).getByRole('link', { name: 'Upload the vault again' }).getAttribute('href')).toBe(
      UPLOAD_AGAIN_PATH,
    );
  });

  it('given a deleted vault and a subscription live again, when shown, then only uploading it again is offered', () => {
    // Act
    render(
      <MemoryRouter>
        <SyncStatus
          store={storeIn({ status: 'deleted', pending: 0 }).store}
          billing={billingIn(
            { ...ENDED, subscription: { ...ENDED.subscription, status: 'Active', active: true } },
            true,
          )}
        />
      </MemoryRouter>,
    );

    // Assert
    const notice = screen.getByRole('status');
    expect(within(notice).queryByRole('link', { name: 'Subscribe again' })).toBeNull();
    expect(within(notice).getByRole('link', { name: 'Upload the vault again' })).toBeTruthy();
  });

  it('given an agent device after the vault went up again, when shown, then it says to give it its projects again', () => {
    // Act
    render(
      <MemoryRouter>
        <SyncStatus store={storeIn({ status: 'deleted', pending: 0, uploadedAgain: true }).store} />
      </MemoryRouter>,
    );

    // Assert
    expect(shown()).toContain(
      'Give this device its projects again from a full device (Account › Devices › Change projects), and it syncs.',
    );
    expect(screen.queryByRole('link', { name: 'Upload the vault again' })).toBeNull();
  });
});
