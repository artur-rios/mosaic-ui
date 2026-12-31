import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { CodeAnswer, Credentials, SignInState, SignInStatus } from '../stores/sign-in-store';
import { googleStore } from '../stores/testing/google-sign-in';
import { VAULT_SETUP_PATH } from './InvitationScreen';
import { FORGOT_PASSWORD_PATH, PAIR_DEVICE_PATH, PRICES_PATH } from './paths';
import { SIGN_IN_PATH, SignInScreen, UNLOCK_VAULT_PATH } from './SignInScreen';

function signInStore(status: SignInStatus) {
  const submit = vi.fn<(credentials: Credentials) => Promise<void>>(() => Promise.resolve());
  const verify = vi.fn<(answer: CodeAnswer) => Promise<void>>(() => Promise.resolve());
  const resend = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const restart = vi.fn<() => void>();
  const store = createStore<SignInState>()(() => ({ status, submit, verify, resend, restart }));
  return { store, submit, verify, resend, restart };
}

function show(status: SignInStatus) {
  const parts = signInStore(status);
  const router = createMemoryRouter(
    [
      { path: SIGN_IN_PATH, element: <SignInScreen store={parts.store} /> },
      { path: VAULT_SETUP_PATH, element: <h1>Vault setup</h1> },
      { path: UNLOCK_VAULT_PATH, element: <h1>Unlock</h1> },
      { path: PRICES_PATH, element: <h1>Prices</h1> },
    ],
    { initialEntries: [SIGN_IN_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { ...parts, router };
}

const CREDENTIALS: SignInStatus = { state: 'credentials', submitting: false, fieldErrors: {}, problem: null };

const CHALLENGE: SignInStatus = {
  state: 'challenge',
  methods: ['App', 'Email'],
  submitting: false,
  fieldErrors: {},
  problem: null,
  codeResent: false,
};

describe('SignInScreen: the credentials', () => {
  it('given the sign-in screen, when the prices are chosen, then the app shows the public prices page (UC-71)', async () => {
    // Arrange
    const { router } = show(CREDENTIALS);
    const links = within(screen.getByRole('navigation', { name: 'Public pages' }));

    // Act
    await userEvent.click(links.getByRole('link', { name: 'Prices' }));

    // Assert
    expect(router.state.location.pathname).toBe(PRICES_PATH);
    expect(links.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/features',
      '/prices',
      '/terms',
      '/refund-policy',
      '/privacy',
    ]);
  });

  it('given a server, when opened, then asks for the email and the password, hidden', () => {
    // Act
    show(CREDENTIALS);

    // Assert
    expect(screen.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByLabelText('Password').getAttribute('type')).toBe('password');
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('current-password');
  });

  it('given the form filled in, when submitted, then signs in with what was entered (step 1)', async () => {
    // Arrange
    const { submit } = show(CREDENTIALS);
    const user = userEvent.setup();

    // Act
    await user.type(screen.getByLabelText('Email'), 'ada@example.com');
    await user.type(screen.getByLabelText('Password'), 'an old password{Enter}');

    // Assert
    expect(submit).toHaveBeenCalledWith({ email: 'ada@example.com', password: 'an old password' });
  });

  it('given no server, when opened, then says there is no server to sign in to', () => {
    // Act
    show({ state: 'no-server' });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('This app has no server to sign in to.');
    expect(screen.queryByRole('form', { name: 'Sign in' })).toBeNull();
  });

  it.each([
    [{ kind: 'credentials-wrong' }, 'The email or password is wrong.'],
    [{ kind: 'challenge-expired' }, 'This sign-in has expired. Sign in again.'],
    [{ kind: 'too-many-attempts', retryAfterSeconds: 30 }, 'Too many attempts. Wait 30 seconds and try again.'],
    [{ kind: 'unavailable' }, 'Sign-in is unavailable right now. Try again later.'],
  ] as const)('given the problem %o, when shown, then says it with the form (AF-02 to AF-07)', (problem, text) => {
    // Act
    show({ ...CREDENTIALS, problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeTruthy();
  });

  it('given field errors, when shown, then each field says its own', () => {
    // Act
    show({ ...CREDENTIALS, fieldErrors: { email: 'Enter a valid email address.' } });

    // Assert
    const email = screen.getByLabelText('Email');
    expect(email.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(email.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Enter a valid email address.',
    );
  });

  it('given a forgotten password, when shown, then links to asking for a reset link (UC-04)', () => {
    // Act
    show(CREDENTIALS);

    // Assert
    expect(screen.getByRole('link', { name: 'Forgot your password?' }).getAttribute('href')).toBe(FORGOT_PASSWORD_PATH);
  });

  it('given a new device, when shown, then links to pairing it from another device instead (UC-11)', () => {
    // Act
    show(CREDENTIALS);

    // Assert
    expect(screen.getByRole('link', { name: 'Pair with another device' }).getAttribute('href')).toBe(PAIR_DEVICE_PATH);
  });

  it('given the two-factor challenge, when shown, then offers no password reset', () => {
    // Act
    show(CHALLENGE);

    // Assert
    expect(screen.queryByRole('link', { name: 'Forgot your password?' })).toBeNull();
  });

  it('given a sign-in under way, when shown, then the button says so and cannot be pressed again', () => {
    // Act
    show({ ...CREDENTIALS, submitting: true });

    // Assert
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Signing in…' }).disabled).toBe(true);
  });
});

describe('SignInScreen: the two-factor challenge (AF-01)', () => {
  it('given a challenge, when shown, then asks for the code and offers a new email code', () => {
    // Act
    show(CHALLENGE);

    // Assert
    expect(screen.getByRole('form', { name: 'Two-factor code' })).toBeTruthy();
    expect(screen.getByLabelText('Code').getAttribute('autocomplete')).toBe('one-time-code');
    expect(screen.getByRole('button', { name: 'Email me a new code' })).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'Sign in' })).toBeNull();
  });

  it('given a challenge by the app only, when shown, then offers no email code', () => {
    // Act
    show({ ...CHALLENGE, methods: ['App'] });

    // Assert
    expect(screen.queryByRole('button', { name: 'Email me a new code' })).toBeNull();
  });

  it('given a code, when submitted, then answers the challenge with it', async () => {
    // Arrange
    const { verify } = show(CHALLENGE);
    const user = userEvent.setup();

    // Act
    await user.type(screen.getByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    // Assert
    expect(verify).toHaveBeenCalledWith({ code: '123456', recovery: false });
  });

  it('given a recovery code, when submitted, then answers the challenge with it as a recovery code', async () => {
    // Arrange
    const { verify } = show(CHALLENGE);
    const user = userEvent.setup();

    // Act
    await user.click(screen.getByRole('checkbox', { name: 'Use a recovery code' }));
    await user.type(screen.getByLabelText('Recovery code'), 'ABCD-EFGH{Enter}');

    // Assert
    expect(verify).toHaveBeenCalledWith({ code: 'ABCD-EFGH', recovery: true });
  });

  it('given a new code asked for, when pressed, then asks and says one may be on its way', async () => {
    // Arrange
    const { resend } = show({ ...CHALLENGE, codeResent: true });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Email me a new code' }));

    // Assert
    expect(resend).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toBe(
      'If this sign-in is still waiting for a code, a new one is on its way to your email.',
    );
  });

  it('given the challenge, when started over, then returns to the credentials', async () => {
    // Arrange
    const { restart } = show(CHALLENGE);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Start over' }));

    // Assert
    expect(restart).toHaveBeenCalledOnce();
  });

  it.each([
    [{ kind: 'code-wrong' }, 'The code is wrong or was already used.'],
    [{ kind: 'too-many-attempts', retryAfterSeconds: 9 }, 'Too many attempts. Wait 9 seconds and try again.'],
  ] as const)('given the problem %o, when shown, then says it at the challenge (AF-05, AF-07)', (problem, text) => {
    // Act
    show({ ...CHALLENGE, problem });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(text);
  });

  it('given no code, when shown, then the field says so', () => {
    // Act
    show({ ...CHALLENGE, fieldErrors: { code: 'Enter the code, or one of your recovery codes.' } });

    // Assert
    expect(screen.getByLabelText('Code').getAttribute('aria-invalid')).toBe('true');
  });
});

describe('SignInScreen: signed in (step 4)', () => {
  it('given an account without a vault, when signed in, then goes on to creating it', async () => {
    // Act
    const { router } = show({ state: 'signed-in', hasVault: false });

    // Assert
    expect(await screen.findByRole('heading', { name: 'Vault setup' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(VAULT_SETUP_PATH);
  });

  it('given an account with a vault, when signed in, then goes on to unlocking it', async () => {
    // Act
    const { router } = show({ state: 'signed-in', hasVault: true });

    // Assert
    expect(await screen.findByRole('heading', { name: 'Unlock' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(UNLOCK_VAULT_PATH);
  });
});

describe('SignInScreen: Google (UC-03)', () => {
  function showWithGoogle(status: SignInStatus) {
    const parts = signInStore(status);
    const google = googleStore({ state: 'idle', problem: null });
    const router = createMemoryRouter(
      [{ path: SIGN_IN_PATH, element: <SignInScreen store={parts.store} google={google.store} /> }],
      { initialEntries: [SIGN_IN_PATH] },
    );
    render(<RouterProvider router={router} />);
    return { ...google, submit: parts.submit };
  }

  it('given Google is offered, when chosen, then it starts without a code and comes back to the sign-in screen', async () => {
    // Arrange
    const { start } = showWithGoogle(CREDENTIALS);

    // Act
    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue with Google' }));

    // Assert
    expect(start).toHaveBeenCalledWith({ invitationCode: null, returnTo: SIGN_IN_PATH });
  });

  it("given signing in as the server's owner chosen, when submitted, then it says so and Google is not offered (UC-77)", async () => {
    // Arrange
    const { submit } = showWithGoogle(CREDENTIALS);
    const user = userEvent.setup();

    // Act
    await user.click(screen.getByRole('checkbox', { name: "Sign in as the server's owner" }));
    await user.type(screen.getByLabelText('Email'), 'owner@example.com');
    await user.type(screen.getByLabelText('Password'), 'the owner password{Enter}');

    // Assert
    expect(submit).toHaveBeenCalledWith({ email: 'owner@example.com', password: 'the owner password', owner: true });
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
  });

  it("given the password's two-factor challenge, when shown, then Google is not offered beside it", () => {
    // Act
    showWithGoogle(CHALLENGE);

    // Assert
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).toBeNull();
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'no-server' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'sign-in']),
    );
  });
});
