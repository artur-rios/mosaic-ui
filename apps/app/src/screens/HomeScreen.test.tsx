import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { HomeState, LocalDataStatus, ServerStatus } from '../stores/home-store';
import { HomeScreen } from './HomeScreen';

function homeStore(
  server: ServerStatus,
  checkServer = vi.fn(() => Promise.resolve()),
  localData: LocalDataStatus = { state: 'ready', schemaVersion: 1 },
) {
  const openLocalData = () => Promise.resolve();
  return { store: createStore<HomeState>()(() => ({ server, localData, checkServer, openLocalData })), checkServer };
}

describe('HomeScreen', () => {
  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Arrange
    const { store } = homeStore({ state: 'reachable', url: 'https://api.example.com', version: '1.4.0' });

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    const card = screen.getByRole('heading', { level: 1 }).closest('section');
    expect([...(card?.classList ?? [])]).toEqual(expect.arrayContaining(['screen-steps', 'home']));
  });

  it('given a reachable server, when shown, then says so with its address and version, and the app version', () => {
    // Arrange
    const { store } = homeStore({ state: 'reachable', url: 'https://api.example.com', version: '1.4.0' });

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    expect(screen.getByText('Version 0.1.0')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Server' }).textContent).toBe(
      'The server at https://api.example.com answers (version 1.4.0).',
    );
  });

  it('given a server being checked, when shown, then says it is checking', () => {
    // Arrange
    const { store } = homeStore({ state: 'checking', url: 'https://api.example.com' });

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    expect(screen.getByRole('status', { name: 'Server' }).textContent).toBe(
      'Checking the server at https://api.example.com…',
    );
  });

  it('given an unreachable server, when shown, then says it cannot be reached', () => {
    // Arrange
    const { store } = homeStore({ state: 'unreachable', url: 'https://api.example.com', code: 'remote-unavailable' });

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    expect(screen.getByRole('status', { name: 'Server' }).textContent).toBe(
      'The server at https://api.example.com cannot be reached.',
    );
  });

  it('given no configured server, when shown, then says there is none and offers no check', () => {
    // Arrange
    const { store } = homeStore({ state: 'not-configured' });

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    expect(screen.getByRole('status', { name: 'Server' }).textContent).toBe('No server is configured.');
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  it('given the screen, when it opens, then checks the server once', () => {
    // Arrange
    const { store, checkServer } = homeStore({ state: 'checking', url: 'https://api.example.com' });

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    expect(checkServer).toHaveBeenCalledTimes(1);
  });

  it('given an unreachable server, when Check again is pressed, then checks the server again', async () => {
    // Arrange
    const { store, checkServer } = homeStore({ state: 'unreachable', url: 'https://api.example.com', code: 'x' });
    render(<HomeScreen version="0.1.0" store={store} />);

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));

    // Assert
    expect(checkServer).toHaveBeenCalledTimes(2);
  });
});

describe('HomeScreen, local data', () => {
  it.each([
    [{ state: 'opening' } as const, 'Opening the data on this device…'],
    [{ state: 'ready', schemaVersion: 2 } as const, 'The data on this device is ready (schema version 2).'],
    [{ state: 'failed', code: 'schema-too-new' } as const, 'The data on this device cannot be opened.'],
    [
      { state: 'failed', code: 'database-in-another-tab' } as const,
      'The data on this device cannot be opened: Mosaic is open in another tab of this browser. Close that tab, then reload this one.',
    ],
    [
      { state: 'failed', code: 'browser-storage-unavailable' } as const,
      'The data on this device cannot be opened: this browser does not let Mosaic keep files, as in a private window. Use a current browser outside private browsing.',
    ],
  ])('given the local data %o, when shown, then says %s', (localData, text) => {
    // Arrange
    const { store } = homeStore({ state: 'not-configured' }, undefined, localData);

    // Act
    render(<HomeScreen version="0.1.0" store={store} />);

    // Assert
    expect(screen.getByRole('status', { name: 'Data on this device' }).textContent).toBe(text);
  });
});
