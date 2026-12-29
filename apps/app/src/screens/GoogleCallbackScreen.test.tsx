import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';

import type { GoogleSignInStatus } from '../stores/google-sign-in-store';
import { GOOGLE_CALLBACK_PATH, GoogleCallbackScreen } from './GoogleCallbackScreen';
import { googleStore } from '../stores/testing/google-sign-in';
import { SIGN_IN_PATH, VAULT_SETUP_PATH } from './paths';

function show(status: GoogleSignInStatus, returnTo = SIGN_IN_PATH) {
  const parts = googleStore(status, returnTo);
  const router = createMemoryRouter(
    [
      { path: GOOGLE_CALLBACK_PATH, element: <GoogleCallbackScreen store={parts.store} /> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
      { path: '/invitation', element: <h1>Invitation</h1> },
      { path: VAULT_SETUP_PATH, element: <h1>Vault setup</h1> },
    ],
    { initialEntries: [`${GOOGLE_CALLBACK_PATH}#state=s&id_token=google.id.token`] },
  );
  render(<RouterProvider router={router} />);
  return { ...parts, router };
}

describe('GoogleCallbackScreen', () => {
  it("given Google's redirect back, when opened, then completes the sign-in with the fragment once and drops it from the address", async () => {
    // Act
    const { complete, router } = show({ state: 'signing-in' });

    // Assert
    expect(screen.getByRole('heading', { name: 'Signing in with Google' })).toBeTruthy();
    await screen.findByRole('heading', { name: 'Sign in' });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith('#state=s&id_token=google.id.token');
    expect(router.state.location.hash).toBe('');
  });

  it('given the sign-in did not complete, when done, then goes back to where it began', async () => {
    // Act
    const { router } = show({ state: 'idle', problem: { kind: 'invite-only' } }, '/invitation?code=ABCD');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Invitation' })).toBeTruthy();
    expect(router.state.location.search).toBe('?code=ABCD');
  });

  it('given the device signs in, when done, then goes on to the vault', async () => {
    // Arrange
    const parts = googleStore({ state: 'signing-in' });
    parts.complete.mockImplementation(() => {
      parts.store.setState({ status: { state: 'signed-in', hasVault: false } });
      return Promise.resolve(SIGN_IN_PATH);
    });
    const router = createMemoryRouter(
      [
        { path: GOOGLE_CALLBACK_PATH, element: <GoogleCallbackScreen store={parts.store} /> },
        { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
        { path: VAULT_SETUP_PATH, element: <h1>Vault setup</h1> },
      ],
      { initialEntries: [`${GOOGLE_CALLBACK_PATH}#state=s&id_token=google.id.token`] },
    );

    // Act
    render(<RouterProvider router={router} />);

    // Assert
    expect(await screen.findByRole('heading', { name: 'Vault setup' })).toBeTruthy();
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'signing-in' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'google-callback']),
    );
  });
});
