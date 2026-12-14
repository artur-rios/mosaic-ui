import { describe, expect, it } from 'vitest';

import { DeviceSessionStore } from '../accounts/device-session-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { AgentKeyStore } from '../vault/agent-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { LocalDeviceStore } from './device-vault';
import { keepingOfExistingInstall, parseKeeping, serializeKeeping } from './keeping';

const SESSION = {
  accountId: 'account-1',
  deviceId: 'device-1',
  accessToken: 'access',
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  renewalToken: 'renewal',
  renewalTokenExpiresAt: '2099-01-01T00:00:00Z',
};

describe('parseKeeping', () => {
  it('given a device answer serialized, when parsed, then answers it', () => {
    // Act
    const parsed = parseKeeping(serializeKeeping({ kind: 'device' }));

    // Assert
    expect(parsed).toEqual({ kind: 'device' });
  });

  it('given a server answer serialized, when parsed, then answers it with its address', () => {
    // Act
    const parsed = parseKeeping(serializeKeeping({ kind: 'server', url: 'https://mosaic.example.com' }));

    // Assert
    expect(parsed).toEqual({ kind: 'server', url: 'https://mosaic.example.com' });
  });

  it('given a folder answer serialized, when parsed, then answers it with its path (UC-56)', () => {
    // Act
    const parsed = parseKeeping(serializeKeeping({ kind: 'folder', path: '/home/ada/Sync/Mosaic' }));

    // Assert
    expect(parsed).toEqual({ kind: 'folder', path: '/home/ada/Sync/Mosaic' });
  });

  it('given a Dropbox answer serialized, when parsed, then answers it (UC-57)', () => {
    // Act
    const parsed = parseKeeping(serializeKeeping({ kind: 'dropbox' }));

    // Assert
    expect(parsed).toEqual({ kind: 'dropbox' });
  });

  it.each([
    null,
    '',
    'not json',
    '{"kind":"folder"}',
    '{"kind":"folder","path":" "}',
    '{"kind":"server"}',
    '{"kind":"server","url":""}',
    '[]',
  ])('given %j, when parsed, then answers null: the question is asked', (stored) => {
    // Act
    const parsed = parseKeeping(stored);

    // Assert
    expect(parsed).toBeNull();
  });
});

describe('keepingOfExistingInstall', () => {
  it('given a device with nothing stored, when looked at, then answers null: it is asked', async () => {
    // Act
    const keeping = await keepingOfExistingInstall(new MemorySecureStorage(), 'https://mosaic.example.com');

    // Assert
    expect(keeping).toBeNull();
  });

  it('given a signed-in device, when looked at, then answers the server at the configured address', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(SESSION);

    // Act
    const keeping = await keepingOfExistingInstall(storage, 'https://mosaic.example.com');

    // Assert
    expect(keeping).toEqual({ kind: 'server', url: 'https://mosaic.example.com' });
  });

  it("given a device holding the vault's keys, when looked at, then answers the server at the configured address", async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new VaultKeyStore(storage).save({
      vaultKey: new Uint8Array(32).fill(1),
      personalKeyId: 'key-1',
      contentKeys: new Map([['key-1', new Uint8Array(32).fill(2)]]),
      projectKeys: new Map(),
    });

    // Act
    const keeping = await keepingOfExistingInstall(storage, 'https://mosaic.example.com');

    // Assert
    expect(keeping).toEqual({ kind: 'server', url: 'https://mosaic.example.com' });
  });

  it("given an agent device holding its projects' keys, when looked at, then answers the server", async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['key-1', new Uint8Array(32).fill(2)]]) });

    // Act
    const keeping = await keepingOfExistingInstall(storage, 'https://mosaic.example.com');

    // Assert
    expect(keeping).toEqual({ kind: 'server', url: 'https://mosaic.example.com' });
  });

  it('given a device holding a device-only vault, when looked at, then answers the device', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new LocalDeviceStore(storage).ensure();

    // Act
    const keeping = await keepingOfExistingInstall(storage, 'https://mosaic.example.com');

    // Assert
    expect(keeping).toEqual({ kind: 'device' });
  });

  it('given a signed-in device and a build without a server, when looked at, then answers null: there is no address', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save(SESSION);

    // Act
    const keeping = await keepingOfExistingInstall(storage, null);

    // Assert
    expect(keeping).toBeNull();
  });

  it('given secure storage that cannot be read, when looked at, then answers null: it is asked', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    storage.get = () => Promise.reject(new Error('locked'));

    // Act
    const keeping = await keepingOfExistingInstall(storage, 'https://mosaic.example.com');

    // Assert
    expect(keeping).toBeNull();
  });
});
