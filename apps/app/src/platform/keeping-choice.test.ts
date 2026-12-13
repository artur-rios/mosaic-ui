import { DeviceSessionStore, KEEPING_SETTING, type SecureStorage } from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import type { PreferenceStorage } from '../stores/theme-store';
import { keepingAtStart, keepKeeping } from './keeping-choice';

const HOSTED = 'https://mosaic-api.example.com';

function preferences(): PreferenceStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

describe('keepingAtStart (UC-54)', () => {
  it('given an answer kept, when the app opens, then it is the answer, whatever secure storage holds', async () => {
    // Arrange
    const prefs = preferences();
    keepKeeping(prefs, { kind: 'server', url: 'https://self-hosted.example.org' });

    // Act
    const keeping = await keepingAtStart({
      preferences: prefs,
      secureStorage: () => Promise.reject(new Error('not read')),
      serverUrl: HOSTED,
    });

    // Assert
    expect(keeping).toEqual({ kind: 'server', url: 'https://self-hosted.example.org' });
  });

  it('given a new device, when the app opens, then there is no answer: it is asked', async () => {
    // Act
    const keeping = await keepingAtStart({
      preferences: preferences(),
      secureStorage: () => Promise.resolve(new MemorySecureStorage()),
      serverUrl: HOSTED,
    });

    // Assert
    expect(keeping).toBeNull();
  });

  it("given a device signed in before the question existed, when the app opens, then it keeps the build's server and is never asked", async () => {
    // Arrange
    const prefs = preferences();
    const storage = new MemorySecureStorage();
    await new DeviceSessionStore(storage).save({
      accountId: 'a',
      deviceId: 'd',
      accessToken: 't',
      accessTokenExpiresAt: '2099-01-01T00:00:00Z',
      renewalToken: 'r',
      renewalTokenExpiresAt: '2099-01-01T00:00:00Z',
    });

    // Act
    const keeping = await keepingAtStart({
      preferences: prefs,
      secureStorage: () => Promise.resolve<SecureStorage>(storage),
      serverUrl: HOSTED,
    });

    // Assert
    expect(keeping).toEqual({ kind: 'server', url: HOSTED });
    expect(JSON.parse(prefs.values.get(KEEPING_SETTING) ?? 'null')).toEqual({ kind: 'server', url: HOSTED });
  });

  it('given secure storage that cannot be opened, when the app opens, then it is asked', async () => {
    // Act
    const keeping = await keepingAtStart({
      preferences: preferences(),
      secureStorage: () => Promise.reject(new Error('no keychain')),
      serverUrl: HOSTED,
    });

    // Assert
    expect(keeping).toBeNull();
  });
});
