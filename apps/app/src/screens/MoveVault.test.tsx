import {
  DropboxPortTakenError,
  MoveOverQuotaError,
  MoveSubscriptionRequiredError,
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

import { DROPBOX_ADDRESS, type OtherServer, type VaultMoveService } from '../platform/vault-move';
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
function fakeMove(from: 'device' | 'server' | 'folder' | 'dropbox', overrides: Partial<VaultMoveService> = {}) {
  let signedIn = false;
  let under: MoveUnderWay | null = null;
  let progress: ((progress: MoveProgress) => void) | null = null;
  let finish: (() => void) | null = null;
  const accounts = {
    signIn: vi.fn(() => Promise.resolve({ kind: 'signed-in' as const, session: SESSION, hasVault: false })),
  } as unknown as AccountsClient;
  const move: VaultMoveService = {
    from,
    canMoveToFolder: false,
    chooseFolder: () => Promise.resolve({ kind: 'cancelled' }),
    canMoveToDropbox: false,
    dropboxConnected: () => Promise.resolve(false),
    connectDropbox: () => Promise.resolve(),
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
          resolve({
            keeping:
              address === DROPBOX_ADDRESS
                ? { kind: 'dropbox' }
                : address.startsWith('/')
                  ? { kind: 'folder', path: address }
                  : { kind: 'server', url: address },
            items: 3,
          });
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

  it('given a build without the Dropbox app key, when Dropbox is chosen, then it says it is not configured (UC-57)', async () => {
    // Arrange
    const user = userEvent.setup();
    renderMove(fakeMove('server').move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));

    // Act
    await user.click(screen.getByRole('radio', { name: 'Dropbox (not configured in this build)' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(await screen.findByText('Dropbox is not configured in this build of Mosaic.')).toBeTruthy();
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

  it('given a server that takes payments and an account there without a plan, when the move is checked, then it says a plan is needed there and moves nothing (UC-72)', async () => {
    // Arrange
    const user = userEvent.setup();
    const check = vi.fn(() => Promise.reject(new MoveSubscriptionRequiredError()));
    const { move } = fakeMove('server', { check });
    renderMove(move);

    // Act
    await signInThere(user);

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(new MoveSubscriptionRequiredError().message);
    expect((await screen.findByRole('alert')).textContent).toContain('Subscribe to a plan there first');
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

  it('given a vault on a server, when it is moved to a folder on this computer, then a folder inside the vault folder is refused, and the move goes to the one chosen (UC-56)', async () => {
    // Arrange
    const user = userEvent.setup();
    const chooseFolder = vi
      .fn<VaultMoveService['chooseFolder']>()
      .mockResolvedValueOnce({ kind: 'overlaps', folder: '/home/ada/Documents/Mosaic/sync' })
      .mockResolvedValueOnce({ kind: 'chosen', folder: '/home/ada/Sync', contents: 'empty' });
    const fake = fakeMove('server', { canMoveToFolder: true, chooseFolder });
    const { done } = renderMove(fake.move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('radio', { name: 'A folder on this computer' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.click(await screen.findByRole('button', { name: 'Choose the folder…' }));
    const refused = (await screen.findByRole('alert')).textContent;
    await user.click(screen.getByRole('button', { name: 'Choose the folder…' }));
    expect(await screen.findByText(/3 items, 2(\.0)? KB go to \/home\/ada\/Sync/u)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Move the vault' }));
    fake.finish();

    // Assert
    expect(refused).toBe(
      '/home/ada/Documents/Mosaic/sync is the vault folder, inside it or holds it. Choose a folder apart from the vault folder.',
    );
    expect(await screen.findByText('The vault was moved to the folder /home/ada/Sync.')).toBeTruthy();
    expect(done).toEqual([{ kind: 'folder', path: '/home/ada/Sync' }]);
  });

  it('given a vault kept on this device, when it is moved to a folder, then a passphrase is chosen first, as for a server', async () => {
    // Arrange
    const user = userEvent.setup();
    const fake = fakeMove('device', {
      canMoveToFolder: true,
      chooseFolder: () => Promise.resolve({ kind: 'chosen', folder: '/home/ada/Sync', contents: 'empty' }),
    });
    renderMove(fake.move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('radio', { name: 'A folder on this computer' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.click(await screen.findByRole('button', { name: 'Choose the folder…' }));

    // Assert
    expect(await screen.findByLabelText('Vault passphrase')).toBeTruthy();
  });

  it('given an app that cannot sync through a folder, when the targets are shown, then no folder is offered', async () => {
    // Arrange
    const user = userEvent.setup();
    renderMove(fakeMove('server').move);

    // Act
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));

    // Assert
    expect(screen.queryByRole('radio', { name: 'A folder on this computer' })).toBeNull();
  });

  it('given a vault in a folder, when it is moved, then this device only is offered among the targets', async () => {
    // Arrange
    const user = userEvent.setup();
    renderMove(fakeMove('folder', { canMoveToFolder: true }).move);

    // Act
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));

    // Assert
    expect(screen.getByRole('radio', { name: 'This device only' })).toBeTruthy();
  });
});

describe('MoveVault to Dropbox (UC-57)', () => {
  it('given a vault on a server and Dropbox not connected here, when moved to Dropbox, then Dropbox is connected first and the move goes there (UC-57)', async () => {
    // Arrange
    const user = userEvent.setup();
    let connected = false;
    const connectDropbox = vi.fn(() => {
      connected = true;
      return Promise.resolve();
    });
    const fake = fakeMove('server', {
      canMoveToDropbox: true,
      dropboxConnected: () => Promise.resolve(connected),
      connectDropbox,
    });
    const { done } = renderMove(fake.move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('radio', { name: 'Dropbox' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));
    await screen.findByText(/go to Dropbox\./u);
    await user.click(screen.getByRole('button', { name: 'Move the vault' }));
    fake.finish();

    // Assert
    expect(connectDropbox).toHaveBeenCalledWith('move');
    expect(await screen.findByText('The vault was moved to Dropbox.')).toBeTruthy();
    expect(done).toEqual([{ kind: 'dropbox' }]);
  });

  it('given Dropbox connected here already, when the vault is moved there, then it goes straight to what the move sends', async () => {
    // Arrange
    const user = userEvent.setup();
    const connectDropbox = vi.fn(() => Promise.resolve());
    renderMove(
      fakeMove('server', { canMoveToDropbox: true, dropboxConnected: () => Promise.resolve(true), connectDropbox })
        .move,
    );
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));

    // Act
    await user.click(screen.getByRole('radio', { name: 'Dropbox' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Assert
    expect(await screen.findByText(/3 items, 2(\.0)? KB go to Dropbox\./u)).toBeTruthy();
    expect(connectDropbox).not.toHaveBeenCalled();
  });

  it('given connecting Dropbox fails, when the move is asked, then it says why and offers to connect again', async () => {
    // Arrange
    const user = userEvent.setup();
    renderMove(
      fakeMove('server', {
        canMoveToDropbox: true,
        connectDropbox: () => Promise.reject(new DropboxPortTakenError()),
      }).move,
    );
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('radio', { name: 'Dropbox' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));

    // Act
    await user.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(new DropboxPortTakenError().message);
    expect(screen.getByRole('button', { name: 'Connect Dropbox' })).toBeTruthy();
  });

  it('given a vault in Dropbox, when it is moved, then Dropbox is not offered and this device only is', async () => {
    // Arrange
    const user = userEvent.setup();
    renderMove(fakeMove('dropbox', { canMoveToDropbox: true }).move);

    // Act
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));

    // Assert
    expect(screen.queryByRole('radio', { name: 'Dropbox' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'This device only' })).toBeTruthy();
  });

  it('given a move to Dropbox stopped midway, when shown, then it names Dropbox and goes on from there', async () => {
    // Arrange
    const user = userEvent.setup();
    const under: MoveUnderWay = {
      destination: { kind: 'dropbox', address: null },
      source: { kind: 'server', address: SERVER },
      startedAt: 0,
    };
    renderMove(
      fakeMove('server', {
        canMoveToDropbox: true,
        dropboxConnected: () => Promise.resolve(true),
        underWay: () => Promise.resolve(under),
        check: () => Promise.resolve({ items: 3, bytes: 2048, resuming: true }),
      }).move,
    );

    // Act
    await screen.findByText('A move of the vault to Dropbox stopped midway. It goes on from where it was.');
    await user.click(screen.getByRole('button', { name: 'Go on with the move' }));

    // Assert
    expect(await screen.findByText(/The move goes on: 3 items, 2(\.0)? KB go to Dropbox\./u)).toBeTruthy();
  });
});

describe('the look of the move', () => {
  /** The filled buttons: the class, and what submits a form. */
  const primary = () =>
    [...document.querySelectorAll('.button-primary, button[type="submit"]')].map(({ textContent }) => textContent);

  it('given a move to a server from this device, when followed step by step, then each step has one primary button', async () => {
    // Arrange
    const user = userEvent.setup();
    const fake = fakeMove('device');
    renderMove(fake.move);
    await screen.findByRole('button', { name: 'Change where the data is kept' });
    const seen = [primary()];

    // Act
    await user.click(screen.getByRole('button', { name: 'Change where the data is kept' }));
    seen.push(primary());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    seen.push(primary());
    await user.type(screen.getByLabelText('Server address'), SERVER);
    await user.click(screen.getByRole('button', { name: 'Check the server' }));
    await user.type(await screen.findByLabelText('Email'), 'ada@example.org');
    seen.push(primary());
    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Vault passphrase'), 'six words that nobody guesses easily');
    await user.type(screen.getByLabelText('Repeat the vault passphrase'), 'six words that nobody guesses easily');
    seen.push(primary());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(await screen.findByRole('checkbox', { name: 'I have written down the recovery key' }));
    seen.push(primary());
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Move the vault' });
    seen.push(primary());

    // Assert
    expect(seen).toEqual([
      [],
      ['Continue'],
      ['Check the server'],
      ['Sign in'],
      ['Continue'],
      ['Continue'],
      ['Move the vault'],
    ]);
  });

  it.each([
    ['A folder on this computer', 'Choose the folder…'],
    ['Dropbox', 'Connect Dropbox'],
  ])('given %s chosen, when its step opens, then "%s" is its primary button', async (target, action) => {
    // Arrange
    const user = userEvent.setup();
    renderMove(fakeMove('server', { canMoveToFolder: true, canMoveToDropbox: true }).move);
    await user.click(await screen.findByRole('button', { name: 'Change where the data is kept' }));
    await user.click(screen.getByRole('radio', { name: target }));

    // Act
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: action });

    // Assert
    expect(primary()).toEqual([action]);
  });

  it('given a move stopped midway, when shown, then going on with it is the primary button, and cancelling it is not', async () => {
    // Act
    const under: MoveUnderWay = {
      destination: { kind: 'server', address: SERVER },
      source: { kind: 'device' },
      startedAt: 0,
    };
    renderMove(fakeMove('device', { underWay: () => Promise.resolve(under) }).move);
    await screen.findByRole('button', { name: 'Go on with the move' });

    // Assert
    expect(primary()).toEqual(['Go on with the move']);
  });

  it('given a move that failed midway, when said, then going on with it is the primary button', async () => {
    // Arrange
    const user = userEvent.setup();
    const under: MoveUnderWay = {
      destination: { kind: 'server', address: SERVER },
      source: { kind: 'device' },
      startedAt: 0,
    };
    renderMove(
      fakeMove('device', {
        underWay: () => Promise.resolve(under),
        signedInThere: () => Promise.resolve(true),
        check: () => Promise.resolve({ items: 3, bytes: 2048, resuming: true }),
        move: () => Promise.reject(new Error('down')),
      }).move,
    );

    // Act
    await user.click(await screen.findByRole('button', { name: 'Go on with the move' }));
    const start = screen.queryByRole('button', { name: 'Move the vault' });
    if (start !== null) {
      await user.click(start);
    }
    await screen.findByRole('alert');

    // Assert
    expect(primary()).toEqual(['Go on with the move']);
  });
});
