import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { GoogleSignInState } from '../stores/google-sign-in-store';
import type { HomeState } from '../stores/home-store';
import type { PasswordResetState } from '../stores/password-reset-store';
import type { RegistrationState } from '../stores/registration-store';
import { createSessionStore } from '../stores/session-store';
import type { SignInState } from '../stores/sign-in-store';
import { createThemeStore } from '../stores/theme-store';
import { createUpdateStore } from '../stores/update-store';
import { App } from './App';
import { appRoutes } from './routes';

function renderApp(path: string, update = createUpdateStore(null), session = createSessionStore()) {
  const values = new Map<string, string>();
  const theme = createThemeStore({
    storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    systemPrefersDark: false,
  });
  const home = createStore<HomeState>()(() => ({
    server: { state: 'reachable', url: 'https://api.example.com', version: '1.0.0' },
    localData: { state: 'ready', schemaVersion: 1 },
    checkServer: () => Promise.resolve(),
    openLocalData: () => Promise.resolve(),
  }));
  const registration = createStore<RegistrationState>()(() => ({
    status: { state: 'invitation-unusable' },
    check: () => Promise.resolve(),
    submit: () => Promise.resolve(),
  }));
  const signIn = createStore<SignInState>()(() => ({
    status: { state: 'credentials', submitting: false, fieldErrors: {}, problem: null },
    submit: () => Promise.resolve(),
    verify: () => Promise.resolve(),
    resend: () => Promise.resolve(),
    restart: () => undefined,
  }));
  const googleSignIn = createStore<GoogleSignInState>()(() => ({
    status: { state: 'idle', problem: null },
    start: () => Promise.resolve(),
    complete: () => new Promise<string>(() => undefined),
    cancel: () => undefined,
  }));
  const form = { state: 'form', submitting: false, fieldErrors: {}, problem: null } as const;
  const passwordReset = createStore<PasswordResetState>()(() => ({
    recovery: form,
    reset: form,
    openRecovery: () => undefined,
    request: () => Promise.resolve(),
    openLink: () => undefined,
    submit: () => Promise.resolve(),
  }));
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(
    <App
      router={router}
      context={{
        version: '0.1.0',
        stores: { theme, home, update, registration, signIn, googleSignIn, passwordReset, session },
      }}
    />,
  );
  return { router, theme, session };
}

describe('App', () => {
  it('given the root path, when opened, then shows the home screen with the version', async () => {
    // Act
    renderApp('/');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Mosaic' })).toBeTruthy();
    expect(screen.getByText('Version 0.1.0')).toBeTruthy();
  });

  it('given the password-reset path, when opened, then shows the password-reset page', async () => {
    // Act
    renderApp('/reset-password?token=abc');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Reset your password' })).toBeTruthy();
  });

  it('given the password-reset path, when opened, then asks for the new password', async () => {
    // Act
    renderApp('/reset-password?token=abc');

    // Assert
    expect(await screen.findByRole('form', { name: 'Choose a new password' })).toBeTruthy();
  });

  it('given the forgotten-password path, when opened, then asks for the email to send a link to', async () => {
    // Act
    renderApp('/forgot-password');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Forgot your password?' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Ask for a reset link' })).toBeTruthy();
  });

  it('given the invitation path, when opened, then shows the invitation page', async () => {
    // Act
    renderApp('/invitation?code=ABC');

    // Assert
    expect(await screen.findByRole('heading', { name: 'You are invited to Mosaic' })).toBeTruthy();
  });

  it("given Google's redirect back, when opened, then says it is signing in with Google", async () => {
    // Act
    renderApp('/sign-in/google#state=s&id_token=t');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Signing in with Google' })).toBeTruthy();
  });

  it('given the sign-in path and a Google client, when opened, then offers Google beside the password', async () => {
    // Act
    renderApp('/sign-in');

    // Assert
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  });

  it('given the vault setup path, when opened, then says the account is ready', async () => {
    // Act
    renderApp('/vault/new');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Your account is ready' })).toBeTruthy();
  });

  it('given the sign-in path, when opened, then asks for the email and the password', async () => {
    // Act
    renderApp('/sign-in');

    // Assert
    expect(await screen.findByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Sign in' })).toBeTruthy();
  });

  it('given the vault unlock path, when opened, then says the device is signed in', async () => {
    // Act
    renderApp('/vault/unlock');

    // Assert
    expect(await screen.findByRole('heading', { name: 'You are signed in' })).toBeTruthy();
  });

  it('given any screen, when the shell is shown, then it links to signing in', async () => {
    // Arrange
    const { router } = renderApp('/');

    // Act
    await userEvent.click(await screen.findByRole('link', { name: 'Sign in' }));

    // Assert
    expect(router.state.location.pathname).toBe('/sign-in');
  });

  it('given an unknown path, when opened, then says the page does not exist and links home', async () => {
    // Act
    renderApp('/nowhere');

    // Assert
    expect(await screen.findByRole('heading', { name: 'This page does not exist' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to the home screen' }).getAttribute('href')).toBe('/');
  });

  it('given the app, when the dark theme is chosen, then the document turns dark', async () => {
    // Arrange
    const { theme } = renderApp('/');

    // Act
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Theme' }), 'dark');

    // Assert
    expect(theme.getState().theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('given a newer release found, when a screen opens, then the shell offers it', async () => {
    // Arrange
    const update = createUpdateStore({
      check: () => Promise.resolve({ version: '2.0.0', downloadAndInstall: () => Promise.resolve() }),
    });
    await update.getState().check();

    // Act
    renderApp('/invitation?code=ABC', update);

    // Assert
    expect(await screen.findByRole('button', { name: 'Install' })).toBeDefined();
    expect(screen.getByText('Mosaic 2.0.0 is available.')).toBeDefined();
  });

  it('given the session ended under a signed-in screen, when the app is told, then it says so and goes to the sign-in screen (UC-05 AF-01)', async () => {
    // Arrange
    const session = createSessionStore();
    const { router } = renderApp('/vault/unlock', createUpdateStore(null), session);

    // Act
    act(() => {
      session.getState().end();
    });

    // Assert
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "This device's session has ended. Sign in again.",
    );
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(screen.getByRole('heading', { name: 'Sign in to Mosaic' })).toBeTruthy();
  });

  it('given the session resumed, when the device signs in again, then nothing is asked any more', async () => {
    // Arrange
    const session = createSessionStore();
    session.getState().end();
    renderApp('/sign-in', createUpdateStore(null), session);
    await screen.findByText("This device's session has ended. Sign in again.");

    // Act
    act(() => {
      session.getState().resume();
    });

    // Assert
    expect(screen.queryByText("This device's session has ended. Sign in again.")).toBeNull();
  });
});
