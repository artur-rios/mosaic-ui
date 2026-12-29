import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { RegistrationForm, RegistrationState, RegistrationStatus } from '../stores/registration-store';
import { googleStore } from '../stores/testing/google-sign-in';
import { InvitationScreen, VAULT_SETUP_PATH } from './InvitationScreen';

function registrationStore(status: RegistrationStatus) {
  const check = vi.fn<(code: string | null) => Promise<void>>(() => Promise.resolve());
  const submit = vi.fn<(form: RegistrationForm) => Promise<void>>(() => Promise.resolve());
  const store = createStore<RegistrationState>()(() => ({ status, check, submit }));
  return { store, check, submit };
}

function show(status: RegistrationStatus, path = '/invitation?code=ABCD-EFGH-IJKL') {
  const parts = registrationStore(status);
  const router = createMemoryRouter(
    [
      { path: '/invitation', element: <InvitationScreen store={parts.store} /> },
      { path: VAULT_SETUP_PATH, element: <h1>Vault setup</h1> },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return { ...parts, router };
}

const FORM: RegistrationStatus = { state: 'form', submitting: false, fieldErrors: {}, problem: null };

describe('InvitationScreen', () => {
  it("given the invitation link, when opened, then checks the link's code", () => {
    // Act
    const { check } = show({ state: 'checking' });

    // Assert
    expect(check).toHaveBeenCalledWith('ABCD-EFGH-IJKL');
    expect(screen.getByRole('status').textContent).toBe('Checking your invitation…');
  });

  it('given a link without a code, when opened, then checks nothing as a code', () => {
    // Act
    const { check } = show({ state: 'checking' }, '/invitation');

    // Assert
    expect(check).toHaveBeenCalledWith(null);
  });

  it('given an unusable invitation, when shown, then says so and offers no form (AF-01)', () => {
    // Act
    show({ state: 'invitation-unusable' });

    // Assert
    expect(screen.getByRole('alert').textContent).toMatch(/^This invitation cannot be used/u);
    expect(screen.queryByRole('form', { name: 'Register' })).toBeNull();
  });

  it('given no server, when shown, then says there is no server to register with', () => {
    // Act
    show({ state: 'no-server' });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('This app has no server to register with.');
  });

  it('given the check failed, when shown, then says to try later and checks again on request (AF-04)', async () => {
    // Arrange
    const { check } = show({ state: 'check-failed', problem: { kind: 'unavailable' } });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('Your invitation cannot be checked right now. Try again later.');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('given too many checks, when shown, then asks to wait (AF-05)', () => {
    // Act
    show({ state: 'check-failed', problem: { kind: 'too-many-attempts', retryAfterSeconds: 42 } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('Too many attempts. Wait 42 seconds and try again.');
  });

  it('given a valid invitation, when shown, then offers the form with the privacy notice, not yet submittable (AF-06)', () => {
    // Act
    show(FORM);

    // Assert
    expect(screen.getByRole('form', { name: 'Register' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Privacy notice' })).toBeTruthy();
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create account' }).disabled).toBe(true);
  });

  it('given the form filled in and the notice accepted, when submitted, then registers with what was entered', async () => {
    // Arrange
    const { submit } = show(FORM);
    const user = userEvent.setup();

    // Act
    await user.type(screen.getByLabelText('Name'), 'Ada Lovelace');
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('checkbox', { name: 'I have read and accept the privacy notice' }));
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    // Assert
    expect(submit).toHaveBeenCalledWith({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'correct horse battery',
      privacyNoticeAccepted: true,
    });
  });

  it('given the notice not accepted, when the form is sent with Enter, then nothing is registered (AF-06)', async () => {
    // Arrange
    const { submit } = show(FORM);
    const user = userEvent.setup();

    // Act
    await user.type(screen.getByLabelText('Password'), 'correct horse battery{Enter}');

    // Assert
    expect(submit).not.toHaveBeenCalled();
  });

  it('given field errors, when shown, then each field says its own (AF-02)', () => {
    // Act
    show({
      ...FORM,
      fieldErrors: { name: 'Enter your name.', password: 'Your password needs at least 8 characters.' },
    });

    // Assert
    const name = screen.getByLabelText('Name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Enter your name.');
    expect(screen.getByText('Your password needs at least 8 characters.')).toBeTruthy();
    expect(screen.getByLabelText('Email').getAttribute('aria-invalid')).toBeNull();
  });

  it.each([
    [{ kind: 'already-registered' }, 'This email already has a Mosaic account. Sign in instead.'],
    [{ kind: 'unavailable' }, 'Registration is unavailable right now. Try again later.'],
    [{ kind: 'too-many-attempts', retryAfterSeconds: 30 }, 'Too many attempts. Wait 30 seconds and try again.'],
  ] as const)(
    'given the problem %o, when shown, then says it above the button (AF-03, AF-04, AF-05)',
    (problem, text) => {
      // Act
      show({ ...FORM, problem });

      // Assert
      expect(screen.getByRole('alert').textContent).toBe(text);
      expect(screen.getByRole('form', { name: 'Register' })).toBeTruthy();
    },
  );

  it('given a registration being sent, when shown, then the button says so and cannot be pressed again', () => {
    // Act
    show({ ...FORM, submitting: true });

    // Assert
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Creating your account…' }).disabled).toBe(true);
  });

  it('given a registered device, when shown, then goes on to creating the vault (UC-01 step 6)', async () => {
    // Act
    const { router } = show({ state: 'registered' });

    // Assert
    expect(await screen.findByRole('heading', { name: 'Vault setup' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(VAULT_SETUP_PATH);
  });
});

describe('InvitationScreen: registering with Google (UC-03)', () => {
  function showWithGoogle() {
    const parts = registrationStore(FORM);
    const google = googleStore({ state: 'idle', problem: null });
    const router = createMemoryRouter(
      [{ path: '/invitation', element: <InvitationScreen store={parts.store} google={google.store} /> }],
      { initialEntries: ['/invitation?code=ABCD-EFGH-IJKL'] },
    );
    render(<RouterProvider router={router} />);
    return google;
  }

  it('given the privacy notice not accepted, when shown, then Google cannot be chosen yet', () => {
    // Act
    showWithGoogle();

    // Assert
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toHaveProperty('disabled', true);
  });

  it("given the privacy notice accepted, when Google is chosen, then it starts with the invitation's code", async () => {
    // Arrange
    const { start } = showWithGoogle();
    const user = userEvent.setup();

    // Act
    await user.click(screen.getByRole('checkbox', { name: 'I have read and accept the privacy notice' }));
    await user.click(screen.getByRole('button', { name: 'Continue with Google' }));

    // Assert
    expect(start).toHaveBeenCalledWith({
      invitationCode: 'ABCD-EFGH-IJKL',
      returnTo: '/invitation?code=ABCD-EFGH-IJKL',
    });
  });

  it('given nothing to show yet, when it says "Checking your invitation…", then it is a state line', () => {
    // Act
    show({ state: 'checking' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Checking your invitation…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'invitation-unusable' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'invitation']),
    );
  });
});
