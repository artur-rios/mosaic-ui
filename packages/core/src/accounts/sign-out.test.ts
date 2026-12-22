import { describe, expect, it, vi } from 'vitest';

import { DEVICE_KEYS_SECRET, loadOrCreateDeviceKeys } from '../crypto/device-keys';
import {
  RemoteBadResponseError,
  RemoteRefusedError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from '../remotes/errors';
import { InvalidServerAddressError } from '../remotes/server/server-client';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import type { DeviceSession } from './accounts-client';
import { DEVICE_SESSION_SECRET, DeviceSessionStore } from './device-session-store';
import { PENDING_CHALLENGE_SECRET } from './pending-challenge-store';
import { NotSignedInError, PendingChangesError, SessionEndedError, TooManyAttemptsError } from './errors';
import { AGENT_KEYS_SECRET } from '../vault/agent-keys';
import { VAULT_KEYS_SECRET } from '../vault/vault-keys';
import { KEY_REPLACEMENT_SECRET } from '../vault/key-replacement-state';
import { noPendingUploads, SIGN_OUT_SECRETS, SignOut, type PendingUploads, type SignOutOptions } from './sign-out';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

/** A device signed in: its session and its keys in secure storage, and a secret of another feature beside them. */
async function signedIn(stored: DeviceSession | null = session) {
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  await loadOrCreateDeviceKeys(storage);
  await storage.set(VAULT_KEYS_SECRET, 'the vault key and the content keys');
  await storage.set('mosaic.theme-of-another-feature', 'kept');
  return storage;
}

function pending(count: number): PendingUploads {
  return { count: () => Promise.resolve(count) };
}

function signOutWith(storage: MemorySecureStorage, options: Partial<SignOutOptions> = {}) {
  const endSession = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const signedOut = vi.fn<() => void>();
  const signOut = new SignOut({ storage, endSession, onSignedOut: signedOut, ...options });
  return { signOut, endSession, signedOut };
}

async function holdsNoSignInSecrets(storage: MemorySecureStorage) {
  expect(await storage.get(DEVICE_SESSION_SECRET)).toBeNull();
  expect(await storage.get(DEVICE_KEYS_SECRET)).toBeNull();
  expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
}

describe('SignOut.signOut', () => {
  it('given a signed-in device without pending changes, when it signs out, then the server ends its session and its tokens and keys are removed (main flow)', async () => {
    // Arrange
    const storage = await signedIn();
    const { signOut, endSession, signedOut } = signOutWith(storage);

    // Act
    const result = await signOut.signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'ended' });
    expect(endSession).toHaveBeenCalledOnce();
    await holdsNoSignInSecrets(storage);
    expect(await storage.get('mosaic.theme-of-another-feature')).toBe('kept');
    expect(signedOut).toHaveBeenCalledOnce();
  });

  it('given the server ended the session before the device removed its secrets, when it signs out, then the server is asked first', async () => {
    // Arrange
    const storage = await signedIn();
    const order: string[] = [];
    const { signOut } = signOutWith(storage, {
      endSession: async () => {
        order.push((await storage.get(DEVICE_SESSION_SECRET)) === null ? 'ended-without-session' : 'ended');
      },
    });

    // Act
    await signOut.signOut({ discardPendingChanges: false });

    // Assert
    expect(order).toEqual(['ended']);
  });

  it('given changes waiting to upload, when it signs out without discarding them, then nothing is signed out and the count is told (AF-01)', async () => {
    // Arrange
    const storage = await signedIn();
    const { signOut, endSession, signedOut } = signOutWith(storage, { pendingUploads: pending(3) });

    // Act
    const error = await signOut.signOut({ discardPendingChanges: false }).catch((caught: unknown) => caught);

    // Assert
    expect(error).toBeInstanceOf(PendingChangesError);
    expect((error as PendingChangesError).count).toBe(3);
    expect((error as PendingChangesError).message).toBe('3 changes have not been uploaded yet.');
    expect(endSession).not.toHaveBeenCalled();
    expect(signedOut).not.toHaveBeenCalled();
    expect(await new DeviceSessionStore(storage).load()).toEqual(session);
    expect(await storage.get(DEVICE_KEYS_SECRET)).not.toBeNull();
  });

  it('given one change waiting, when it signs out without discarding it, then the message counts one change', async () => {
    // Arrange
    const { signOut } = signOutWith(await signedIn(), { pendingUploads: pending(1) });

    // Act
    const act = signOut.signOut({ discardPendingChanges: false });

    // Assert
    await expect(act).rejects.toThrow('1 change has not been uploaded yet.');
  });

  it('given changes waiting, when the User signs out anyway, then the device is signed out (AF-01 confirmed)', async () => {
    // Arrange
    const storage = await signedIn();
    const { signOut, endSession } = signOutWith(storage, { pendingUploads: pending(2) });

    // Act
    const result = await signOut.signOut({ discardPendingChanges: true });

    // Assert
    expect(result).toEqual({ serverSession: 'ended' });
    expect(endSession).toHaveBeenCalledOnce();
    await holdsNoSignInSecrets(storage);
  });

  it.each<[string, Error]>([
    ['offline', new RemoteUnavailableError()],
    ['slow', new RemoteTimeoutError()],
    ['limiting renewals', new TooManyAttemptsError(30)],
    ['refusing the request', new RemoteRefusedError(403)],
    ['answering something unexpected', new RemoteBadResponseError()],
    ['at an address that is not HTTPS', new InvalidServerAddressError()],
  ])(
    'given the server %s, when the device signs out, then its secrets are still removed and the session is left to expire (AF-02)',
    async (_case, failure) => {
      // Arrange
      const storage = await signedIn();
      const { signOut, signedOut } = signOutWith(storage, { endSession: () => Promise.reject(failure) });

      // Act
      const result = await signOut.signOut({ discardPendingChanges: false });

      // Assert
      expect(result).toEqual({ serverSession: 'not-ended' });
      await holdsNoSignInSecrets(storage);
      expect(signedOut).toHaveBeenCalledOnce();
    },
  );

  it.each<[string, Error]>([
    ['refuses the access token', new RemoteUnauthorizedError()],
    ['finds the session ended at renewal', new SessionEndedError()],
    ['finds no session left to renew', new NotSignedInError()],
  ])(
    'given the server %s, when the device signs out, then the session counts as ended and the secrets are removed',
    async (_case, failure) => {
      // Arrange
      const storage = await signedIn();
      const { signOut } = signOutWith(storage, { endSession: () => Promise.reject(failure) });

      // Act
      const result = await signOut.signOut({ discardPendingChanges: false });

      // Assert
      expect(result).toEqual({ serverSession: 'ended' });
      await holdsNoSignInSecrets(storage);
    },
  );

  it('given no server to reach, when a signed-in device signs out, then its secrets are removed and its session is not ended', async () => {
    // Arrange
    const storage = await signedIn();
    const { signOut } = signOutWith(storage, { endSession: null });

    // Act
    const result = await signOut.signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'not-ended' });
    await holdsNoSignInSecrets(storage);
  });

  it('given a device that holds no session, when it signs out, then the server is not asked and its keys are removed', async () => {
    // Arrange
    const storage = await signedIn(null);
    const { signOut, endSession } = signOutWith(storage);

    // Act
    const result = await signOut.signOut({ discardPendingChanges: false });

    // Assert
    expect(result).toEqual({ serverSession: 'none' });
    expect(endSession).not.toHaveBeenCalled();
    await holdsNoSignInSecrets(storage);
  });

  it('given a failure that is not the remote, when the device signs out, then it fails and keeps its secrets', async () => {
    // Arrange
    const storage = await signedIn();
    const { signOut, signedOut } = signOutWith(storage, {
      endSession: () => Promise.reject(new Error('The keychain is locked.')),
    });

    // Act
    const act = signOut.signOut({ discardPendingChanges: false });

    // Assert
    await expect(act).rejects.toThrow('The keychain is locked.');
    expect(await new DeviceSessionStore(storage).load()).toEqual(session);
    expect(signedOut).not.toHaveBeenCalled();
  });

  it("given later features' secrets and local data, when the device signs out, then they are removed too (step 3)", async () => {
    // Arrange
    const storage = await signedIn();
    await storage.set('mosaic.drive-token', 'drive token');
    const cachedVault = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const { signOut } = signOutWith(storage, { secrets: ['mosaic.drive-token'], localData: [cachedVault] });

    // Act
    await signOut.signOut({ discardPendingChanges: false });

    // Assert
    expect(await storage.get('mosaic.drive-token')).toBeNull();
    expect(cachedVault).toHaveBeenCalledOnce();
    await holdsNoSignInSecrets(storage);
  });
});

describe('SignOut.pendingChanges', () => {
  it('given no sync yet, when the changes waiting are counted, then there are none', async () => {
    // Arrange
    const { signOut } = signOutWith(await signedIn(), { pendingUploads: noPendingUploads });

    // Act
    const count = await signOut.pendingChanges();

    // Assert
    expect(count).toBe(0);
  });

  it('given changes waiting, when counted, then the count is the uploads waiting', async () => {
    // Arrange
    const { signOut } = signOutWith(await signedIn(), { pendingUploads: pending(4) });

    // Act
    const count = await signOut.pendingChanges();

    // Assert
    expect(count).toBe(4);
  });
});

describe('SIGN_OUT_SECRETS', () => {
  it("given a signed-in device, when the secrets sign-out removes are listed, then they are its session, its keys, the vault's keys, an agent's keys, a key replacement under way and a sign-in's challenge kept", () => {
    // Assert
    expect(SIGN_OUT_SECRETS).toEqual([
      DEVICE_SESSION_SECRET,
      DEVICE_KEYS_SECRET,
      VAULT_KEYS_SECRET,
      AGENT_KEYS_SECRET,
      KEY_REPLACEMENT_SECRET,
      PENDING_CHALLENGE_SECRET,
    ]);
  });
});
