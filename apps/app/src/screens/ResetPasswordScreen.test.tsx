import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { PasswordResetState, ResetStatus } from '../stores/password-reset-store';
import { FORGOT_PASSWORD_PATH, SIGN_IN_PATH } from './paths';
import { RESET_PASSWORD_PATH, ResetPasswordScreen } from './ResetPasswordScreen';

function show(reset: ResetStatus, entry = `${RESET_PASSWORD_PATH}?token=the-token`) {
  const submit = vi.fn<(newPassword: string) => Promise<void>>(() => Promise.resolve());
  const openLink = vi.fn<(token: string | null) => void>();
  const store = createStore<PasswordResetState>()(() => ({
    recovery: { state: 'no-server' },
    reset,
    openRecovery: vi.fn(),
    request: vi.fn(() => Promise.resolve()),
    openLink,
    submit,
  }));
  const router = createMemoryRouter(
    [
      { path: RESET_PASSWORD_PATH, element: <ResetPasswordScreen store={store} /> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
      { path: FORGOT_PASSWORD_PATH, element: <h1>Forgot</h1> },
    ],
    { initialEntries: [entry] },
  );
  render(<RouterProvider router={router} />);
  return { store, submit, openLink, router };
}

const FORM: ResetStatus = { state: 'form', submitting: false, fieldErrors: {}, problem: null };

describe('ResetPasswordScreen (UC-04 steps 3–5)', () => {
  it("given the email's link, when opened, then opens it with its token and asks for a new password, hidden", () => {
    // Act
    const { openLink } = show(FORM);

    // Assert
    expect(openLink).toHaveBeenCalledWith('the-token');
    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Choose a new password' })).toBeTruthy();
    const password = screen.getByLabelText('New password');
    expect(password.getAttribute('type')).toBe('password');
    expect(password.getAttribute('autocomplete')).toBe('new-password');
  });

  it('given a link without a token, when opened, then opens it without one', () => {
    // Act
    const { openLink } = show({ state: 'link-unusable' }, RESET_PASSWORD_PATH);

    // Assert
    expect(openLink).toHaveBeenCalledWith(null);
  });

  it('given a new password, when submitted, then sets it (step 4)', async () => {
    // Arrange
    const { submit } = show(FORM);
    const user = userEvent.setup();

    // Act
    await user.type(screen.getByLabelText('New password'), 'a brand new password{Enter}');

    // Assert
    expect(submit).toHaveBeenCalledWith('a brand new password');
  });

  it('given the password changed, when shown, then says the vault passphrase did not and offers to sign in (step 5)', async () => {
    // Arrange
    const { router } = show({ state: 'changed' });

    // Act
    const status = screen.getByRole('status').textContent;
    await userEvent.click(screen.getByRole('link', { name: 'Sign in with your new password' }));

    // Assert
    expect(status).toBe(
      'Your password has changed. Your vault passphrase has not: unlock your vault with it as before.',
    );
    expect(router.state.location.pathname).toBe(SIGN_IN_PATH);
  });

  it('given a link that no longer works, when shown, then says so and offers to ask for another (AF-01)', async () => {
    // Arrange
    const { router } = show({ state: 'link-unusable' });

    // Act
    const alert = screen.getByRole('alert').textContent;
    await userEvent.click(screen.getByRole('link', { name: 'Ask for a new link' }));

    // Assert
    expect(alert).toBe('This link no longer works: it may have expired or been used already.');
    expect(router.state.location.pathname).toBe(FORGOT_PASSWORD_PATH);
  });

  it('given the new password refused, when shown, then the field says why (AF-02)', () => {
    // Act
    show({ ...FORM, fieldErrors: { password: 'Your password needs at least 8 characters.' } });

    // Assert
    const password = screen.getByLabelText('New password');
    expect(password.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(password.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Your password needs at least 8 characters.',
    );
  });

  it.each([
    [{ kind: 'too-many-attempts', retryAfterSeconds: 12 }, 'Too many attempts. Wait 12 seconds and try again.'],
    [{ kind: 'unavailable' }, 'Password reset is unavailable right now. Try again later.'],
  ] as const)('given the problem %o, when shown, then says it with the form (AF-03, AF-04)', (problem, text) => {
    // Act
    show({ ...FORM, problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(screen.getByRole('form', { name: 'Choose a new password' })).toBeTruthy();
  });

  it('given the password being set, when shown, then the button says so and cannot be pressed again', () => {
    // Act
    show({ ...FORM, submitting: true });

    // Assert
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Setting the password…' }).disabled).toBe(true);
  });

  it('given no server, when opened, then says there is no server to reset a password with', () => {
    // Act
    show({ state: 'no-server' });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('This app has no server to reset a password with.');
    expect(screen.queryByRole('form')).toBeNull();
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show(FORM);

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'reset-password']),
    );
  });
});
