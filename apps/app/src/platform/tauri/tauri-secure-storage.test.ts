import { describeSecureStorageContract } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { SecureStorageFailedError, SecureStorageUnavailableError } from '../errors';
import { TauriSecureStorage } from './tauri-secure-storage';
import { fakeKeychainCommands } from './testing/fake-tauri';

describeSecureStorageContract('TauriSecureStorage', () =>
  Promise.resolve(new TauriSecureStorage(fakeKeychainCommands())),
);

describe('TauriSecureStorage', () => {
  it('given no keychain on the system, when used, then says there is no secure storage', async () => {
    // Arrange
    const storage = new TauriSecureStorage(fakeKeychainCommands('unavailable'));

    // Act
    const act = storage.set('vault-key', 'secret');

    // Assert
    await expect(act).rejects.toThrow(SecureStorageUnavailableError);
  });

  it.each(['failed', 'invalid-name', 'something new'])(
    'given the keychain answering %s, when read, then fails as a secure storage failure',
    async (answer) => {
      // Arrange
      const storage = new TauriSecureStorage(fakeKeychainCommands(answer));

      // Act
      const act = storage.get('vault-key');

      // Assert
      await expect(act).rejects.toThrow(SecureStorageFailedError);
    },
  );

  it('given a keychain, when a secret is set, then the command gets the name and the secret', async () => {
    // Arrange
    const calls: unknown[] = [];
    const storage = new TauriSecureStorage((command, args) => {
      calls.push({ command, args });
      return Promise.resolve(null);
    });

    // Act
    await storage.set('device-session', 'token');

    // Assert
    expect(calls).toEqual([{ command: 'secure_set', args: { name: 'device-session', secret: 'token' } }]);
  });
});
