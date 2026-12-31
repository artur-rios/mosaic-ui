import { SERVER_MESSAGES } from '@mosaic/core';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { CloseAccountProblem, CloseAccountState, CloseAccountStatus } from '../stores/close-account-store';
import { CloseAccountScreen } from './CloseAccountScreen';
import { ACCOUNT_PATH, CLOSE_ACCOUNT_PATH, SIGN_IN_PATH } from './paths';

/** The screen over a store fixed at `status`, its actions recorded. */
function show(status: CloseAccountStatus, googleOffered = false) {
  const actions = {
    ask: vi.fn<(method: 'password' | 'google') => void>(),
    cancel: vi.fn<() => void>(),
    closeWithPassword: vi.fn<(password: string) => Promise<void>>(() => Promise.resolve()),
    answerChallenge: vi.fn<(typed: string) => Promise<void>>(() => Promise.resolve()),
    closeWithGoogle: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    completeGoogle: vi.fn(() => Promise.resolve()),
    dismiss: vi.fn<() => void>(),
  };
  const store = createStore<CloseAccountState>()(() => ({ status, googleOffered, ...actions }));
  const router = createMemoryRouter(
    [
      { path: CLOSE_ACCOUNT_PATH, element: <CloseAccountScreen store={store} /> },
      { path: ACCOUNT_PATH, element: <h1>Your account</h1> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
    ],
    { initialEntries: [CLOSE_ACCOUNT_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

describe('CloseAccountScreen', () => {
  it('given the closure opens, when shown, then it explains what is deleted and what stays on the devices (step 1)', () => {
    // Act
    show({ state: 'idle', problem: null });

    // Assert
    expect(screen.getByRole('heading', { name: 'Close the account' })).toBeTruthy();
    expect(screen.getByText(/deletes everything Mosaic's server keeps for it/u)).toBeTruthy();
    expect(screen.getByText(/the vault folders on your devices, as plain files/u)).toBeTruthy();
    expect(screen.getByText('This cannot be undone.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('given the password typed, when the User asks to close, then the app asks to confirm and sends nothing yet (step 2)', async () => {
    // Arrange
    const { ask, closeWithPassword } = show({ state: 'idle', problem: null });
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Close the account' }));

    // Assert
    expect(ask).toHaveBeenCalledExactlyOnceWith('password');
    expect(closeWithPassword).not.toHaveBeenCalled();
  });

  it('given no password, when shown, then closing with a password cannot be asked for', () => {
    // Act
    show({ state: 'idle', problem: null });

    // Assert
    expect(screen.getByRole('button', { name: 'Close the account' })).toHaveProperty('disabled', true);
  });

  it('given the confirmation, when the User confirms, then the typed password is sent once (steps 2-3)', async () => {
    // Arrange
    const { store, closeWithPassword } = show({ state: 'idle', problem: null });
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery');
    store.setState({ status: { state: 'confirming', method: 'password' } });

    const dialog = await screen.findByRole('alertdialog', { name: 'Close the account for good?' });

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close the account' }));

    // Assert
    expect(closeWithPassword).toHaveBeenCalledExactlyOnceWith('correct horse battery');
  });

  it('given the confirmation, when the User cancels, then nothing is sent (AF-02)', async () => {
    // Arrange
    const { cancel, closeWithPassword } = show({ state: 'confirming', method: 'password' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(cancel).toHaveBeenCalledOnce();
    expect(closeWithPassword).not.toHaveBeenCalled();
  });

  it('given the closure, when the User keeps the account, then nothing is sent and the account screen shows (AF-02)', async () => {
    // Arrange
    const { router, cancel, closeWithPassword } = show({ state: 'idle', problem: null });

    // Act
    await userEvent.click(screen.getByRole('link', { name: 'Keep the account' }));

    // Assert
    expect(router.state.location.pathname).toBe(ACCOUNT_PATH);
    expect(cancel).toHaveBeenCalledOnce();
    expect(closeWithPassword).not.toHaveBeenCalled();
  });

  it('given Google is offered, when the User confirms with Google, then Google is asked after the confirmation', async () => {
    // Arrange
    const { store, ask, closeWithGoogle } = show({ state: 'idle', problem: null }, true);
    await userEvent.click(screen.getByRole('button', { name: 'Confirm with Google and close the account' }));
    store.setState({ status: { state: 'confirming', method: 'google' } });

    const dialog = await screen.findByRole('alertdialog');

    // Act
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close the account' }));

    // Assert
    expect(ask).toHaveBeenCalledExactlyOnceWith('google');
    expect(closeWithGoogle).toHaveBeenCalledOnce();
  });

  it('given Google is not offered, when shown, then only the password confirms', () => {
    // Act
    show({ state: 'idle', problem: null });

    // Assert
    expect(screen.queryByRole('button', { name: /Google/u })).toBeNull();
  });

  it('given a challenge, when the code is typed, then it answers it', async () => {
    // Arrange
    const { answerChallenge } = show({ state: 'challenge', methods: ['App', 'Email'], problem: null });
    expect(screen.getByText(/your authenticator app or your email/u)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Code'), '246810');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Close the account' }));

    // Assert
    expect(answerChallenge).toHaveBeenCalledExactlyOnceWith('246810');
  });

  it.each<[string, CloseAccountProblem, string]>([
    [
      'a wrong password (AF-01)',
      { kind: 'reauthentication', reason: 'password-wrong', message: SERVER_MESSAGES.closePasswordWrong },
      'The password is wrong. Nothing was deleted.',
    ],
    [
      'the identity of someone else (AF-01)',
      { kind: 'reauthentication', reason: 'wrong-identity', message: SERVER_MESSAGES.closeWrongIdentity },
      'That is not the identity this account belongs to. Nothing was deleted.',
    ],
    [
      'Heimdall unavailable (AF-03)',
      { kind: 'unavailable' },
      'The account cannot be closed right now. Nothing was deleted. Try again later.',
    ],
    [
      'the device offline (AF-04)',
      { kind: 'offline' },
      'Closing the account needs a connection to the server, and this device cannot reach it. Nothing was deleted.',
    ],
    ['an agent device', { kind: 'agent-device' }, 'An agent device cannot close the account. Use a full device.'],
    [
      'too many attempts',
      { kind: 'too-many-attempts', retryAfterSeconds: 30 },
      'Too many attempts. Wait 30 seconds and try again. Nothing was deleted.',
    ],
    [
      'an email not known yet',
      { kind: 'email-unknown' },
      "Mosaic does not know this account's email yet. Sign in again, then close the account. Nothing was deleted.",
    ],
    ['no session', { kind: 'not-signed-in' }, 'This device is not signed in. Sign in to close the account.'],
    ['no server', { kind: 'no-server' }, 'This app has no server to close the account on.'],
  ])('given %s, when shown, then it says why nothing was deleted', (_, problem, message) => {
    // Act
    show({ state: 'idle', problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(message);
  });

  it('given the account is closing, when shown, then it says so and cannot be asked again', () => {
    // Act
    show({ state: 'closing' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Closing the account…');
    expect(screen.getByRole('button', { name: 'Close the account' })).toHaveProperty('disabled', true);
  });

  it('given the account is closed, when shown, then the device shows the sign-in screen (step 5)', async () => {
    // Act
    const { router } = show({ state: 'closed' });

    // Assert
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(SIGN_IN_PATH);
  });

  it('given the close account screen, when closing the account is offered, then it carries the destructive look', () => {
    // Act
    show({ state: 'confirming', method: 'password' });

    // Assert
    const dialog = within(screen.getByRole('alertdialog', { name: 'Close the account for good?' }));
    expect([...dialog.getByRole('button', { name: 'Close the account' }).classList]).toContain('button-danger');
  });

  it('given the close account screen, when closing the account with a code is offered, then it carries the destructive look', () => {
    // Act
    show({ state: 'challenge', methods: ['App'], problem: null });

    // Assert
    expect([...screen.getByRole('button', { name: 'Close the account' }).classList]).toContain('button-danger');
  });

  it('given the close account screen, when the question is only opened by its button, then that button has no destructive look', () => {
    // Act
    show({ state: 'idle', problem: null });

    // Assert
    expect([...screen.getByRole('button', { name: 'Close the account' }).classList]).not.toContain('button-danger');
  });

  it('given the screen, when shown, then its steps have one rhythm', () => {
    // Act
    show({ state: 'idle', problem: null });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toContain(
      'screen-steps',
    );
  });
});
