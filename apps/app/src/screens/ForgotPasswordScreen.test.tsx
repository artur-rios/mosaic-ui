import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { PasswordResetState, RecoveryStatus } from '../stores/password-reset-store';
import { FORGOT_PASSWORD_PATH, ForgotPasswordScreen } from './ForgotPasswordScreen';
import { SIGN_IN_PATH } from './paths';

function show(recovery: RecoveryStatus) {
  const request = vi.fn<(email: string, options?: { owner?: boolean }) => Promise<void>>(() => Promise.resolve());
  const openRecovery = vi.fn<() => void>();
  const store = createStore<PasswordResetState>()(() => ({
    recovery,
    reset: { state: 'no-server' },
    openRecovery,
    request,
    openLink: vi.fn(),
    submit: vi.fn(() => Promise.resolve()),
  }));
  const router = createMemoryRouter(
    [
      { path: FORGOT_PASSWORD_PATH, element: <ForgotPasswordScreen store={store} /> },
      { path: SIGN_IN_PATH, element: <h1>Sign in</h1> },
    ],
    { initialEntries: [FORGOT_PASSWORD_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, request, openRecovery, router };
}

const FORM: RecoveryStatus = { state: 'form', submitting: false, fieldErrors: {}, problem: null };

describe('ForgotPasswordScreen (UC-04 steps 1–2)', () => {
  it('given a server, when opened, then shows the email form afresh', () => {
    // Act
    const { openRecovery } = show(FORM);

    // Assert
    expect(screen.getByRole('heading', { name: 'Forgot your password?' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Ask for a reset link' })).toBeTruthy();
    expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('email');
    expect(openRecovery).toHaveBeenCalledOnce();
  });

  it('given an email, when submitted, then asks for a link with it', async () => {
    // Arrange
    const { request } = show(FORM);
    const user = userEvent.setup();

    // Act
    await user.type(screen.getByLabelText('Email'), 'ada@example.com{Enter}');

    // Assert
    expect(request).toHaveBeenCalledWith('ada@example.com');
  });

  it("given the server's owner chosen, when submitted, then asks for the owner's link (UC-77)", async () => {
    // Arrange
    const { request } = show(FORM);
    const user = userEvent.setup();

    // Act
    await user.click(screen.getByRole('checkbox', { name: "I am the server's owner" }));
    await user.type(screen.getByLabelText('Email'), 'owner@example.com{Enter}');

    // Assert
    expect(request).toHaveBeenCalledWith('owner@example.com', { owner: true });
  });

  it("given the owner's request answered, when shown, then says Heimdall emails a link to its own page", () => {
    // Act
    show({ state: 'requested', owner: true });

    // Assert
    expect(screen.getByRole('status').textContent).toBe(
      "If this is the owner's email, Heimdall is emailing a link to its own page: set the new password there. The vault passphrase does not change.",
    );
  });

  it('given the request answered, when shown, then says a link may be on its way, whoever the address belongs to', () => {
    // Act
    show({ state: 'requested' });

    // Assert
    expect(screen.getByRole('status').textContent).toBe(
      'If this email has a Mosaic account, a link to reset its password is on its way. Open it to choose a new password.',
    );
    expect(screen.queryByRole('form', { name: 'Ask for a reset link' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to sign in' }).getAttribute('href')).toBe(SIGN_IN_PATH);
  });

  it.each([
    [{ kind: 'too-many-attempts', retryAfterSeconds: 30 }, 'Too many attempts. Wait 30 seconds and try again.'],
    [{ kind: 'unavailable' }, 'Password reset is unavailable right now. Try again later.'],
  ] as const)('given the problem %o, when shown, then says it with the form (AF-03, AF-04)', (problem, text) => {
    // Act
    show({ ...FORM, problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(screen.getByRole('form', { name: 'Ask for a reset link' })).toBeTruthy();
  });

  it('given the email refused, when shown, then the field says why', () => {
    // Act
    show({ ...FORM, fieldErrors: { email: 'Enter a valid email address.' } });

    // Assert
    const email = screen.getByLabelText('Email');
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(email.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Enter a valid email address.',
    );
  });

  it('given a request under way, when shown, then the button says so and cannot be pressed again', () => {
    // Act
    show({ ...FORM, submitting: true });

    // Assert
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sending…' }).disabled).toBe(true);
  });

  it('given no server, when opened, then says there is no server to ask', () => {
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
      expect.arrayContaining(['screen-steps', 'forgot-password']),
    );
  });
});
