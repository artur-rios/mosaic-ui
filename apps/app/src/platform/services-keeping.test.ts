import { LocalDeviceStore, VaultKeyStore, type FetchLike } from '@mosaic/core';
import { MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { BuildConfig } from './build-config';
import { createAppServices, THIS_DEVICE } from './services';
import { memoryPlatform } from './testing/memory-platform';

// UC-54: the vault kept on this device only, or through the server at the address chosen.

const BUILD: BuildConfig = {
  serverUrl: 'https://mosaic-api.example.com',
  googleClientId: null,
  googleDesktopClientId: null,
  googleDesktopClientSecret: null,
  dropboxAppKey: null,
  dropboxTestApiUrl: null,
  microsoftClientId: null,
};

function deviceVault() {
  const fetch = vi.fn<FetchLike>(() => Promise.reject(new Error('nothing is sent')));
  const storage = new MemorySecureStorage();
  const services = createAppServices({
    version: '0.1.0',
    buildConfig: BUILD,
    keeping: { kind: 'device' },
    platform: memoryPlatform('web', { fetch, openSecureStorage: () => Promise.resolve(storage) }),
  });
  return { services, fetch, storage };
}

describe('createAppServices: where the data is kept (UC-54)', () => {
  it('given a server chosen at another address, when its remote is used, then requests go to that address', async () => {
    // Arrange
    const fetch = vi.fn<FetchLike>(() => Promise.resolve(new Response('{"version":"1.0.0"}', { status: 200 })));
    const services = createAppServices({
      version: '0.1.0',
      buildConfig: BUILD,
      keeping: { kind: 'server', url: 'https://self-hosted.example.org' },
      platform: memoryPlatform('web', { fetch }),
    });

    // Act
    await services.server?.().about();

    // Assert
    expect(services.serverUrl).toBe('https://self-hosted.example.org');
    expect(services.keeping).toEqual({ kind: 'server', url: 'https://self-hosted.example.org' });
    expect(fetch.mock.calls[0]?.[0]).toBe('https://self-hosted.example.org/api/about');
    expect(services.openDeviceVault).toBeNull();
  });

  it("given no answer, when composed, then the build's server keeps the vault, as before", () => {
    // Act
    const services = createAppServices({ version: '0.1.0', buildConfig: BUILD, platform: memoryPlatform() });

    // Assert
    expect(services.keeping).toEqual({ kind: 'server', url: 'https://mosaic-api.example.com' });
    expect(services.serverUrl).toBe('https://mosaic-api.example.com');
  });

  it('given the vault kept on the device, when composed, then nothing reaches a server: no account, session or vault keys there', () => {
    // Act
    const { services } = deviceVault();

    // Assert
    expect(services.keeping).toEqual({ kind: 'device' });
    expect(services.serverUrl).toBeNull();
    expect(services.server).toBeNull();
    expect(services.accounts).toBeNull();
    // No server, no plans (UC-71): the account screen, which offers them, is not shown either.
    expect(services.serverOffer).toBeNull();
    expect(services.session).toBeNull();
    expect(services.account).toBeNull();
    expect(services.vaultCreation).toBeNull();
    expect(services.vaultUnlock).toBeNull();
    expect(services.addDevice).toBeNull();
    expect(services.deviceManagement).toBeNull();
    // No other device holds its keys: none is ever due (UC-59).
    expect(services.keyReplacement).toBeNull();
  });

  it("given the vault kept on the device, when opened, then the device holds the vault's keys with no passphrase, and the Inbox with its columns and Board view", async () => {
    // Arrange
    const { services, storage, fetch } = deviceVault();

    // Act
    await services.openDeviceVault?.();

    // Assert
    expect(await new VaultKeyStore(storage).load()).not.toBeNull();
    expect(await new LocalDeviceStore(storage).load()).not.toBeNull();
    const projects = await services.projects?.().list();
    expect(projects?.map((project) => [project.name, project.inbox])).toEqual([['Inbox', true]]);
    const board = await services.projects?.().board('inbox');
    expect(board?.view?.name).toBe('Board');
    expect(board?.view?.type).toBe('Board');
    expect(board?.columns.map((column) => column.name)).toEqual(['To do', 'Doing', 'Done']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('given the vault kept on the device, when opened twice, then it holds one Inbox', async () => {
    // Arrange
    const { services } = deviceVault();
    await services.openDeviceVault?.();

    // Act
    await services.openDeviceVault?.();

    // Assert
    expect(await services.projects?.().list()).toHaveLength(1);
  });

  it('given the vault kept on the device, when a task is created in the Inbox, then it is on its board, its history signed by this device, and nothing waits to sync anywhere', async () => {
    // Arrange
    const { services, storage, fetch } = deviceVault();
    await services.openDeviceVault?.();

    // Act
    const task = await services.workItems?.().createTask({ title: 'Water the plants' });

    // Assert
    const board = await services.workItems?.().taskBoard('inbox');
    expect(board?.columns[0]?.tasks.map((each) => each.title)).toEqual(['Water the plants']);
    const history = await services.history?.().itemHistory(task?.id ?? '');
    const deviceId = await new LocalDeviceStore(storage).load();
    expect(history?.entries[0]?.device).toMatchObject({ id: deviceId, name: THIS_DEVICE, agent: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('given the vault kept on the device, when an event is added, then it is on the calendar', async () => {
    // Arrange
    const { services } = deviceVault();
    await services.openDeviceVault?.();

    // Act
    await services.events?.().create({ title: 'Dentist', allDay: true, date: '2031-05-06' });

    // Assert
    const occurrences = await services.events?.().between('2031-05-01', '2031-05-31');
    expect(occurrences?.map((each) => each.title)).toEqual(['Dentist']);
  });

  it("given the vault kept on the web version's device, when composed, then subscribed calendars cannot be fetched (no server)", () => {
    // Act
    const { services } = deviceVault();

    // Assert
    expect(services.calendarFeeds).toBe('none');
  });
});
