import {
  DropboxPortTakenError,
  type AccountsClient,
  type DeviceSession,
  type Keeping,
  type SyncState,
  type VaultMove,
} from '@mosaic/core';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import type { FollowOutcome, MovedVaultService } from '../platform/vault-move';
import { createMovedVaultStore } from '../stores/moved-vault-store';
import type { SyncStoreState } from '../stores/sync-store';
import { MovedVault } from './MovedVault';

const SERVER = 'https://mosaic.example.org';
const TO_SERVER: VaultMove = {
  kind: 'Server',
  address: SERVER,
  movedAt: new Date('2026-12-13T10:00:00Z'),
  deviceId: 'laptop',
  deviceName: 'Laptop',
};
const TO_DEVICE: VaultMove = { ...TO_SERVER, kind: 'Device', address: null };
const TO_FOLDER: VaultMove = { ...TO_SERVER, kind: 'Folder', address: '/home/ada/Sync' };
const TO_DROPBOX: VaultMove = { ...TO_SERVER, kind: 'Dropbox', address: null };
const SESSION: DeviceSession = {
  accountId: 'account',
  deviceId: 'there',
  accessToken: 'a',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'r',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};
const IDLE: SyncState = { status: 'idle', pending: 0, rejected: 0, failure: null, lastSyncedAt: null };

function setup(
  options: {
    kept?: VaultMove | null;
    problem?: string | null;
    agent?: boolean;
    folders?: Pick<MovedVaultService, 'canFollowToFolder' | 'chooseFolder'>;
    dropbox?: Partial<
      Pick<MovedVaultService, 'canFollowToDropbox' | 'dropboxConnected' | 'connectDropbox' | 'joinDropbox'>
    >;
  } = {},
) {
  const sync = createStore<SyncStoreState>()(() => ({
    available: true,
    state: IDLE,
    syncNow: () => Promise.resolve(),
  }));
  const accounts = {
    signIn: vi.fn(() => Promise.resolve({ kind: 'signed-in' as const, session: SESSION, hasVault: true })),
  } as unknown as AccountsClient;
  const service: MovedVaultService = {
    moved: () => Promise.resolve(options.kept ?? null),
    problemReaching: () => Promise.resolve(options.problem ?? null),
    accountsAt: () => accounts,
    join: vi.fn(() => Promise.resolve<FollowOutcome>('joined')),
    keepCopy: vi.fn(() => Promise.resolve('kept-copy' as const)),
    remove: vi.fn(() => Promise.resolve('removed' as const)),
    canFollowToFolder: false,
    chooseFolder: () => Promise.resolve({ kind: 'cancelled' }),
    joinFolder: vi.fn(() => Promise.resolve<FollowOutcome>('unlock')),
    canFollowToDropbox: false,
    dropboxConnected: () => Promise.resolve(false),
    connectDropbox: () => Promise.resolve(),
    joinDropbox: vi.fn(() => Promise.resolve<FollowOutcome>('joined')),
    ...options.folders,
    ...options.dropbox,
  };
  const followed: (Keeping | null)[] = [];
  const store = createMovedVaultStore({
    moved: service,
    sync,
    deviceKeys: () =>
      Promise.resolve({ encryptionPublicKey: new Uint8Array(32), signingPublicKey: new Uint8Array(32) }),
    device: { name: 'Phone', platform: 'Android' },
    agent: () => Promise.resolve(options.agent ?? false),
    onFollowed: (keeping) => followed.push(keeping),
  });
  render(<MovedVault store={store} />);
  return { sync, service, followed };
}

