import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { VaultSetupProblem, VaultSetupState, VaultSetupStatus } from '../stores/vault-setup-store';
import { createVaultUnlockStore } from '../stores/vault-unlock-store';
import { UNLOCK_VAULT_PATH, VAULT_SETUP_PATH } from './paths';
import { UnlockVaultScreen } from './UnlockVaultScreen';
import { VaultSetupScreen } from './VaultSetupScreen';

const RECOVERY_KEY = '000G-40R4-0M30-E209-185G-R38E-1W81-24GK';
const WARNING = /If you lose both the vault passphrase and the recovery key, nobody can open the vault again/u;

/** The screen over a store fixed at `status`, its actions recorded. */
function show(status: VaultSetupStatus) {
  const actions = {
    choose: vi.fn<(passphrase: string, repeated: string) => Promise<void>>(() => Promise.resolve()),
    confirm: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    cancel: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  };
  const store = createStore<VaultSetupState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: VAULT_SETUP_PATH, element: <VaultSetupScreen store={store} /> },
      { path: UNLOCK_VAULT_PATH, element: <UnlockVaultScreen store={createVaultUnlockStore({ unlock: null })} /> },
    ],
    { initialEntries: [VAULT_SETUP_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

describe('VaultSetupScreen', () => {
  it('given the vault to create, when shown, then asks for the passphrase twice with the warning (step 1)', () => {
    // Act
    show({ state: 'choosing', problem: null });

    // Assert
    expect(screen.getByRole('heading', { name: 'Create your vault' })).toBeTruthy();
    expect(screen.getByLabelText('Vault passphrase')).toBeTruthy();
    expect(screen.getByLabelText('Repeat the vault passphrase')).toBeTruthy();
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(screen.queryByLabelText('Recovery key')).toBeNull();
  });

  it('given the passphrase typed twice, when submitted, then both entries are handed on as typed and the fields cleared', async () => {
    // Arrange
    const { choose } = show({ state: 'choosing', problem: null });
    await userEvent.type(screen.getByLabelText('Vault passphrase'), ' a quiet river ');
    await userEvent.type(screen.getByLabelText('Repeat the vault passphrase'), ' a quiet river ');

    // Act
    await userEvent.click(screen.getByRole('button', { name: "Create the vault's keys" }));

    // Assert
    expect(choose).toHaveBeenCalledExactlyOnceWith(' a quiet river ', ' a quiet river ');
    expect(screen.getByLabelText<HTMLInputElement>('Vault passphrase').value).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('Repeat the vault passphrase').value).toBe('');
  });

  it.each<[Exclude<VaultSetupProblem, { kind: 'folder-unreachable' }>['kind'], string, string]>([
    ['passphrase-empty', 'Vault passphrase', 'Choose a vault passphrase.'],
    ['passphrase-mismatch', 'Repeat the vault passphrase', 'The two passphrases are not the same. Type it again.'],
  ])('given the problem %s, when shown, then the field says it (AF-01)', (kind, label, message) => {
    // Act
    show({ state: 'choosing', problem: { kind } });

    // Assert
    const field = screen.getByLabelText(label);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(message).id).toBe(field.getAttribute('aria-describedby'));
  });

  it('given the keys being made, when shown, then says so and the form waits', () => {
    // Act
    show({ state: 'preparing' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe("Creating the vault's keys…");
    expect(screen.getByRole<HTMLButtonElement>('button', { name: "Create the vault's keys" }).disabled).toBe(true);
  });

  it('given the recovery key made, when shown, then shows it once with the warning, and confirming waits for the checkbox (step 3)', async () => {
    // Arrange
    const { confirm } = show({ state: 'confirming', recoveryKey: RECOVERY_KEY, problem: null });
    const turnOn = screen.getByRole<HTMLButtonElement>('button', { name: 'Turn on sync' });

    // Act
    const disabledBefore = turnOn.disabled;
    await userEvent.click(screen.getByLabelText('I saved the recovery key somewhere safe'));
    await userEvent.click(turnOn);

    // Assert
    expect(screen.getByLabelText('Recovery key').textContent).toBe(RECOVERY_KEY);
    expect(screen.getByText(/Mosaic shows it only this once/u)).toBeTruthy();
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(disabledBefore).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText('Vault passphrase')).toBeNull();
  });

  it('given the recovery key shown, when the User chooses not now, then the store is cancelled and nothing confirmed (AF-02)', async () => {
    // Arrange
    const { cancel, confirm } = show({ state: 'confirming', recoveryKey: RECOVERY_KEY, problem: null });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));

    // Assert
    expect(cancel).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('given the server unreachable, when shown, then says turning on sync needs a connection beside the same recovery key (AF-05)', () => {
    // Act
    show({ state: 'confirming', recoveryKey: RECOVERY_KEY, problem: { kind: 'offline' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'Turning on sync needs a connection to the server, and this device cannot reach it. Nothing was sent.',
    );
    expect(screen.getByLabelText('Recovery key').textContent).toBe(RECOVERY_KEY);
  });

  it.each<[VaultSetupProblem, string]>([
    [{ kind: 'agent-device' }, 'An agent device cannot create the vault. Use a full device.'],
    [{ kind: 'not-signed-in' }, 'This device is not signed in. Sign in to turn on sync.'],
    [{ kind: 'unavailable' }, 'The vault cannot be created right now. Try again later.'],
    [{ kind: 'no-server' }, 'This app has no server to keep the vault on.'],
    [
      { kind: 'offline' },
      'Turning on sync needs a connection to the server, and this device cannot reach it. Nothing was sent.',
    ],
  ])('given the problem %o before the keys are made, when shown, then says it', (problem, message) => {
    // Act
    show({ state: 'choosing', problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(message);
  });

  it('given the keys being stored, when shown, then says so and nothing can be pressed', () => {
    // Act
    show({ state: 'storing', recoveryKey: RECOVERY_KEY });

    // Assert
    expect(screen.getByRole('status').textContent).toBe("Storing the vault's keys…");
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Turn on sync' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Not now' }).disabled).toBe(true);
  });

  it('given the vault created, when shown, then says it is ready and the recovery key is gone (steps 4-5)', () => {
    // Act
    show({ state: 'created' });

    // Assert
    expect(screen.getByRole('heading', { name: 'Your vault is ready' })).toBeTruthy();
    expect(screen.queryByLabelText('Recovery key')).toBeNull();
  });

  it.each<['exists' | 'not-kept', RegExp]>([
    ['exists', /Another device created this account's vault meanwhile/u],
    ['not-kept', /this device could not keep its keys/u],
  ])(
    'given the vault to unlock instead (%s), when shown, then goes on to unlock it and says why (AF-03)',
    async (reason, said) => {
      // Act
      const { router } = show({ state: 'unlock', reason });

      // Assert
      expect(await screen.findByRole('heading', { name: 'Unlock your vault' })).toBeTruthy();
      expect(router.state.location.pathname).toBe(UNLOCK_VAULT_PATH);
      expect(screen.getByRole('status').textContent).toMatch(said);
    },
  );

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'choosing', problem: null });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'screen-card']),
    );
  });

  it('given the warning about losing the vault, when shown, then it is a banner', () => {
    // Act
    show({ state: 'choosing', problem: null });

    // Assert
    expect([
      ...(screen.getByText(/^Mosaic cannot recover your vault for you/u).closest('p')?.classList ?? []),
    ]).toContain('vault-warning');
  });
});
