import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';

import type { GoogleSignInStatus } from '../stores/google-sign-in-store';
import { googleStore } from '../stores/testing/google-sign-in';
import { GoogleSignIn } from './GoogleSignIn';
import { SIGN_IN_PATH, UNLOCK_VAULT_PATH, VAULT_SETUP_PATH } from './paths';

function show(status: GoogleSignInStatus, disabled = false) {
  const parts = googleStore(status);
  const router = createMemoryRouter(
    [
      {
        path: SIGN_IN_PATH,
        element: <GoogleSignIn store={parts.store} invitationCode="ABCD" returnTo="/back" disabled={disabled} />,
      },
      { path: VAULT_SETUP_PATH, element: <h1>Vault setup</h1> },
      { path: UNLOCK_VAULT_PATH, element: <h1>Unlock</h1> },
    ],
    { initialEntries: [SIGN_IN_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { ...parts, router };
}

describe('GoogleSignIn', () => {
  it('given Google is not offered on this platform, when shown, then there is no Google choice', () => {
    // Act
    show({ state: 'unavailable' });

    // Assert
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
  });

  it('given Google is offered, when chosen, then the sign-in starts with the code and the route to come back to', async () => {
    // Arrange
    const { start } = show({ state: 'idle', problem: null });

    // Act
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue with Google' }));

    // Assert
    expect(start).toHaveBeenCalledWith({ invitationCode: 'ABCD', returnTo: '/back' });
  });

  it('given the choice is held back, when shown, then it cannot be chosen', () => {
    // Act
    show({ state: 'idle', problem: null }, true);

    // Assert
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toHaveProperty('disabled', true);
  });

  it.each([
    [{ kind: 'try-again' } as const, 'Google sign-in did not work. Try again.'],
    [{ kind: 'invite-only' } as const, 'Mosaic is invite-only for now. Use the link in your invitation to register.'],
    [{ kind: 'email-has-password' } as const, 'This email already has an account. Sign in with your password.'],
    [{ kind: 'email-unverified' } as const, "Verify your Google account's email address first, then try again."],
    [
      { kind: 'too-many-attempts', retryAfterSeconds: 30 } as const,
      'Too many attempts. Wait 30 seconds and try again.',
    ],
    [{ kind: 'unavailable' } as const, 'Signing in with Google is unavailable right now. Try again later.'],
  ])('given the problem %o, when shown, then says it and offers Google again', (problem, message) => {
    // Act
    show({ state: 'idle', problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  });

  it('given the person is with Google, when shown, then says the app is waiting and lets them cancel', async () => {
    // Arrange
    const { cancel } = show({ state: 'waiting' });

    // Act
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.getByRole('status').textContent).toMatch(/^Waiting for Google/u);
    expect(cancel).toHaveBeenCalled();
  });

  it('given the page is restored from the cache after going back from Google, when shown, then it stops waiting', () => {
    // Arrange
    const { cancel } = show({ state: 'waiting' });

    // Act
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });

    // Assert
    expect(cancel).toHaveBeenCalled();
  });

  it('given the token is with the server, when shown, then says it is signing in', () => {
    // Act
    show({ state: 'signing-in' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Signing in with Google…');
  });

  it.each([
    [false, 'Vault setup'],
    [true, 'Unlock'],
  ])('given signed in with hasVault %s, when shown, then goes on to %s', async (hasVault, heading) => {
    // Act
    show({ state: 'signed-in', hasVault });

    // Assert
    expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
  });
});
