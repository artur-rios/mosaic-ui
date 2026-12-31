import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { PairDeviceState, PairDeviceStatus } from '../stores/pair-device-store';
import { PairDeviceScreen } from './PairDeviceScreen';
import { PAIR_DEVICE_PATH, VAULT_HOME_PATH } from './paths';

function show(status: PairDeviceStatus) {
  const actions = {
    pair: vi.fn<(code: string) => Promise<void>>(() => Promise.resolve()),
    cancel: vi.fn<() => void>(),
  };
  const store = createStore<PairDeviceState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: PAIR_DEVICE_PATH, element: <PairDeviceScreen store={store} /> },
      { path: VAULT_HOME_PATH, element: <h1>Home</h1> },
    ],
    { initialEntries: [PAIR_DEVICE_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

describe('PairDeviceScreen', () => {
  it('given the code typed, when submitted, then it is handed on as typed and the field cleared (step 3, AF-05)', async () => {
    // Arrange
    const { pair } = show({ state: 'entering', problem: null });
    await userEvent.type(screen.getByLabelText('Pairing code'), '7kqm-4wxd');

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Pair' }));

    // Assert
    expect(pair).toHaveBeenCalledExactlyOnceWith('7kqm-4wxd');
    expect(screen.getByLabelText<HTMLInputElement>('Pairing code').value).toBe('');
  });

  it('given text that is not a code, when shown, then the field says so', () => {
    // Act
    show({ state: 'entering', problem: { kind: 'code-invalid' } });

    // Assert
    expect(screen.getByLabelText('Pairing code').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter the 8-character code the other device shows.')).toBeTruthy();
  });

  it.each([
    ['not-found', 'This code does not open a pairing. Check it, or start again on the other device.'],
    ['expired', 'This pairing has expired. Start again on the other device to get a new code.'],
    ['declined', 'The pairing was declined on the other device.'],
    ['already-requested', 'Another device already used this code. Start again on the other device to get a new one.'],
    ['offline', 'Pairing needs a connection to the server, and this device cannot reach it.'],
  ] as const)('given the pairing ended as %s, when shown, then says why', (kind, message) => {
    // Act
    show({ state: 'entering', problem: { kind } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe(message);
  });

  it('given the folder the vault syncs through cannot be read, when pairing, then says so (UC-56 AF-03)', () => {
    // Act
    show({ state: 'entering', problem: { kind: 'folder-unreachable', reason: 'unreadable' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toBe('The remote folder cannot be read.');
  });

  it('given the request sent, when waiting, then says to approve on the other device and can be cancelled (steps 4–5)', async () => {
    // Arrange
    const { cancel } = show({
      state: 'waiting',
      deviceKind: 'Full',
      expiresAt: new Date('2026-12-04T12:10:00Z'),
      fingerprint: 'E3J1 BB6A VS7A YMN8',
    });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(screen.getByRole('status').textContent).toContain('Approve this device on the other device');
    expect(screen.getByLabelText('Security code').textContent).toBe('E3J1 BB6A VS7A YMN8');
    expect(screen.getByText(/only if it shows this same code/u)).toBeTruthy();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('given the device joined, when shown, then goes on to the vault (step 6)', async () => {
    // Act
    const { router } = show({ state: 'joined' });

    // Assert
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
    expect(router.state.location.pathname).toBe(VAULT_HOME_PATH);
  });

  it('given nothing to show yet, when it says "Asking to pair…", then it is a state line', () => {
    // Act
    show({ state: 'requesting' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Asking to pair…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then it is a card with its steps in one rhythm', () => {
    // Act
    show({ state: 'requesting' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toEqual(
      expect.arrayContaining(['screen-steps', 'screen-card']),
    );
  });
});
