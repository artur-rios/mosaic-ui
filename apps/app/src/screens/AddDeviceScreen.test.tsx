import type { PairingDeviceKind, PairingRequester } from '@mosaic/core';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { AddDeviceState, AddDeviceStatus, ShownPairing } from '../stores/add-device-store';
import { AddDeviceScreen, PAIRING_REFRESH_MS } from './AddDeviceScreen';
import { ADD_DEVICE_PATH, UNLOCK_VAULT_PATH } from './paths';

const PAIRING: ShownPairing = {
  pairingId: 'a1111111-0000-4000-8000-000000000000',
  deviceKind: 'Full',
  code: '7KQM-4WXD',
  qrText: 'mosaic-pair:1:a1111111-0000-4000-8000-000000000000:c2VjcmV0',
  expiresAt: new Date('2026-12-04T12:10:00Z'),
};

const FINGERPRINT = 'E3J1 BB6A VS7A YMN8';

const REQUESTER: PairingRequester = {
  name: 'New laptop',
  platform: 'Linux',
  client: 'App',
  encryptionPublicKey: new Uint8Array(32),
  signingPublicKey: new Uint8Array(32),
};

function show(status: AddDeviceStatus, remoteKind?: 'server' | 'folder') {
  const actions = {
    start: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    open: vi.fn<(kind: PairingDeviceKind, ids?: readonly string[]) => Promise<void>>(() => Promise.resolve()),
    refresh: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    approve: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    decline: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  };
  const store = createStore<AddDeviceState>()(() => ({ status, ...actions }));
  const router = createMemoryRouter(
    [
      { path: ADD_DEVICE_PATH, element: <AddDeviceScreen store={store} remoteKind={remoteKind} /> },
      { path: UNLOCK_VAULT_PATH, element: <h1>Unlock your vault</h1> },
    ],
    { initialEntries: [ADD_DEVICE_PATH] },
  );
  render(<RouterProvider router={router} />);
  return { store, router, ...actions };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('AddDeviceScreen', () => {
  it('given the screen opened, when shown, then reads the projects and offers a full device first (step 1)', async () => {
    // Act
    const { start, open } = show({ state: 'choosing', projects: [], problem: null });
    await userEvent.click(screen.getByRole('button', { name: 'Show the code' }));

    // Assert
    expect(start).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith('Full', []);
  });

  it('given no projects, when an agent device is chosen, then says the vault has none and the code cannot be shown (AF-07)', async () => {
    // Arrange
    show({ state: 'choosing', projects: [], problem: null });

    // Act
    await userEvent.click(screen.getByRole('radio', { name: /An agent device/u }));

    // Assert
    expect(screen.getByText(/This vault has no projects yet/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show the code' })).toHaveProperty('disabled', true);
  });

  it('given projects, when an agent device and one project are chosen, then opens with that project key', async () => {
    // Arrange
    const { open } = show({
      state: 'choosing',
      projects: [
        { projectId: 'project-a', contentKeyId: 'key-a' },
        { projectId: 'project-b', contentKeyId: 'key-b' },
      ],
      problem: null,
    });
    await userEvent.click(screen.getByRole('radio', { name: /An agent device/u }));

    // Act
    await userEvent.click(screen.getByRole('checkbox', { name: 'project-b' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show the code' }));

    // Assert
    expect(open).toHaveBeenCalledExactlyOnceWith('Agent', ['key-b']);
  });

  it('given a folder or a drive as the remote, when an agent device is chosen, then warns before the code that it reaches every file (AF-06)', async () => {
    // Arrange
    show({ state: 'choosing', projects: [{ projectId: 'project-a', contentKeyId: 'key-a' }], problem: null }, 'folder');

    // Act
    await userEvent.click(screen.getByRole('radio', { name: /An agent device/u }));

    // Assert
    expect(screen.getByRole('note').textContent).toContain("reach every file of the vault's folder or drive");
  });

  it('given the server as the remote, when an agent device is chosen, then gives no such warning', async () => {
    // Arrange
    show({ state: 'choosing', projects: [{ projectId: 'project-a', contentKeyId: 'key-a' }], problem: null });

    // Act
    await userEvent.click(screen.getByRole('radio', { name: /An agent device/u }));

    // Assert
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('given an open pairing, when shown, then shows the QR code as an image and the code (step 2)', () => {
    // Act
    show({ state: 'showing', pairing: PAIRING });

    // Assert
    const qr = screen.getByRole('img', { name: 'QR code to pair the new device' });
    expect(qr.tagName.toLowerCase()).toBe('svg');
    expect(qr.querySelector('path')?.getAttribute('d')).toMatch(/^M\d+ \d+h1v1h-1z/u);
    expect(screen.getByLabelText('Code').textContent).toBe('7KQM-4WXD');
    expect(screen.getByText('Waiting for the new device…')).toBeTruthy();
  });

  it('given an open pairing, when time passes, then asks every few seconds whether a device asked', () => {
    // Arrange
    vi.useFakeTimers();
    const { refresh } = show({ state: 'showing', pairing: PAIRING });

    // Act
    act(() => {
      vi.advanceTimersByTime(PAIRING_REFRESH_MS * 2);
    });

    // Assert
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('given an open pairing, when cancelled, then the pairing is closed', async () => {
    // Arrange
    const { decline } = show({ state: 'showing', pairing: PAIRING });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Assert
    expect(decline).toHaveBeenCalledOnce();
  });

  it('given a device that asked, when shown, then shows its fingerprint beside it and says to approve only if the new device shows the same', () => {
    // Act
    show({ state: 'deciding', pairing: PAIRING, requester: REQUESTER, fingerprint: FINGERPRINT });

    // Assert
    const region = within(screen.getByRole('region', { name: 'Approve the device' }));
    expect(region.getByLabelText('Security code').textContent).toBe(FINGERPRINT);
    expect(region.getByText('Approve only if the new device shows the same code.')).toBeTruthy();
  });

  it('given a device that asked, when shown, then names it with its platform, client and kind to approve (step 4)', async () => {
    // Arrange
    const { approve } = show({ state: 'deciding', pairing: PAIRING, requester: REQUESTER, fingerprint: FINGERPRINT });
    const region = within(screen.getByRole('region', { name: 'Approve the device' }));

    // Act
    await userEvent.click(region.getByRole('button', { name: 'Approve' }));

    // Assert
    expect(
      region.getByText(/New laptop \(Linux, the Mosaic app\) asks to join your vault as a full device/u),
    ).toBeTruthy();
    expect(approve).toHaveBeenCalledOnce();
  });

  it('given a device that asked, when declined, then the decline is sent (AF-03)', async () => {
    // Arrange
    const { decline } = show({ state: 'deciding', pairing: PAIRING, requester: REQUESTER, fingerprint: FINGERPRINT });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Decline' }));

    // Assert
    expect(decline).toHaveBeenCalledOnce();
  });

  it('given the approval, when shown, then says the new device finishes by itself (step 6)', () => {
    // Act
    show({ state: 'approved', requester: REQUESTER, deviceKind: 'Full' });

    // Assert
    expect(screen.getByRole('status').textContent).toContain('is approved as a full device');
  });

  it('given the pairing expired, when shown, then says so and offers to start again (AF-01)', async () => {
    // Arrange
    const { start } = show({ state: 'expired' });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Start again' }));

    // Assert
    expect(screen.getByText(/The pairing has expired/u)).toBeTruthy();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('given a device without the vault keys, when shown, then says to unlock first and links there', () => {
    // Act
    show({ state: 'failed', problem: { kind: 'locked' } });

    // Assert
    expect(screen.getByRole('alert').textContent).toContain('Unlock the vault on this device first');
    expect(screen.getByRole('link', { name: 'Unlock the vault' }).getAttribute('href')).toBe(UNLOCK_VAULT_PATH);
  });

  it('given nothing to show yet, when it says "Opening the pairing…", then it is a state line', () => {
    // Act
    show({ state: 'opening' });

    // Assert
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('Opening the pairing…');
    expect([...line.classList]).toContain('state-note');
  });

  it('given the screen, when shown, then its steps have one rhythm', () => {
    // Act
    show({ state: 'opening' });

    // Assert
    expect([...(screen.getByRole('heading', { level: 1 }).closest('section')?.classList ?? [])]).toContain(
      'screen-steps',
    );
  });

  it('given a folder as the remote, when an agent device is chosen, then its warning is a banner', async () => {
    // Arrange
    show({ state: 'choosing', projects: [{ projectId: 'project-a', contentKeyId: 'key-a' }], problem: null }, 'folder');

    // Act
    await userEvent.click(screen.getByRole('radio', { name: /An agent device/u }));

    // Assert
    expect([...screen.getByRole('note').classList]).toContain('vault-warning');
  });
});
