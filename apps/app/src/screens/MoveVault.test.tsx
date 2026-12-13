import {
  MoveOverQuotaError,
  VaultExistsThereError,
  type AccountsClient,
  type DeviceSession,
  type Keeping,
  type MoveProgress,
  type MoveUnderWay,
} from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { OtherServer, VaultMoveService } from '../platform/vault-move';
import { cancelledMessage, createMoveStore } from '../stores/move-store';
import { MoveVault } from './MoveVault';

const SERVER = 'https://mosaic.example.org';
const SESSION: DeviceSession = {
  accountId: 'account',
  deviceId: 'there',
  accessToken: 'a',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'r',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

/** A move service whose server answers as Mosaic, signs in at once, and moves `items` items. */
function fakeMove(from: 'device' | 'server', overrides: Partial<VaultMoveService> = {}) {
  let signedIn = false;
  let under: MoveUnderWay | null = null;
  let progress: ((progress: MoveProgress) => void) | null = null;
  let finish: (() => void) | null = null;
  const accounts = {
    signIn: vi.fn(() => Promise.resolve({ kind: 'signed-in' as const, session: SESSION, hasVault: false })),
  } as unknown as AccountsClient;
  const move: VaultMoveService = {
    from,
    blocked: () => Promise.resolve(null),
    noAnswer: (url) => `The server at ${url} does not answer: check the address and your connection.`,
    checkServer: (address) => Promise.resolve({ outcome: 'mosaic', url: address.trim(), version: '1.0.0' }),
    server: () => ({ accounts }) as unknown as OtherServer,
    keepTargetSession: () => {
      signedIn = true;
      return Promise.resolve();
    },
    signedInThere: () => Promise.resolve(signedIn),
    underWay: () => Promise.resolve(under),
    prepareKeys: () => Promise.resolve('ABCD-EFGH-IJKL'),
    check: () => Promise.resolve({ items: 3, bytes: 2048, resuming: false }),
    move: (address, onProgress) => {
      progress = onProgress;
      under = {
        destination: { kind: 'server', address },
        source: from === 'device' ? { kind: 'device' } : { kind: 'server', address: 'https://old.example.org' },
        startedAt: 0,
      };
      return new Promise((resolve) => {
        finish = () => {
          under = null;
          resolve({ keeping: { kind: 'server', url: address }, items: 3 });
        };
      });
    },
    moveToDevice: () => Promise.resolve({ keeping: { kind: 'device' }, items: 3 }),
    cancel: () => Promise.resolve({ address: SERVER, items: 1, resumable: true }),
    forgetTarget: () => Promise.resolve(),
    ...overrides,
  };
  return {
    move,
    accounts,
    tell: (done: number, total: number) => progress?.({ done, total }),
    finish: () => finish?.(),
  };
}

function renderMove(move: VaultMoveService, online = true) {
  const done: Keeping[] = [];
  const store = createMoveStore({
    move,
    deviceKeys: () =>
      Promise.resolve({ encryptionPublicKey: new Uint8Array(32), signingPublicKey: new Uint8Array(32) }),
    device: { name: 'Linux', platform: 'Linux' },
    onDone: (keeping) => done.push(keeping),
  });
  void store.getState().load();
  render(<MoveVault store={store} from={move.from} online={online} />);
  return { store, done };
}

async function signInThere(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.type(screen.getByLabelText('Server address'), SERVER);
  await user.click(screen.getByRole('button', { name: 'Check the server' }));
  await user.type(await screen.findByLabelText('Email'), 'ada@example.org');
  await user.type(screen.getByLabelText('Password'), 'correct horse');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('MoveVault (UC-55)', () => {
  it('given a vault on a server, when it is moved to another server, then the progress is announced as n of m and the new answer kept', async () => {
    // Arrange
    const user = userEvent.setup();
    const fake = fakeMove('server');
    const { done } = renderMove(fake.move);
    await signInThere(user);
    expect(await screen.findByText(/3 items, 2(\.0)? KB go to https:\/\/mosaic\.example\.org/u)).toBeTruthy();

    // Act
    await user.click(screen.getByRole('button', { name: 'Move the vault' }));
    fake.tell(2, 3);

    // Assert
    const announced = await screen.findByText('2 of 3 items moved');
    expect(announced.getAttribute('aria-live')).toBe('polite');
    fake.finish();
    expect(await screen.findByText(`The vault was moved to ${SERVER}.`)).toBeTruthy();
    expect(done).toEqual([{ kind: 'server', url: SERVER }]);
  });

  it('given a vault kept on this device, when it is moved, then a passphrase is chosen and the recovery key shown once before anything is sent', async () => {
    // Arrange
    const user = userEvent.setup();
    const fake = fakeMove('device');
    renderMove(fake.move);
    await signInThere(user);

    // Act
    await user.type(await screen.findByLabelText('Vault passphrase'), 'correct horse battery');
    await user.type(screen.getByLabelText('Repeat the vault passphrase'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(await screen.findByText('ABCD-EFGH-IJKL')).toBeTruthy();
    const next = screen.getByRole('button', { name: 'Continue' });
    expect(next).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('checkbox', { name: 'I have written down the recovery key' }));
    await user.click(next);
    expect(await screen.findByRole('button', { name: 'Move the vault' })).toBeTruthy();
  });

  it('given Dropbox, when chosen, then it says it comes later', async () => {
    // Arrange
    const user = userEvent.setup();
    renderMove(fakeMove('server').move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));

    // Act
    await user.click(screen.getByRole('radio', { name: 'Dropbox (comes later)' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(await screen.findByText('Dropbox to keep the data in comes later.')).toBeTruthy();
  });

  it('given the account there holds a vault, when the move is checked, then it is refused before anything is sent (AF-01)', async () => {
    // Arrange
    const user = userEvent.setup();
    const move = vi.fn();
    renderMove(fakeMove('server', { check: () => Promise.reject(new VaultExistsThereError()), move }).move);

    // Act
    await signInThere(user);

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(new VaultExistsThereError().message);
    expect(move).not.toHaveBeenCalled();
  });

  it("given a vault larger than the account's room, when the move is checked, then the shortfall is said (AF-03)", async () => {
    // Arrange
    const user = userEvent.setup();
    const error = new MoveOverQuotaError(3 * 1024 * 1024, 1024 * 1024);
    renderMove(fakeMove('server', { check: () => Promise.reject(error) }).move);

    // Act
    await signInThere(user);

    // Assert
    expect((await screen.findByRole('alert')).textContent).toContain('3.0 MB more than that account has room for');
  });

  it('given a move stopped midway, when shown, then it offers to go on, and cancelling says what stays there (AF-02)', async () => {
    // Arrange
    const user = userEvent.setup();
    const under: MoveUnderWay = {
      destination: { kind: 'server', address: SERVER },
      source: { kind: 'server', address: 'https://old.example.org' },
      startedAt: 0,
    };
    renderMove(fakeMove('server', { underWay: () => Promise.resolve(under) }).move);
    expect(
      await screen.findByText(`A move of the vault to ${SERVER} stopped midway. It goes on from where it was.`),
    ).toBeTruthy();

    // Act
    await user.click(screen.getByRole('button', { name: 'Cancel the move' }));

    // Assert
    expect(
      await screen.findByText(
        `The move was cancelled. The vault's keys and 1 item stays in that account on ${SERVER}. Moving there again goes on from them.`,
      ),
    ).toBeTruthy();
  });

  it('given an agent device, when shown, then changing where the data is kept is not offered', async () => {
    // Act
    renderMove(fakeMove('server', { blocked: () => Promise.resolve('agent') }).move);

    // Assert
    expect(await screen.findByText('An agent device cannot move the vault. Use a full device.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Change where the data is kept' })).toHaveProperty('disabled', true);
  });

  it('given the device offline, when shown, then changing where the data is kept waits for a connection', async () => {
    // Act
    renderMove(fakeMove('server').move, false);

    // Assert
    expect(await screen.findByText('Moving the vault needs a connection.')).toBeTruthy();
  });

  it("given the web version and a server that does not answer it, when the move's server is checked, then it says the server must allow this origin", async () => {
    // Arrange
    const user = userEvent.setup();
    const corsText = `${SERVER} did not answer this web version. If it is a Mosaic server, it must allow https://mosaic.example.com (MOSAIC_CORS_ORIGINS), or use the desktop app or the CLI.`;
    renderMove(
      fakeMove('server', {
        checkServer: (address) => Promise.resolve({ outcome: 'no-answer', url: address.trim() }),
        noAnswer: () => corsText,
      }).move,
    );
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.type(screen.getByLabelText('Server address'), SERVER);
    await user.click(screen.getByRole('button', { name: 'Check the server' }));

    // Assert
    expect(await screen.findByText(corsText)).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
  });

  it('given a vault on a server, when it is moved to this device, then the other devices are said to stop syncing, and it is kept here', async () => {
    // Arrange
    const user = userEvent.setup();
    const { done } = renderMove(fakeMove('server').move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('radio', { name: 'This device only' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.click(await screen.findByRole('button', { name: 'Move the vault' }));

    // Assert
    expect(await screen.findByText('The vault is kept on this device only now.')).toBeTruthy();
    expect(done).toEqual([{ kind: 'device' }]);
  });
});

describe('cancelledMessage (UC-55 AF-02)', () => {
  it('given a move from this device cancelled, when said, then moving there again needs that account closed first', () => {
    // Act
    const message = cancelledMessage({ address: SERVER, items: 120, resumable: false });

    // Assert
    expect(message).toBe(
      `The move was cancelled. The vault's keys and 120 items stay in that account on ${SERVER}. To move there again, close that account on that server first.`,
    );
  });
});
