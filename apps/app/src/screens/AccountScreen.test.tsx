import type { AccountDetails } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { AccountState, AccountStatus } from '../stores/account-store';
import { AccountScreen } from './AccountScreen';
import {
  ACCOUNT_PATH,
  ADD_DEVICE_PATH,
  CHANGE_PASSPHRASE_PATH,
  CLOSE_ACCOUNT_PATH,
  DEVICES_PATH,
  PLANS_PATH,
  PRIVACY_PATH,
  SIGN_IN_PATH,
} from './paths';

const details: AccountDetails = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  createdAt: '2026-12-01T12:00:00+00:00',
  plan: null,
  storage: { storedBytes: 1536, quotaBytes: null, itemBytes: null },
};

function loaded(changes: Partial<AccountDetails> = {}, current = true): AccountStatus {
  return {
    state: 'loaded',
    reading: { details: { ...details, ...changes }, fetchedAt: '2026-12-03T12:00:00.000Z', current },
  };
}

function show(status: AccountStatus) {
  const load = vi.fn(() => Promise.resolve());
  const store = createStore<AccountState>()(() => ({ status, load, forget: () => undefined }));
  const router = createMemoryRouter(
    [
      { path: ACCOUNT_PATH, element: <AccountScreen store={store} /> },
      { path: PRIVACY_PATH, element: <h1>Privacy</h1> },
      { path: PLANS_PATH, element: <h1>Plans</h1> },
      { path: DEVICES_PATH, element: <h1>Devices</h1> },
      { path: CLOSE_ACCOUNT_PATH, element: <h1>Close the account</h1> },
      { path: CHANGE_PASSPHRASE_PATH, element: <h1>Change the vault passphrase</h1> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
    ],
    { initialEntries: [ACCOUNT_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { load, router };
}

function detail(term: string): string | null {
  const dt = screen.getByText(term, { selector: 'dt' });
  return dt.nextElementSibling?.textContent ?? null;
}

describe('AccountScreen', () => {
  it('given the account screen opens, when shown, then it reads the account (UC-07 step 1)', () => {
    // Act
    const { load } = show({ state: 'idle' });

    // Assert
    expect(load).toHaveBeenCalledOnce();
  });

  it('given the account is loading, when shown, then says so', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Loading your account…');
  });

  it('given the details, when shown, then shows the name, email, creation date and storage (step 3)', () => {
    // Act
    show(loaded());

    // Assert
    expect(screen.getByRole('heading', { name: 'Your account' })).toBeTruthy();
    expect(detail('Name')).toBe('Ada Lovelace');
    expect(detail('Email')).toBe('ada@example.com');
    expect(detail('Created')).toBe('December 1, 2026');
    expect(detail('Storage')).toBe('1.5 KB stored, no limit');
    expect(screen.queryByText(/may be out of date/u)).toBeNull();
  });

  it('given a server without payments, when shown, then there is no plan (FR-BL-14)', () => {
    // Act
    show(loaded({ plan: null }));

    // Assert
    expect(screen.queryByText('Plan', { selector: 'dt' })).toBeNull();
  });

  it('given a quota, when shown, then the storage reads against it', () => {
    // Act
    show(loaded({ storage: { storedBytes: 1073741824, quotaBytes: 5368709120, itemBytes: null } }));

    // Assert
    expect(detail('Storage')).toBe('1 GB of 5 GB stored');
  });

  it('given a plan that renews, when shown, then shows the plan and its renewal date', () => {
    // Act
    show(loaded({ plan: { plan: 'SyncPlus', renewsAt: '2027-01-01T12:00:00+00:00' } }));

    // Assert
    expect(detail('Plan')).toBe('Sync Plus');
    expect(detail('Renews')).toBe('January 1, 2027');
  });

  it("given a plan the server's owner granted, when shown, then it says when it ends, or that it has none, and never renews", () => {
    // Act
    show(loaded({ plan: { plan: 'SyncPro', renewsAt: '2099-12-31T12:00:00+00:00', granted: true } }));

    // Assert
    expect(detail('Plan')).toBe('Sync Pro');
    expect(detail("Granted by the server's owner")).toBe('Ends December 31, 2099');
    expect(screen.queryByText('Renews', { selector: 'dt' })).toBeNull();
  });

  it("given a plan the server's owner granted with no end, when shown, then it says it has no end", () => {
    // Act
    show(loaded({ plan: { plan: 'Sync', renewsAt: null, granted: true } }));

    // Assert
    expect(detail("Granted by the server's owner")).toBe('No end');
  });

  it('given a server with payments and no subscription, when shown, then says there is no plan yet', () => {
    // Act
    show(loaded({ plan: { plan: null, renewsAt: null } }));

    // Assert
    expect(detail('Plan')).toBe('No plan yet');
    expect(screen.queryByText('Renews', { selector: 'dt' })).toBeNull();
  });

  it('given an account whose name and email are not known yet, when shown, then says they come with the next sign-in', () => {
    // Act
    show(loaded({ name: null, email: null }));

    // Assert
    expect(detail('Name')).toBe('Not known yet: it shows after your next sign-in.');
    expect(detail('Email')).toBe('Not known yet: it shows after your next sign-in.');
  });

  it('given details kept from before while offline, when shown, then says they may be out of date (AF-01)', () => {
    // Act
    show(loaded({}, false));

    // Assert
    expect(screen.getByRole('status').textContent).toBe(
      'You are offline. These details were received on December 3, 2026 and may be out of date.',
    );
    expect(detail('Name')).toBe('Ada Lovelace');
  });

  it("given the account screen, when the plans are chosen, then the server's plans open (UC-71 step 3)", async () => {
    // Arrange
    const { router } = show(loaded());

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Plans' }));

    // Assert
    expect(router.state.location.pathname).toBe(PLANS_PATH);
  });

  it('given the account screen, when shown, then it links every public page (UC-71, FR-BL-13)', () => {
    // Act
    show(loaded());

    // Assert
    const links = within(screen.getByRole('navigation', { name: 'Public pages' })).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Features', 'Prices', 'Terms', 'Refund policy', 'Privacy']);
  });

  it('given the details, when shown, then links the privacy notice (FR-AC-16)', async () => {
    // Arrange
    const { router } = show(loaded());

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Privacy notice' }));

    // Assert
    expect(router.state.location.pathname).toBe(PRIVACY_PATH);
  });

  it('given the account screen, when the devices are chosen, then the device list opens (UC-14 step 1)', async () => {
    // Arrange
    const { router } = show(loaded());

    // Act
    await userEvent.click(
      within(screen.getByRole('navigation', { name: 'Account' })).getByRole('link', { name: 'Devices' }),
    );

    // Assert
    expect(router.state.location.pathname).toBe(DEVICES_PATH);
    expect(screen.queryByText('Not available in this version yet.')).toBeNull();
  });

  it('given the account screen, when changing the vault passphrase is chosen, then the change opens (UC-12 step 1)', async () => {
    // Arrange
    const { router } = show(loaded());

    // Act
    await userEvent.click(
      within(screen.getByRole('navigation', { name: 'Account' })).getByRole('link', {
        name: 'Change the vault passphrase',
      }),
    );

    // Assert
    expect(router.state.location.pathname).toBe(CHANGE_PASSPHRASE_PATH);
  });

  it('given the account screen, when adding a device is chosen, then the pairing opens (UC-11 step 1)', () => {
    // Act
    show(loaded());

    // Assert
    const links = within(screen.getByRole('navigation', { name: 'Account' }));
    expect(links.getByRole('link', { name: 'Add a device' }).getAttribute('href')).toBe(ADD_DEVICE_PATH);
  });

  it('given the account screen, when closing the account is chosen, then the closure opens (UC-08 step 1)', async () => {
    // Arrange
    const { router } = show(loaded());

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Close the account' }));

    // Assert
    expect(router.state.location.pathname).toBe(CLOSE_ACCOUNT_PATH);
  });

  it.each([
    ['remote-unavailable', 'The server cannot be reached, and this device has no account details from before.'],
    ['remote-timeout', 'The server cannot be reached, and this device has no account details from before.'],
    ['agent-device-refused', 'An agent device cannot read the account. Use a full device.'],
    ['no-server', 'This app has no server to read the account from.'],
    ['unexpected', 'Your account cannot be shown right now. Try again later.'],
  ])('given the account failed with %s, when shown, then says why and offers to try again', async (code, message) => {
    // Arrange
    const { load } = show({ state: 'failed', code });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it.each(['not-signed-in', 'remote-unauthorized', 'session-ended'])(
    'given the device is not signed in (%s), when shown, then asks to sign in',
    async (code) => {
      // Arrange
      const { router } = show({ state: 'failed', code });

      // Act
      await userEvent.click(screen.getByRole('link', { name: 'Sign in' }));

      // Assert
      expect(router.state.location.pathname).toBe(SIGN_IN_PATH);
    },
  );

  it('given nothing to show yet, when it says "Loading your account…", then it is a state line', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Loading your account…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then its steps have one rhythm', () => {
    // Act
    show({ state: 'loading' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toContain(
      'screen-steps',
    );
  });
});
