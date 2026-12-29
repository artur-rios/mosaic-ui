import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { VaultRecoveryProblem, VaultRecoveryState, VaultRecoveryStatus } from '../stores/vault-recovery-store';
import { PAIR_DEVICE_PATH, RECOVER_VAULT_PATH, SIGN_IN_PATH, UNLOCK_VAULT_PATH, VAULT_HOME_PATH } from './paths';
import { RecoverVaultScreen } from './RecoverVaultScreen';

const WARNING =
  'Mosaic cannot recover your vault for you. If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.';

/** The screen over a store fixed at `status`, its actions recorded. */
function show(status: VaultRecoveryStatus) {
  const actions = {
    recover: vi.fn<(recoveryKey: string, next: string, repeated: string) => Promise<void>>(() => Promise.resolve()),
    reset: vi.fn<() => void>(),
  };
  const store = createStore<VaultRecoveryState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: RECOVER_VAULT_PATH, element: <RecoverVaultScreen store={store} /> },
      { path: VAULT_HOME_PATH, element: <h1>Home</h1> },
      { path: UNLOCK_VAULT_PATH, element: <h1>Unlock your vault</h1> },
      { path: PAIR_DEVICE_PATH, element: <h1>Pair this device</h1> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
    ],
    { initialEntries: [RECOVER_VAULT_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

describe('RecoverVaultScreen', () => {
  it('given the screen opened, when shown, then starts afresh and asks for the recovery key and a new passphrase twice, with the warning (steps 1 and 3, FR-VK-05)', () => {
    // Act
    const { reset } = show({ state: 'entering', problem: null });

    // Assert
    expect(reset).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: 'Recover your vault' })).toBeTruthy();
    const key = screen.getByLabelText('Recovery key');
    expect(key.getAttribute('autocomplete')).toBe('off');
    expect(key.getAttribute('spellcheck')).toBe('false');
    expect(screen.getByLabelText('New vault passphrase').getAttribute('autocomplete')).toBe('new-password');
    expect(screen.getByLabelText('Repeat the new vault passphrase').getAttribute('type')).toBe('password');
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('given the three entries typed, when submitted, then they are handed on as typed and the fields cleared', async () => {
    // Arrange
    const { recover } = show({ state: 'entering', problem: null });
    await userEvent.type(screen.getByLabelText('Recovery key'), '7k2q xm4d');
    await userEvent.type(screen.getByLabelText('New vault passphrase'), ' a windy hill ');
    await userEvent.type(screen.getByLabelText('Repeat the new vault passphrase'), ' a windy hill ');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Recover the vault' }));

    // Assert
    expect(recover).toHaveBeenCalledExactlyOnceWith('7k2q xm4d', ' a windy hill ', ' a windy hill ');
    for (const label of ['Recovery key', 'New vault passphrase', 'Repeat the new vault passphrase']) {
      expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('');
    }
  });

  it('given the key being derived, when shown, then says it takes a moment and the form waits (steps 2-3)', () => {
    // Act
    show({ state: 'recovering' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Recovering the vault… This takes a moment.');
    expect(screen.getByRole('button', { name: 'Recover the vault' })).toHaveProperty('disabled', true);
  });

  it('given the vault recovered, when shown, then says the new passphrase is set, reminds to keep the recovery key safe and leads on to the vault (step 4)', async () => {
    // Arrange
    const { router } = show({ state: 'recovered' });

    // Act
    const said = screen.getByRole('status').textContent;
    const reminder = screen.getByText(/^Keep your recovery key safe/u).textContent;
    const warned = screen.queryByText(WARNING);
    await userEvent.click(screen.getByRole('link', { name: 'Go to your vault' }));

    // Assert
    expect(said).toBe(
      'Your vault is recovered: this device holds its keys, and the new passphrase unlocks it on a new device.',
    );
    expect(reminder).toBe(
      'Keep your recovery key safe: it did not change, and it still opens the vault if you forget the passphrase again.',
    );
    expect(warned).toBeTruthy();
    expect(router.state.location.pathname).toBe(VAULT_HOME_PATH);
  });

  it('given a recovery key that does not open the vault, when shown, then the field says so and repeats that the vault cannot be recovered without them (AF-01)', () => {
    // Act
    show({ state: 'entering', problem: { kind: 'recovery-key-wrong' } });

    // Assert
    const field = screen.getByLabelText('Recovery key');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText(
        'This recovery key does not open the vault. Check it and try again: it is the one shown when the vault was created. Without the vault passphrase or its recovery key, the vault cannot be recovered, by you or by Mosaic.',
      ).id,
    ).toBe(field.getAttribute('aria-describedby'));
  });

  it.each<[VaultRecoveryProblem['kind'], string, string]>([
    [
      'recovery-key-invalid',
      'Recovery key',
      'This is not a recovery key: it has 32 letters and digits, in eight groups of four.',
    ],
    ['recovery-key-empty', 'Recovery key', 'Enter the recovery key.'],
    ['passphrase-empty', 'New vault passphrase', 'Choose a new vault passphrase.'],
    [
      'passphrase-mismatch',
      'Repeat the new vault passphrase',
      'The two new passphrases are not the same. Type it again.',
    ],
  ])('given the problem %s, when shown, then the field says it (AF-01, AF-02)', (kind, label, said) => {
    // Act
    show({ state: 'entering', problem: { kind } as VaultRecoveryProblem });

    // Assert
    const field = screen.getByLabelText(label, { exact: true });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(said).id).toBe(field.getAttribute('aria-describedby'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each<[VaultRecoveryProblem, RegExp]>([
    [{ kind: 'offline' }, /^Recovering the vault needs a connection to the server, and this device cannot reach it\./u],
    [{ kind: 'changed-elsewhere' }, /^The vault passphrase was changed on another device meanwhile\. Nothing changed/u],
    [{ kind: 'no-vault' }, /^This account has no vault yet/u],
    [{ kind: 'agent-device' }, /^An agent device cannot recover the vault/u],
    [{ kind: 'unreadable' }, /^The vault's keys on the server are not ones this version of Mosaic can open/u],
    [{ kind: 'personal-key-unknown' }, /^The vault's keys on the server do not say which one is the personal key/u],
    [{ kind: 'too-many-attempts', retryAfterSeconds: 42 }, /^Too many changes\. Wait 42 seconds and try again\./u],
    [{ kind: 'unavailable' }, /^The vault cannot be recovered right now/u],
    [{ kind: 'no-server' }, /^This app has no server/u],
  ])('given the problem %o, when shown, then says it (AF-03 offline)', (problem, said) => {
    // Act
    show({ state: 'entering', problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toMatch(said);
  });

  it('given the keys not kept after the new passphrase was set, when shown, then says to unlock with the new passphrase', async () => {
    // Arrange
    const { router } = show({ state: 'entering', problem: { kind: 'not-kept' } });

    // Act
    const said = screen.getByRole('alert').textContent;
    await userEvent.click(screen.getByRole('link', { name: 'Unlock the vault' }));

    // Assert
    expect(said).toMatch(/^The new vault passphrase is set, but this device could not keep the vault's keys/u);
    expect(router.state.location.pathname).toBe(UNLOCK_VAULT_PATH);
  });

  it('given a device that is not signed in, when shown, then leads to signing in', async () => {
    // Arrange
    const { router } = show({ state: 'entering', problem: { kind: 'not-signed-in' } });

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Sign in' }));

    // Assert
    expect(router.state.location.pathname).toBe(SIGN_IN_PATH);
  });

  it('given the passphrase remembered after all, when shown, then leads back to unlocking with it', async () => {
    // Arrange
    const { router } = show({ state: 'entering', problem: null });

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Unlock with the passphrase' }));

    // Assert
    expect(router.state.location.pathname).toBe(UNLOCK_VAULT_PATH);
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'entering', problem: null });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'screen-card']),
    );
  });

  it('given the warning about losing the vault, when shown, then it is a banner', () => {
    // Act
    show({ state: 'entering', problem: null });

    // Assert
    expect([...(screen.getByText(WARNING).closest('p')?.classList ?? [])]).toContain('vault-warning');
  });
});
