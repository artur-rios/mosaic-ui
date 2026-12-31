import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { PairDeviceState, PairDeviceStatus } from '../stores/pair-device-store';
import { PairDeviceScreen } from './PairDeviceScreen';
import { PAIR_DEVICE_PATH, VAULT_HOME_PATH } from './paths';

function show(status: PairDeviceStatus, { canScan = true, strict = false } = {}) {
  const actions = {
    pair: vi.fn<(code: string) => Promise<void>>(() => Promise.resolve()),
    scan: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    cancel: vi.fn<() => void>(),
  };
  const store = createStore<PairDeviceState>()(() => ({ status, canScan, ...actions }));
  const router = createMemoryRouter(
    [
      { path: PAIR_DEVICE_PATH, element: <PairDeviceScreen store={store} /> },
      { path: VAULT_HOME_PATH, element: <h1>Home</h1> },
    ],
    { initialEntries: [PAIR_DEVICE_PATH] },
  );
  const rendered = render(<RouterProvider router={router} />, strict ? { wrapper: StrictMode } : {});
  return { store, router, unmount: rendered.unmount, ...actions };
}

/** The page hidden or shown again, as the browser tells it. */
function setVisibility(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

/** The microtask a screen that was left stops its camera in. */
const left = () => act(() => Promise.resolve());

afterEach(() => {
  vi.restoreAllMocks();
});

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

  it('given a device that can scan, when shown, then scanning the QR code is offered beside typing the code (step 3)', async () => {
    // Arrange
    const { scan, pair } = show({ state: 'entering', problem: null });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Scan the QR code' }));

    // Assert
    expect(scan).toHaveBeenCalledOnce();
    expect(pair).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Pairing code')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pair' })).toBeTruthy();
    expect(screen.getByText(/Scan the QR code with this device's camera, or type the code here/u)).toBeTruthy();
  });

  it('given a device with nothing to scan with, when shown, then only typing the code is offered (AF-05)', () => {
    // Act
    show({ state: 'entering', problem: null }, { canScan: false });

    // Assert
    expect(screen.queryByRole('button', { name: 'Scan the QR code' })).toBeNull();
    expect(screen.getByLabelText('Pairing code')).toBeTruthy();
    expect(screen.getByText(/it shows a code\. Type it here/u)).toBeTruthy();
  });

  it.each([
    [
      { kind: 'qr-invalid' },
      'This QR code is not a Mosaic pairing code. Scan the one the other device shows, or type its code.',
    ],
    [
      { kind: 'camera', reason: 'denied' },
      'Mosaic was not allowed to use the camera. Allow it in the settings of the browser or of this device and scan again, or type the code.',
    ],
    [{ kind: 'camera', reason: 'no-camera' }, 'No camera was found on this device. Type the code instead.'],
    [{ kind: 'camera', reason: 'unsupported' }, 'Mosaic cannot use a camera here. Type the code instead.'],
    [
      { kind: 'camera', reason: 'unavailable' },
      'The camera could not be used. Close what else is using it and scan again, or type the code.',
    ],
  ] as const)(
    'given the scan ended as %o, when shown, then says so plainly, and the code can be typed or scanned again (AF-05)',
    (problem, message) => {
      // Act
      show({ state: 'entering', problem });

      // Assert
      expect(screen.getByRole('alert').textContent).toBe(message);
      expect(screen.getByLabelText('Pairing code').getAttribute('aria-invalid')).toBeNull();
      expect(screen.getByRole('button', { name: 'Scan the QR code' })).toBeTruthy();
    },
  );

  it('given the camera opening, when shown, then says so and scanning can be stopped', async () => {
    // Arrange
    const { cancel } = show({ state: 'scanning', picture: null });

    // Act
    await userEvent.click(screen.getByRole('button', { name: 'Stop scanning' }));

    // Assert
    expect(screen.getByRole('status').textContent).toBe('Opening the camera…');
    expect(screen.queryByLabelText('What the camera sees')).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('given the camera looking, when shown, then its picture plays in the page, muted, and says where to point it', () => {
    // Arrange
    const stream = {} as MediaStream;

    // Act
    show({ state: 'scanning', picture: { kind: 'stream', stream } });

    // Assert
    const picture = screen.getByLabelText<HTMLVideoElement>('What the camera sees');
    expect(picture.srcObject).toBe(stream);
    expect(picture.muted).toBe(true);
    expect(picture.playsInline).toBe(true);
    expect(picture.autoplay).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('Point the camera at the QR code the other device shows.');
    expect([...document.documentElement.classList]).not.toContain('camera-behind');
  });

  it("given Android's scanner, which shows the camera behind the page, when it looks, then the page lets it through until scanning ends", () => {
    // Act
    const { store } = show({ state: 'scanning', picture: { kind: 'behind' } });
    const during = [...document.documentElement.classList];
    act(() => {
      store.setState({ status: { state: 'requesting' } });
    });

    // Assert
    expect(during).toContain('camera-behind');
    expect([...document.documentElement.classList]).not.toContain('camera-behind');
  });

  it('given the camera looking, when the app is hidden, then scanning is stopped', () => {
    // Arrange
    const { cancel } = show({ state: 'scanning', picture: { kind: 'stream', stream: {} as MediaStream } });

    // Act
    setVisibility('visible');
    const whileVisible = cancel.mock.calls.length;
    setVisibility('hidden');

    // Assert
    expect(whileVisible).toBe(0);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('given the camera looking, when the screen is left, then scanning is stopped and the page no longer lets the camera through', async () => {
    // Arrange
    const { cancel, unmount } = show({ state: 'scanning', picture: { kind: 'behind' } });

    // Act
    unmount();
    await left();

    // Assert
    expect(cancel).toHaveBeenCalledOnce();
    expect([...document.documentElement.classList]).not.toContain('camera-behind');
  });

  it('given a device waiting for approval, when the screen is left, then it goes on waiting', async () => {
    // Arrange
    const { cancel, unmount } = show({
      state: 'waiting',
      deviceKind: 'Full',
      expiresAt: new Date('2026-12-04T12:10:00Z'),
      fingerprint: 'E3J1 BB6A VS7A YMN8',
    });

    // Act
    unmount();
    await left();
    setVisibility('hidden');

    // Assert
    expect(cancel).not.toHaveBeenCalled();
  });

  it('given the camera looking, when React mounts the screen twice to check it, then scanning is not stopped', async () => {
    // Act
    const { cancel } = show({ state: 'scanning', picture: null }, { strict: true });
    await left();

    // Assert
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Stop scanning' })).toBeTruthy();
  });
});
