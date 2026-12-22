import { describe, expect, it } from 'vitest';

import { MemorySecureStorage } from '../testing/memory-secure-storage';
import type { DeviceSession } from './accounts-client';
import { DEVICE_SESSION_SECRET, DeviceSessionStore } from './device-session-store';

const session: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-token',
  accessTokenExpiresAt: '2026-12-04T12:15:00Z',
  renewalToken: 'renewal-token',
  renewalTokenExpiresAt: '2027-01-03T12:00:00Z',
};

describe('DeviceSessionStore', () => {
  it('given a saved session, when loaded, then is the same session, kept in secure storage', async () => {
    // Arrange
    const storage = new MemorySecureStorage();
    const store = new DeviceSessionStore(storage);

    // Act
    await store.save(session);
    const loaded = await store.load();

    // Assert
    expect(loaded).toEqual(session);
    expect(await storage.get(DEVICE_SESSION_SECRET)).not.toBeNull();
  });

  it('given no session, when loaded, then is null', async () => {
    // Act
    const loaded = await new DeviceSessionStore(new MemorySecureStorage()).load();

    // Assert
    expect(loaded).toBeNull();
  });

  it.each([
    ['not JSON', 'not json'],
    ['a session without its renewal token', JSON.stringify({ ...session, renewalToken: undefined })],
  ])('given %s stored, when loaded, then is null', async (_case, stored) => {
    // Arrange
    const storage = new MemorySecureStorage();
    await storage.set(DEVICE_SESSION_SECRET, stored);

    // Act
    const loaded = await new DeviceSessionStore(storage).load();

    // Assert
    expect(loaded).toBeNull();
  });

  it('given a saved session, when cleared, then is gone', async () => {
    // Arrange
    const store = new DeviceSessionStore(new MemorySecureStorage());
    await store.save(session);

    // Act
    await store.clear();

    // Assert
    expect(await store.load()).toBeNull();
  });
});
