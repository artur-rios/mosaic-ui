import { describe, expect, it, vi } from 'vitest';

import { DEVICE_KEYS_SECRET, loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { RemoteUnavailableError } from '../remotes/errors';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import type { CloseAccountResult, CloseReauthentication, DeviceSession } from './accounts-client';
import { CloseAccount, type CloseAccountOptions } from './close-account';
import { DEVICE_SESSION_SECRET, DeviceSessionStore } from './device-session-store';
import { ReauthenticationFailedError } from './errors';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

const password: CloseReauthentication = { password: 'correct horse battery' };

/** A signed-in device: its session and keys in secure storage, a secret of another feature beside them. */
async function signedIn() {
  const storage = new MemorySecureStorage();
  await new DeviceSessionStore(storage).save(session);
  await loadOrCreateDeviceKeys(storage);
  await storage.set('mosaic.theme-of-another-feature', 'kept');
  return storage;
}

function closeWith(
  storage: MemorySecureStorage,
  answer: () => Promise<CloseAccountResult>,
  options: Partial<CloseAccountOptions> = {},
) {
  const close = vi.fn<(reauth: CloseReauthentication) => Promise<CloseAccountResult>>(answer);
  const closed = vi.fn<() => void>();
  const removeCache = vi.fn(() => Promise.resolve());
  const account = new CloseAccount({ storage, close, localData: [removeCache], onClosed: closed, ...options });
  return { account, close, closed, removeCache };
}

async function holdsTheAccountsSecrets(storage: MemorySecureStorage, held: boolean) {
  expect((await storage.get(DEVICE_SESSION_SECRET)) !== null).toBe(held);
  expect((await storage.get(DEVICE_KEYS_SECRET)) !== null).toBe(held);
  expect(await storage.get('mosaic.theme-of-another-feature')).toBe('kept');
}

describe('CloseAccount.close', () => {
  it('given the server closes the account, when the device closes it, then the device removes its secrets and local data, as signing out does (UC-08 step 5)', async () => {
    // Arrange
    const storage = await signedIn();
    const { account, close, closed, removeCache } = closeWith(storage, () => Promise.resolve({ kind: 'closed' }));

    // Act
    const result = await account.close(password);

    // Assert
    expect(result).toEqual({ kind: 'closed' });
    expect(close).toHaveBeenCalledExactlyOnceWith(password);
    await holdsTheAccountsSecrets(storage, false);
    expect(removeCache).toHaveBeenCalledOnce();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('given further secrets, when the account is closed, then they are removed too', async () => {
    // Arrange
    const storage = await signedIn();
    await storage.set('mosaic.vault-key', 'secret');
    const { account } = closeWith(storage, () => Promise.resolve({ kind: 'closed' }), {
      secrets: ['mosaic.vault-key'],
    });

    // Act
    await account.close(password);

    // Assert
    expect(await storage.get('mosaic.vault-key')).toBeNull();
  });

  it('given the password is answered with a challenge, when the device closes the account, then nothing is removed yet', async () => {
    // Arrange
    const storage = await signedIn();
    const challenge: CloseAccountResult = { kind: 'challenge', challengeToken: 'challenge', methods: ['App'] };
    const { account, closed, removeCache } = closeWith(storage, () => Promise.resolve(challenge));

    // Act
    const result = await account.close(password);

    // Assert
    expect(result).toEqual(challenge);
    await holdsTheAccountsSecrets(storage, true);
    expect(removeCache).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });

  it.each<[string, Error]>([
    ['the re-authentication fails (AF-01)', new ReauthenticationFailedError('password-wrong', 'wrong')],
    ['the server cannot close it or be reached (AF-03, AF-04)', new RemoteUnavailableError()],
  ])(
    'given %s, when the device closes the account, then it fails and the device keeps everything',
    async (_, error) => {
      // Arrange
      const storage = await signedIn();
      const { account, closed, removeCache } = closeWith(storage, () => Promise.reject(error));

      // Act
      const act = account.close(password);

      // Assert
      await expect(act).rejects.toBe(error);
      await holdsTheAccountsSecrets(storage, true);
      expect(removeCache).not.toHaveBeenCalled();
      expect(closed).not.toHaveBeenCalled();
    },
  );
});
