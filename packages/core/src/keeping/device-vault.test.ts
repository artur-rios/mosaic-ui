import { describe, expect, it } from 'vitest';

import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { storedKeyRing, storedSigningDevice } from '../sync/sync-sources';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { VaultKeyStore } from '../vault/vault-keys';
import { createDeviceVault, LOCAL_DEVICE_SECRET, LocalDeviceStore, VaultKeptOnDeviceError } from './device-vault';

describe('createDeviceVault', () => {
  it('given a device with no keys, when the vault is kept on it, then it holds a vault key and a personal content key, with no passphrase', async () => {
    // Arrange
    const storage = new MemorySecureStorage();

    // Act
    await createDeviceVault(storage);

    // Assert
    const keys = await new VaultKeyStore(storage).load();
    expect(keys?.vaultKey).toHaveLength(32);
    expect(keys?.contentKeys.get(keys.personalKeyId)).toHaveLength(32);
    expect(keys?.projectKeys.size).toBe(0);
    expect(await storedKeyRing(storage)).toEqual({ keys: keys?.contentKeys, personalKeyId: keys?.personalKeyId });
  });

  it('given a device with no keys, when the vault is kept on it, then the device has its key pairs and an identifier of its own (FR-VK-17)', async () => {
    // Arrange
    const storage = new MemorySecureStorage();

    // Act
    const { deviceId } = await createDeviceVault(storage);

    // Assert
    expect(deviceId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await new LocalDeviceStore(storage).load()).toBe(deviceId);
    const device = await storedSigningDevice(storage);
    expect(device?.id).toBe(deviceId);
    expect(device?.signingPrivateKey).toEqual((await loadOrCreateDeviceKeys(storage)).signingPrivateKey);
  });

  it('given a device-only vault, when created again, then keeps its keys and identifier', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const first = await createDeviceVault(storage);
    const keys = await new VaultKeyStore(storage).load();

    // Act
    const second = await createDeviceVault(storage);

    // Assert
    expect(second.deviceId).toBe(first.deviceId);
    expect(await new VaultKeyStore(storage).load()).toEqual(keys);
  });
});

describe('storedSigningDevice', () => {
  it("given a signed-in device that once kept a vault on itself, when asked, then answers the session's device", async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new LocalDeviceStore(storage).ensure();
    await new DeviceSessionStore(storage).save({
      accountId: 'account-1',
      deviceId: 'server-device',
      accessToken: 'access',
      accessTokenExpiresAt: '2099-01-01T00:00:00Z',
      renewalToken: 'renewal',
      renewalTokenExpiresAt: '2099-01-01T00:00:00Z',
    });

    // Act
    const device = await storedSigningDevice(storage);

    // Assert
    expect(device?.id).toBe('server-device');
  });

  it('given a device with neither a session nor a device-only vault, when asked, then answers null', async () => {
    // Act
    const device = await storedSigningDevice(new MemorySecureStorage());

    // Assert
    expect(device).toBeNull();
  });
});

describe('LocalDeviceStore', () => {
  it('given what is stored is not an identifier, when loaded, then answers null', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await storage.set(LOCAL_DEVICE_SECRET, 'not json');

    // Act
    const loaded = await new LocalDeviceStore(storage).load();

    // Assert
    expect(loaded).toBeNull();
  });
});

describe('VaultKeptOnDeviceError', () => {
  it('given a vault kept on the device, when it is asked to sync, then the error says it does not sync', () => {
    // Act
    const error = new VaultKeptOnDeviceError();

    // Assert
    expect(error.code).toBe('kept-on-device');
    expect(error.message).toBe('This vault is kept on this device only: it does not sync.');
  });
});
