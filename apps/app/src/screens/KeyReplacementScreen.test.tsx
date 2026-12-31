import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { KeyReplacementState, KeyReplacementStatus } from '../stores/key-replacement-store';
import { KeyReplacementScreen } from './KeyReplacementScreen';
import { CHANGE_PASSPHRASE_PATH, KEY_REPLACEMENT_PATH } from './paths';

const VAULT_DUE: KeyReplacementStatus = {
  state: 'due',
  needsPassphrase: true,
  vaultKey: true,
  claim: null,
  problem: null,
};

function show(status: KeyReplacementStatus, account = true) {
  const actions = {
    check: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    start: vi.fn<(passphrase: string) => Promise<void>>(() => Promise.resolve()),
    confirmSaved: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    discard: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    resume: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    forget: vi.fn<() => void>(),
  };
  const store = createStore<KeyReplacementState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: KEY_REPLACEMENT_PATH, element: <KeyReplacementScreen store={store} account={account} /> },
      { path: CHANGE_PASSPHRASE_PATH, element: <h1>Change the vault passphrase</h1> },
    ],
    { initialEntries: [KEY_REPLACEMENT_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { router, ...actions };
}

describe('KeyReplacementScreen (UC-59)', () => {
  it('given the screen opened, when shown, then it reads the keys due', () => {
    // Act
    const { check } = show({ state: 'idle' });

    // Assert
    expect(check).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe('Reading the keys due…');
  });

  it('given the vault key due, when the User enters the passphrase, then the replacement starts with it (step 2)', async () => {
    // Arrange
    const { start } = show(VAULT_DUE);

    // Act
    await userEvent.type(screen.getByLabelText('Vault passphrase'), 'correct horse battery staple');
    await userEvent.click(screen.getByRole('button', { name: 'Replace the keys' }));

    // Assert
    expect(start).toHaveBeenCalledWith('correct horse battery staple');
    expect(screen.getByText(/it held the vault's keys/)).toBeTruthy();
  });

  it('given a wrong passphrase, when shown, then the field says so', () => {
    // Act
    show({ ...VAULT_DUE, problem: { kind: 'passphrase-wrong' } });

    // Assert
    expect(screen.getByText('This is not the vault passphrase. Nothing was replaced.')).toBeTruthy();
    expect(screen.getByLabelText('Vault passphrase').getAttribute('aria-invalid')).toBe('true');
  });

  it('given the new recovery key, when the User has not said they saved it, then nothing goes on (step 2, AF-03)', async () => {
    // Arrange
    const { confirmSaved, discard } = show({ state: 'saving-recovery-key', recoveryKey: 'ABCD-EFGH' });
    const replace = screen.getByRole('button', { name: 'Replace the keys' });

    // Act
    await userEvent.click(replace);
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));

    // Assert
    expect(screen.getByLabelText('Recovery key').textContent).toBe('ABCD-EFGH');
    expect((replace as HTMLButtonElement).disabled).toBe(true);
    expect(confirmSaved).not.toHaveBeenCalled();
    expect(discard).toHaveBeenCalledOnce();
  });

  it('given the new recovery key saved, when the User confirms, then the replacement runs', async () => {
    // Arrange
    const { confirmSaved } = show({ state: 'saving-recovery-key', recoveryKey: 'ABCD-EFGH' });

    // Act
    await userEvent.click(screen.getByRole('checkbox', { name: 'I saved the new recovery key somewhere safe' }));
    await userEvent.click(screen.getByRole('button', { name: 'Replace the keys' }));

    // Assert
    expect(confirmSaved).toHaveBeenCalledOnce();
  });

  it('given the items being re-encrypted, when shown, then it says n of m (step 4)', () => {
    // Act
    show({ state: 'replacing', progress: { step: 're-encrypting', done: 3, total: 7 } });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Re-encrypting: 3 of 7…');
  });

  it('given the replacement paused, when the User replaces now, then it resumes without the passphrase (AF-04)', async () => {
    // Arrange
    const { resume } = show({ ...VAULT_DUE, needsPassphrase: false, problem: { kind: 'paused' } });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Replace now' }));

    // Assert
    expect(resume).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').textContent).toContain('The key replacement paused');
    expect(screen.queryByLabelText('Vault passphrase')).toBeNull();
  });

  it('given keys due that need no passphrase, when shown, then replacing them is the one main action', () => {
    // Act
    show({ ...VAULT_DUE, needsPassphrase: false, problem: null });

    // Assert
    expect([...screen.getByRole('button', { name: 'Replace now' }).classList]).toEqual(['button-primary']);
    expect(document.querySelectorAll('.button-primary, button[type="submit"]')).toHaveLength(1);
  });

  it('given another device replacing the keys, when shown, then it names it (FR-VK-21)', () => {
    // Act
    show({ ...VAULT_DUE, needsPassphrase: false, problem: { kind: 'held', name: 'Phone' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(
      'Phone is replacing the keys now. This device takes the new keys when it is done.',
    );
  });

  it('given the vault key replaced, when shown, then it offers the passphrase change and reminds of the account password (FR-VK-22)', async () => {
    // Arrange
    const { router } = show({ state: 'replaced', vaultKey: true, elsewhere: false });
    const said = screen.getByRole('status').textContent;

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Change the vault passphrase' }));

    // Assert
    expect(said).toContain('The keys are replaced: the removed device cannot open what changes from now on.');
    expect(said).toContain('also change your account password');
    expect(router.state.location.pathname).toBe(CHANGE_PASSPHRASE_PATH);
  });

  it('given a vault in a folder, when the keys are replaced, then no account password is spoken of', () => {
    // Act
    show({ state: 'replaced', vaultKey: true, elsewhere: false }, false);

    // Assert
    expect(screen.getByRole('status').textContent).not.toContain('account password');
  });

  it('given nothing to show yet, when it says "Reading the keys due…", then it is a state line', () => {
    // Act
    show({ state: 'idle' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Reading the keys due…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given nothing to show, when it says "No keys are due to be replaced.", then it is a state line', () => {
    // Act
    show({ state: 'none' });

    // Assert
    const line = screen.getByText('No keys are due to be replaced.');
    expect(line.textContent).toBe('No keys are due to be replaced.');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then its steps have one rhythm', () => {
    // Act
    show({ state: 'none' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toContain(
      'screen-steps',
    );
  });
});
