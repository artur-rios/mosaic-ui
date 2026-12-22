import { type FetchLike } from '@mosaic/core';
import { MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import type { PlatformKind } from './detect';
import { createAppServices } from './services';
import { memoryPlatform } from './testing/memory-platform';

// UC-17: the installed apps compare their vault folder with the index; the browser, whose vault no other app reaches,
// does not, and rebuilds its note index alone.

const BUILD: BuildConfig = {
  serverUrl: null,
  googleClientId: null,
  googleDesktopClientId: null,
  googleDesktopClientSecret: null,
  dropboxAppKey: null,
  dropboxTestApiUrl: null,
  microsoftClientId: null,
};

function deviceVault(kind: PlatformKind) {
  const vault = new MemoryVaultStore();
  const services = createAppServices({
    version: '0.1.0',
    buildConfig: BUILD,
    keeping: { kind: 'device' },
    platform: memoryPlatform(kind, {
      fetch: vi.fn<FetchLike>(() => Promise.reject(new Error('nothing is sent'))),
      openSecureStorage: () => Promise.resolve(new MemorySecureStorage()),
      openVaultStore: () => Promise.resolve(vault),
    }),
  });
  return { services, vault };
}

describe('createAppServices: outside changes (UC-17)', () => {
  it('given the desktop app with its vault open, when another app added a note, then a scan makes it a note the tree shows', async () => {
    // Arrange
    const { services, vault } = deviceVault('desktop');
    await services.openDeviceVault?.();
    vault.writeOutside('From Obsidian.md', new TextEncoder().encode('# From Obsidian\n'));

    // Act
    const report = await services.vaultScan?.scan();

    // Assert
    expect(report).toMatchObject({ status: 'done', added: ['From Obsidian.md'] });
    expect((await services.notes?.().tree())?.files.map((file) => file.path)).toEqual(['From Obsidian.md']);
    expect(services.rebuildNoteIndex).toBeNull();
  });

  it('given a vault not open on this device, when scanned, then nothing is read', async () => {
    // Arrange
    const { services, vault } = deviceVault('android');
    vault.writeOutside('A.md', new TextEncoder().encode('a'));

    // Act
    const report = await services.vaultScan?.scan();

    // Assert
    expect(report?.status).toBe('locked');
  });

  it('given the browser, when composed, then there is no scan, and the note index is rebuilt alone', async () => {
    // Arrange
    const { services } = deviceVault('web');
    await services.openDeviceVault?.();

    // Act
    await services.rebuildNoteIndex?.();

    // Assert
    expect(services.vaultScan).toBeNull();
    expect(services.vaultFolders).toBeNull();
    expect(services.rebuildNoteIndex).not.toBeNull();
  });
});
