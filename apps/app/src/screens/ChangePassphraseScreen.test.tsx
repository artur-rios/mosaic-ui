import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type {
  ChangePassphraseProblem,
  ChangePassphraseState,
  ChangePassphraseStatus,
} from '../stores/change-passphrase-store';
import { ChangePassphraseScreen } from './ChangePassphraseScreen';
import { ACCOUNT_PATH, CHANGE_PASSPHRASE_PATH, SIGN_IN_PATH, UNLOCK_VAULT_PATH } from './paths';

/** The screen over a store fixed at `status`, its actions recorded. */
function show(status: ChangePassphraseStatus) {
  const actions = {
    change: vi.fn<(current: string, next: string, repeated: string) => Promise<void>>(() => Promise.resolve()),
    reset: vi.fn<() => void>(),
  };
  const store = createStore<ChangePassphraseState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: CHANGE_PASSPHRASE_PATH, element: <ChangePassphraseScreen store={store} /> },
      { path: ACCOUNT_PATH, element: <h1>Your account</h1> },
      { path: UNLOCK_VAULT_PATH, element: <h1>Unlock your vault</h1> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
    ],
    { initialEntries: [CHANGE_PASSPHRASE_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

describe('ChangePassphraseScreen', () => {
  it('given the screen opened, when shown, then starts afresh and asks for the current passphrase and the new one twice, with the warning (step 1, FR-VK-05)', () => {
    // Act
    const { reset } = show({ state: 'entering', problem: null });

    // Assert
    expect(reset).toHaveBeenCalledOnce();
    expect(screen.getByRole('heading', { name: 'Change the vault passphrase' })).toBeTruthy();
    expect(screen.getByLabelText('Current vault passphrase').getAttribute('autocomplete')).toBe('current-password');
    expect(screen.getByLabelText('New vault passphrase').getAttribute('autocomplete')).toBe('new-password');
    expect(screen.getByLabelText('Repeat the new vault passphrase').getAttribute('type')).toBe('password');
    expect(
      screen.getByText(
        'Mosaic cannot recover your vault for you. If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('given the three entries typed, when submitted, then they are handed on as typed and the fields cleared', async () => {
    // Arrange
    const { change } = show({ state: 'entering', problem: null });
    await userEvent.type(screen.getByLabelText('Current vault passphrase'), ' a quiet river ');
    await userEvent.type(screen.getByLabelText('New vault passphrase'), 'a windy hill');
    await userEvent.type(screen.getByLabelText('Repeat the new vault passphrase'), 'a windy hill');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Change the passphrase' }));

    // Assert
    expect(change).toHaveBeenCalledExactlyOnceWith(' a quiet river ', 'a windy hill', 'a windy hill');
    for (const label of ['Current vault passphrase', 'New vault passphrase', 'Repeat the new vault passphrase']) {
      expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe('');
    }
  });

  it('given the key being derived, when shown, then says it takes a moment and the form waits (step 3)', () => {
    // Act
    show({ state: 'changing' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Changing the vault passphrase… This takes a moment.');
    expect(screen.getByRole('button', { name: 'Change the passphrase' })).toHaveProperty('disabled', true);
  });

  it('given the passphrase changed, when shown, then says it changed on every device, which keep their keys, and leads back to the account (step 5)', async () => {
    // Arrange
    const { router } = show({ state: 'changed' });

    // Act
    const said = screen.getByRole('status').textContent;
    await userEvent.click(screen.getByRole('link', { name: 'Back to your account' }));

    // Assert
    expect(said).toBe(
      'The vault passphrase changed on every device. Your devices keep their keys, so none of them asks for it: use the new passphrase to unlock the vault on a new device.',
    );
    expect(router.state.location.pathname).toBe(ACCOUNT_PATH);
  });

  it.each<[ChangePassphraseProblem['kind'], string, string]>([
    ['passphrase-wrong', 'Current vault passphrase', 'This is not the current vault passphrase. Nothing changed.'],
    ['current-empty', 'Current vault passphrase', 'Enter the current vault passphrase.'],
    ['passphrase-empty', 'New vault passphrase', 'Choose a new vault passphrase.'],
    [
      'passphrase-mismatch',
      'Repeat the new vault passphrase',
      'The two new passphrases are not the same. Type it again.',
    ],
  ])('given the problem %s, when shown, then the field says it (AF-01, AF-02)', (kind, label, said) => {
    // Act
    show({ state: 'entering', problem: { kind } as ChangePassphraseProblem });

    // Assert
    const field = screen.getByLabelText(label);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(said).id).toBe(field.getAttribute('aria-describedby'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each<[ChangePassphraseProblem, RegExp]>([
    [{ kind: 'offline' }, /^Changing the vault passphrase needs a connection to the server/u],
    [{ kind: 'changed-elsewhere' }, /^The vault passphrase was changed on another device meanwhile/u],
    [{ kind: 'no-vault' }, /^This account has no vault yet/u],
    [{ kind: 'agent-device' }, /^An agent device cannot change the vault passphrase/u],
    [
      { kind: 'unreadable' },
      /^The vault's passphrase envelope on the server is not one this version of Mosaic can open/u,
    ],
    [{ kind: 'too-many-attempts', retryAfterSeconds: 42 }, /^Too many changes\. Wait 42 seconds and try again\./u],
    [{ kind: 'unavailable' }, /^The vault passphrase cannot be changed right now/u],
    [{ kind: 'no-server' }, /^This app has no server/u],
  ])('given the problem %o, when shown, then says it (AF-03 offline)', (problem, said) => {
    // Act
    show({ state: 'entering', problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toMatch(said);
    expect(screen.getByRole('alert').textContent).toMatch(/Nothing changed|no server/u);
  });

  it('given a device that holds no vault key, when shown, then says to unlock the vault on it first', async () => {
    // Arrange
    const { router } = show({ state: 'entering', problem: { kind: 'locked' } });

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Unlock the vault' }));

    // Assert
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
    expect([
      ...(screen.getByText(/^Mosaic cannot recover your vault for you/u).closest('p')?.classList ?? []),
    ]).toContain('vault-warning');
  });
});
