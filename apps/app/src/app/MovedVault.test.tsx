import type { AccountsClient, DeviceSession, Keeping, SyncState, VaultMove } from '@mosaic/core';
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
    ...options.folders,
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
