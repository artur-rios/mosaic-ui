import { describeSecureStorageContract } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createFakeKeyringAddon } from './fake-keyring-addon';
import { KeychainSecureStorage, KEYCHAIN_SERVICE, probeKeychain } from './keychain-secure-storage';

describeSecureStorageContract('KeychainSecureStorage', () =>
  Promise.resolve(new KeychainSecureStorage(createFakeKeyringAddon({ available: true }).addon)),
);

describe('KeychainSecureStorage', () => {
  it("given a secret, when stored, then is kept under the CLI's service in the Secret Service on Linux", async () => {
    // Arrange
    const fake = createFakeKeyringAddon({ available: true });
    const storage = new KeychainSecureStorage(fake.addon);

    // Act
    await storage.set('device-session', 'token');

    // Assert
    expect(fake.created).toEqual([
      { service: KEYCHAIN_SERVICE, username: 'device-session', options: { linux: { store: 'secret-service' } } },
    ]);
    expect(fake.secrets.get(`${KEYCHAIN_SERVICE}/device-session`)).toBe('token');
  });

  it.each([
    ['get', (storage: KeychainSecureStorage) => storage.get('vault-key')],
    ['set', (storage: KeychainSecureStorage) => storage.set('vault-key', 'secret-value')],
    ['delete', (storage: KeychainSecureStorage) => storage.delete('vault-key')],
  ])(
    'given a keychain that fails, when calling %s, then fails as unavailable without the secret',
    async (_method, call) => {
      // Arrange
      const storage = new KeychainSecureStorage(createFakeKeyringAddon({ available: false }).addon);

      // Act
      const act = call(storage);

      // Assert
      await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
      await expect(act).rejects.not.toThrow(/secret-value/u);
    },
  );
});

describe('probeKeychain', () => {
  it('given a working keychain, when probed, then answers true', async () => {
    // Act
    const available = await probeKeychain(createFakeKeyringAddon({ available: true }).addon);

    // Assert
    expect(available).toBe(true);
  });

  it('given no keychain, when probed, then answers false', async () => {
    // Act
    const available = await probeKeychain(createFakeKeyringAddon({ available: false }).addon);

    // Assert
    expect(available).toBe(false);
  });

  it('given an add-on whose entries cannot even be made, when probed, then answers false', async () => {
    // Arrange
    const addon = {
      AsyncEntry: function AsyncEntry() {
        throw new Error("Couldn't access platform storage");
      },
    };

    // Act
    const available = await probeKeychain(addon as never);

    // Assert
    expect(available).toBe(false);
  });
});