describe('MovedVault (UC-55 step 5, AF-05)', () => {
  it('given nothing moved, when shown, then it says nothing', () => {
    // Act
    setup();

    // Assert
    expect(screen.queryByRole('region', { name: 'The vault was moved' })).toBeNull();
  });

  it('given the sync finds the vault moved to a server, when shown, then it names the address and signing in there joins it', async () => {
    // Arrange
    const user = userEvent.setup();
    const { sync, service, followed } = setup();

    // Act
    sync.setState({ state: { ...IDLE, status: 'moved', moved: TO_SERVER } });
    await user.type(await screen.findByLabelText('Email'), 'ada@example.org');
    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    // Assert
    expect(screen.getByText(new RegExp(`The vault was moved to the Mosaic server at ${SERVER}`, 'u'))).toBeTruthy();
    await vi.waitFor(() => {
      expect(followed).toEqual([{ kind: 'server', url: SERVER }]);
    });
    expect(service.join).toHaveBeenCalledWith(SERVER, SESSION);
  });

  it('given the move kept from before, when the app opens, then it says so before any sync', async () => {
    // Act
    setup({ kept: TO_SERVER });

    // Assert
    expect(await screen.findByRole('region', { name: 'The vault was moved' })).toBeTruthy();
  });

  it('given the vault moved to another device, when this device keeps a copy, then it is kept on this device', async () => {
    // Arrange
    const user = userEvent.setup();
    const { followed } = setup({ kept: TO_DEVICE });
    expect(await screen.findByText('The vault was moved to Laptop and no longer syncs.')).toBeTruthy();

    // Act
    await user.click(screen.getByRole('button', { name: 'Keep a copy on this device' }));

    // Assert
    await vi.waitFor(() => {
      expect(followed).toEqual([{ kind: 'device' }]);
    });
  });

  it('given the vault moved, when removing it is asked, then the button that removes it carries the destructive look', async () => {
    // Arrange
    const user = userEvent.setup();
    setup({ kept: TO_DEVICE });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Remove it from this device' }));

    // Assert
    expect(screen.getByRole('button', { name: 'Remove it' }).classList.contains('button-danger')).toBe(true);
    expect(screen.getByRole('button', { name: 'Keep it for now' }).classList.contains('button-danger')).toBe(false);
  });

  it('given the vault moved to another device, when this device removes it, then it asks first, and removes it once confirmed', async () => {
    // Arrange
    const user = userEvent.setup();
    const { service, followed } = setup({ kept: TO_DEVICE });
    await user.click(await screen.findByRole('button', { name: 'Remove it from this device' }));
    expect(service.remove).not.toHaveBeenCalled();

    // Act
    await user.click(screen.getByRole('button', { name: 'Remove it' }));

    // Assert
    await vi.waitFor(() => {
      expect(followed).toEqual([null]);
    });
  });

  it('given the web version and a new server whose CORS does not allow it, when shown, then it names the address, says why, and offers keep or remove', async () => {
    // Arrange
    const problem = `${SERVER} did not answer this web version. If it is a Mosaic server, it must allow https://mosaic.example.com (MOSAIC_CORS_ORIGINS), or use the desktop app or the CLI.`;

    // Act
    setup({ kept: TO_SERVER, problem });

    // Assert
    expect(await screen.findByText(problem)).toBeTruthy();
    expect(screen.getByText(`The vault was moved to the Mosaic server at ${SERVER}.`)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep a copy on this device' })).toBeTruthy();
    expect(screen.queryByLabelText('Email')).toBeNull();
  });

  it('given an agent device, when the vault moved to a server, then it says to pair again', async () => {
    // Act
    setup({ kept: TO_SERVER, agent: true });

    // Assert
    expect(await screen.findByText(/Pair this device again from a full device there\./u)).toBeTruthy();
  });

  it('given the vault moved to a folder on this computer, when this app chooses that folder, then it follows it there (UC-56)', async () => {
    // Arrange
    const user = userEvent.setup();
    const chooseFolder = vi
      .fn<MovedVaultService['chooseFolder']>()
      .mockResolvedValueOnce({ kind: 'chosen', folder: '/home/ada/Other', contents: 'empty' })
      .mockResolvedValueOnce({ kind: 'chosen', folder: '/home/ada/Sync', contents: 'vault' });
    const { service, followed } = setup({ kept: TO_FOLDER, folders: { canFollowToFolder: true, chooseFolder } });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Choose that folder…' }));
    const refused = (await screen.findByRole('alert')).textContent;
    await user.click(screen.getByRole('button', { name: 'Choose that folder…' }));

    // Assert
    expect(screen.getByText(/The vault was moved to the folder \/home\/ada\/Sync on this computer/u)).toBeTruthy();
    expect(refused).toBe('That is not the folder the vault was moved to: choose /home/ada/Sync.');
    await vi.waitFor(() => {
      expect(followed).toEqual([{ kind: 'folder', path: '/home/ada/Sync' }]);
    });
    expect(service.joinFolder).toHaveBeenCalledExactlyOnceWith('/home/ada/Sync');
  });

  it('given the vault moved to a folder and an app that syncs through none, when shown, then it names the folder and offers keep or remove', async () => {
    // Act
    setup({ kept: TO_FOLDER });

    // Assert
    expect(await screen.findByText(/The vault was moved to the folder \/home\/ada\/Sync/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep a copy on this device' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose that folder…' })).toBeNull();
  });
});

describe('MovedVault, to Dropbox (UC-57)', () => {
  it('given the vault moved to Dropbox and Dropbox not connected here, when followed, then Dropbox is connected and this device joins there', async () => {
    // Arrange
    const user = userEvent.setup();
    const connectDropbox = vi.fn(() => Promise.resolve());
    const { service, followed } = setup({
      kept: TO_DROPBOX,
      dropbox: { canFollowToDropbox: true, connectDropbox },
    });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));

    // Assert
    await vi.waitFor(() => {
      expect(followed).toEqual([{ kind: 'dropbox' }]);
    });
    expect(connectDropbox).toHaveBeenCalledOnce();
    expect(service.joinDropbox).toHaveBeenCalledOnce();
  });

  it('given Dropbox connected here already, when followed, then this device joins without connecting again', async () => {
    // Arrange
    const user = userEvent.setup();
    const connectDropbox = vi.fn(() => Promise.resolve());
    const { followed } = setup({
      kept: TO_DROPBOX,
      dropbox: { canFollowToDropbox: true, dropboxConnected: () => Promise.resolve(true), connectDropbox },
    });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));

    // Assert
    await vi.waitFor(() => {
      expect(followed).toEqual([{ kind: 'dropbox' }]);
    });
    expect(connectDropbox).not.toHaveBeenCalled();
  });

  it('given joining fails, when followed, then it says why', async () => {
    // Arrange
    const user = userEvent.setup();
    setup({
      kept: TO_DROPBOX,
      dropbox: {
        canFollowToDropbox: true,
        connectDropbox: () => Promise.reject(new DropboxPortTakenError()),
      },
    });

    // Act
    await user.click(await screen.findByRole('button', { name: 'Connect Dropbox' }));

    // Assert
    expect((await screen.findByRole('alert')).textContent).toBe(new DropboxPortTakenError().message);
  });

  it('given a build without the Dropbox app key, when the vault moved to Dropbox, then it says so and offers to keep or remove it', async () => {
    // Act
    setup({ kept: TO_DROPBOX });

    // Assert
    expect(await screen.findByText(/Dropbox is not configured in this build of Mosaic/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep a copy on this device' })).toBeTruthy();
  });

  it('given an agent device, when the vault moved to Dropbox, then it pairs again from a full device', async () => {
    // Act
    setup({ kept: TO_DROPBOX, agent: true, dropbox: { canFollowToDropbox: true } });

    // Assert
    expect(
      await screen.findByText('The vault was moved to Dropbox. Pair this device again from a full device there.'),
    ).toBeTruthy();
  });
});
