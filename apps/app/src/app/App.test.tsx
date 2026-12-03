import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { HomeState } from '../stores/home-store';
import { createThemeStore } from '../stores/theme-store';
import { App } from './App';
import { appRoutes } from './routes';

function renderApp(path: string) {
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
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  render(<App router={router} context={{ version: '0.1.0', stores: { theme, home } }} />);
  return { router, theme };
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

  it('given the invitation path, when opened, then shows the invitation page', async () => {
    // Act
    renderApp('/invitation?code=ABC');

    // Assert
    expect(await screen.findByRole('heading', { name: 'You are invited to Mosaic' })).toBeTruthy();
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
});
