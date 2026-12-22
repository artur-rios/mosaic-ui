import { describe, expect, it, vi } from 'vitest';

import { DeviceSessionStore } from '../accounts/device-session-store';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { AgentKeyStore } from '../vault/agent-keys';
import { randomKey } from '../vault/vault-crypto';
import { VaultKeyStore } from '../vault/vault-keys';
import type { SyncEngine } from './sync-engine';
import { storedKeyRing, storedSigningDevice, syncHandOff } from './sync-sources';

const SESSION = {
  accountId: 'account',
  deviceId: 'device-1',
  accessToken: 'a',
  accessTokenExpiresAt: '2026-12-05T11:00:00Z',
  renewalToken: 'r',
  renewalTokenExpiresAt: '2027-01-05T11:00:00Z',
};

describe('storedKeyRing', () => {
  it('given a full device holding the vault keys, when read, then answers every content key and the personal one', async () => {
    const storage = new MemorySecureStorage();
    const personal = await randomKey();
    await new VaultKeyStore(storage).save({
      vaultKey: await randomKey(),
      personalKeyId: 'personal',
      contentKeys: new Map([['personal', personal]]),
      projectKeys: new Map(),
    });

    expect(await storedKeyRing(storage)).toEqual({
      keys: new Map([['personal', personal]]),
      personalKeyId: 'personal',
    });
  });

  it("given an agent device, when read, then answers its projects' keys and no personal key", async () => {
    const storage = new MemorySecureStorage();
    const project = await randomKey();
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['project', project]]) });

    expect(await storedKeyRing(storage)).toEqual({ keys: new Map([['project', project]]), personalKeyId: null });
  });

  it('given no keys, when read, then answers null', async () => {
    expect(await storedKeyRing(new MemorySecureStorage())).toBeNull();
  });
});

describe('storedSigningDevice', () => {
  it('given a signed-in device, when read, then answers its identifier and signing key', async () => {
    const storage = new MemorySecureStorage();
    const keys = await loadOrCreateDeviceKeys(storage);
    await new DeviceSessionStore(storage).save(SESSION);

    expect(await storedSigningDevice(storage)).toEqual({ id: 'device-1', signingPrivateKey: keys.signingPrivateKey });
  });

  it('given a signed-out device, when read, then answers null and makes no keys', async () => {
    const storage = new MemorySecureStorage();

    expect(await storedSigningDevice(storage)).toBeNull();
    expect(await storage.get('mosaic.device-keys')).toBeNull();
  });
});

describe('syncHandOff', () => {
  it('given an engine, when the vault is created or unlocked, then it syncs without being awaited', async () => {
    const sync = vi.fn(() => Promise.reject(new Error('offline')));
    const handOff = syncHandOff({ sync } as unknown as SyncEngine);

    handOff.vaultCreated();
    handOff.vaultUnlocked();

    await vi.waitFor(() => {
      expect(sync).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    ['created', 'vaultCreated', ['ensure', 'sync']],
    ['unlocked', 'vaultUnlocked', ['sync', 'ensure', 'sync']],
  ] as const)(
    'given an Inbox, when the vault is %s, then it makes the Inbox, after a first sync of a vault that exists, and syncs it up (FR-PJ-03)',
    async (_, step, expected) => {
      // Arrange
      const order: string[] = [];
      const sync = vi.fn(() => {
        order.push('sync');
        return Promise.resolve();
      });
      const ensure = vi.fn(() => {
        order.push('ensure');
        return Promise.resolve(true);
      });
      const handOff = syncHandOff({ sync } as unknown as SyncEngine, { ensure });

      // Act
      handOff[step]();

      // Assert
      await vi.waitFor(() => {
        expect(order).toEqual(expected);
      });
      expect(ensure).toHaveBeenCalledTimes(1);
    },
  );

  it('given the first sync fails, when the vault is unlocked, then the Inbox is still made, and a failure to make it is not thrown', async () => {
    // Arrange
    const sync = vi.fn(() => Promise.reject(new Error('offline')));
    const ensure = vi.fn(() => Promise.reject(new Error('records closed')));
    const handOff = syncHandOff({ sync } as unknown as SyncEngine, { ensure });

    // Act
    handOff.vaultUnlocked();

    // Assert
    await vi.waitFor(() => {
      expect(ensure).toHaveBeenCalledTimes(1);
    });
  });
});
