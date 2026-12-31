import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { VaultUnlockProblem, VaultUnlockState, VaultUnlockStatus } from '../stores/vault-unlock-store';
import { PAIR_DEVICE_PATH, RECOVER_VAULT_PATH, UNLOCK_VAULT_PATH, VAULT_HOME_PATH, VAULT_SETUP_PATH } from './paths';
import { UnlockVaultScreen } from './UnlockVaultScreen';

/** The screen over a store fixed at `status`, its actions recorded. */
function show(status: VaultUnlockStatus, state?: unknown) {
  const actions = {
    check: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    unlock: vi.fn<(passphrase: string) => Promise<void>>(() => Promise.resolve()),
    reset: vi.fn<() => void>(),
  };
  const store = createStore<VaultUnlockState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: UNLOCK_VAULT_PATH, element: <UnlockVaultScreen store={store} /> },
      { path: VAULT_HOME_PATH, element: <h1>Home</h1> },
      { path: VAULT_SETUP_PATH, element: <h1>Create your vault</h1> },
      { path: RECOVER_VAULT_PATH, element: <h1>Recover your vault</h1> },
    ],
    { initialEntries: [{ pathname: UNLOCK_VAULT_PATH, state }] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

describe('UnlockVaultScreen', () => {
  it('given the screen opened, when shown, then checks whether the device already holds the keys', () => {
    // Act
    const { check } = show({ state: 'checking' });

    // Assert
    expect(check).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: 'Unlock your vault' })).toBeTruthy();
    expect(screen.queryByLabelText('Vault passphrase')).toBeNull();
  });

  it('given a device without the keys, when shown, then asks for the passphrase once and offers the recovery key and pairing from another device (step 2, AF-02, UC-13 step 1)', () => {
    // Act
    show({ state: 'entering', problem: null });

    // Assert
    expect(screen.getByLabelText('Vault passphrase')).toBeTruthy();
    expect(screen.queryByLabelText('Repeat the vault passphrase')).toBeNull();
    const others = screen.getByRole('region', { name: 'Other ways in' });
    expect(within(others).getByRole('link', { name: 'Pair from another device' }).getAttribute('href')).toBe(
      PAIR_DEVICE_PATH,
    );
    const recovery = screen.getByRole('region', { name: 'Forgot the passphrase?' });
    expect(within(recovery).getByRole('link', { name: 'Use the recovery key' }).getAttribute('href')).toBe(
      RECOVER_VAULT_PATH,
    );
    expect(screen.queryByText('Not available in this version yet.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('given the passphrase typed, when submitted, then it is handed on as typed and the field cleared', async () => {
    // Arrange
    const { unlock } = show({ state: 'entering', problem: null });
    await userEvent.type(screen.getByLabelText('Vault passphrase'), ' a quiet river ');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Unlock' }));

    // Assert
    expect(unlock).toHaveBeenCalledExactlyOnceWith(' a quiet river ');
    expect(screen.getByLabelText<HTMLInputElement>('Vault passphrase').value).toBe('');
  });

  it('given the keys being derived, when shown, then says it takes a moment and the form waits (step 3)', () => {
    // Act
    show({ state: 'unlocking' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Unlocking the vault… This takes a moment.');
    expect(screen.getByRole('button', { name: 'Unlock' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('region', { name: 'Other ways in' })).toBeNull();
  });

  it('given a wrong passphrase, when shown, then the field says so and the recovery key leads on to recovering the vault (AF-01, UC-13)', async () => {
    // Arrange
    const { router } = show({ state: 'entering', problem: { kind: 'passphrase-wrong' } });

    // Assert
    const field = screen.getByLabelText('Vault passphrase');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText('This passphrase does not open the vault. Check it and try again, or use the recovery key.').id,
    ).toBe(field.getAttribute('aria-describedby'));
    const recovery = screen.getByRole('region', { name: 'Forgot the passphrase?' });
    await userEvent.click(within(recovery).getByRole('link', { name: 'Use the recovery key' }));
    expect(router.state.location.pathname).toBe(RECOVER_VAULT_PATH);
  });

  it('given no passphrase, when shown, then the field asks for it', () => {
    // Act
    show({ state: 'entering', problem: { kind: 'passphrase-empty' } });

    // Assert
    expect(screen.getByLabelText('Vault passphrase').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter the vault passphrase.')).toBeTruthy();
  });

  it.each<[Exclude<VaultUnlockProblem, { kind: 'folder-unreachable' }>['kind'], RegExp]>([
    ['offline', /^Unlocking the vault on this device the first time needs a connection to the server/u],
    ['agent-device', /^An agent device cannot unlock the vault/u],
    ['not-signed-in', /^This device is not signed in/u],
    ['unreadable', /^The vault's keys on the server are not ones this version of Mosaic can open/u],
    ['personal-key-unknown', /^The vault's keys on the server do not say which one is the personal key/u],
    ['unavailable', /^The vault cannot be unlocked right now/u],
    ['no-server', /^This app has no server/u],
  ])('given the problem %s, when shown, then says it (AF-04 offline)', (kind, said) => {
    // Act
    show({ state: 'entering', problem: { kind } });

    // Assert
    expect(screen.getByRole('alert').textContent).toMatch(said);
    expect(screen.getByLabelText('Vault passphrase').getAttribute('aria-invalid')).toBeNull();
  });

  it('given the folder the vault syncs through unmounted, when shown, then says so (UC-56 AF-03)', () => {
    // Act
    show({ state: 'entering', problem: { kind: 'folder-unreachable', reason: 'missing' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'The remote folder is gone: it was moved or deleted, or its drive is not mounted.',
    );
  });

  it('given the account has no vault, when shown, then links to creating it', async () => {
    // Arrange
    const { router } = show({ state: 'entering', problem: { kind: 'no-vault' } });

    // Act
    await userEvent.click(within(screen.getByRole('alert')).getByRole('link', { name: 'Create the vault' }));

    // Assert
    expect(router.state.location.pathname).toBe(VAULT_SETUP_PATH);
  });

  it('given a vault the server deleted (UC-76), when shown, then it says to upload it from a device that holds it, and offers no new vault', () => {
    // Act
    show({ state: 'entering', problem: { kind: 'vault-deleted' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'The server deleted this vault after its subscription ended. Upload it again from a device that holds it, and this device joins it; without one, closing the account starts over.',
    );
    expect(within(screen.getByRole('alert')).queryByRole('link', { name: 'Create the vault' })).toBeNull();
  });

  it("given the device holds the keys, when shown, then goes on to the vault's home", async () => {
    // Act
    const { router } = show({ state: 'unlocked' });

    // Assert
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(VAULT_HOME_PATH);
  });

  it.each<['exists' | 'not-kept', RegExp]>([
    ['exists', /Another device created this account's vault meanwhile/u],
    ['not-kept', /this device could not keep its keys/u],
  ])('given it came from creating a vault (%s), when shown, then says why (UC-09 AF-03)', (reason, said) => {
    // Act
    show({ state: 'entering', problem: null }, { reason });

    // Assert
    expect(screen.getByRole('status').textContent).toMatch(said);
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'entering', problem: null });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'screen-card']),
    );
  });
});
