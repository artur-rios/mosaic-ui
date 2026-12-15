import { FolderRemote, LocalDeviceStore, type FetchLike, type VaultStore } from '@mosaic/core';
import { MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import type { RemoteFolders } from './remote-folders';
import { createAppServices } from './services';
import { memoryPlatform } from './testing/memory-platform';

// UC-56 in the Windows and Linux apps: the vault synced through a folder on this computer, with no account.

const BUILD: BuildConfig = {
  serverUrl: 'https://mosaic-api.example.com',
  googleClientId: null,
  googleDesktopClientId: null,
  googleDesktopClientSecret: null,
  dropboxAppKey: null,
  dropboxTestApiUrl: null,
  microsoftClientId: null,
};

const FOLDER = '/home/ada/Sync';
const PASSPHRASE = 'correct horse battery staple';

function remoteFoldersOver(files: VaultStore) {
  const watchers = new Set<() => void>();
  const folders: RemoteFolders = {
    choose: () => Promise.resolve({ kind: 'cancelled' }),
    open: (path) => {
      if (path !== FOLDER) {
        throw new Error(`Another folder was opened: ${path}`);
      }
      return files;
    },
    watch: (_, onChange) => {
      watchers.add(onChange);
      return Promise.resolve(() => watchers.delete(onChange));
    },
  };
  return { folders, watchers };
}

/** The desktop app on this computer, keeping its vault through the folder `files`. */
function desktopApp(files: VaultStore) {
  const fetch = vi.fn<FetchLike>(() => Promise.reject(new Error('nothing is sent')));
  const storage = new MemorySecureStorage();
  const { folders, watchers } = remoteFoldersOver(files);
  const services = createAppServices({
    version: '0.1.0',
    buildConfig: BUILD,
    keeping: { kind: 'folder', path: FOLDER },
    platform: memoryPlatform('desktop', {
      fetch,
      openSecureStorage: () => Promise.resolve(storage),
      remoteFolders: folders,
    }),
    argon2idLimits: { opsLimit: 1, memLimit: 8192 },
  });
  return { services, storage, fetch, watchers };
}

describe('createAppServices: a vault synced through a folder (UC-56)', () => {
  it('given a folder kept, when composed, then no server is reached: no account or session, and the vault is set up, unlocked, paired and its devices managed through the folder', () => {
    // Act
    const { services } = desktopApp(new MemoryVaultStore());

    // Assert
    expect(services.keeping).toEqual({ kind: 'folder', path: FOLDER });
    expect(services.serverUrl).toBeNull();
    expect(services.server).toBeNull();
    expect(services.accounts).toBeNull();
    // No server, no plans (UC-71): the account screen, which offers them, is not shown either.
    expect(services.serverOffer).toBeNull();
    expect(services.session).toBeNull();
    expect(services.openDeviceVault).toBeNull();
    expect(services.sync).not.toBeNull();
    expect(services.remoteFolder?.path).toBe(FOLDER);
    for (const service of [
      services.vaultCreation,
      services.vaultUnlock,
      services.addDevice,
      services.joinByPairing,
      services.deviceManagement,
      services.keyReplacement,
    ]) {
      expect(service).not.toBeNull();
    }
  });

  it('given an empty folder, when the vault is created, then it is in the folder, this device made its own id and lists itself, and a second app joins with the passphrase and sees its notes', async () => {
    // Arrange
    const files = new MemoryVaultStore();
    const first = desktopApp(files);
    const second = desktopApp(files);

    // Act
    const prepared = await first.services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();
    await first.services.notes?.().create({ name: 'Groceries', folder: '' });
    await first.services.sync?.sync();
    await second.services.vaultUnlock?.().unlock(PASSPHRASE);
    await second.services.sync?.sync();

    // Assert
    expect(await files.stat('vault/envelopes')).not.toBeNull();
    expect(await new LocalDeviceStore(first.storage).load()).not.toBeNull();
    expect(await second.services.notes?.().read('Groceries.md')).toBe('');
    const devices = await new FolderRemote(files).listDevices();
    expect(devices.devices.map((device) => device.client)).toEqual(['App', 'App']);
    expect(first.fetch).not.toHaveBeenCalled();
  });

  it("given a vault with projects, when a device is added, then the vault's projects are offered to an agent device", async () => {
    // Arrange
    const { services } = desktopApp(new MemoryVaultStore());
    const prepared = await services.vaultCreation?.().prepare(PASSPHRASE, PASSPHRASE);
    await prepared?.store();
    await services.projects?.().create({ kind: 'Normal', name: 'Website' });
    await services.projects?.().create({ kind: 'Issue', name: 'App' });
    const projects = (await services.projects?.().list()) ?? [];

    // Act
    const pairable = await services.addDevice?.().pairableProjects();

    // Assert
    expect(projects).not.toHaveLength(0);
    expect(pairable?.map((project) => project.projectId).sort()).toEqual(projects.map((project) => project.id).sort());
  });

  it('given the folder watched, when it changes, then the watcher is the folder of the keeping', async () => {
    // Arrange
    const { services, watchers } = desktopApp(new MemoryVaultStore());
    const changed = vi.fn();

    // Act
    const stop = await services.remoteFolder?.watch(changed);
    for (const watcher of watchers) {
      watcher();
    }
    stop?.();

    // Assert
    expect(changed).toHaveBeenCalledOnce();
    expect(watchers.size).toBe(0);
  });
});
