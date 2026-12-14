import {
  AgentDeviceRefusedError,
  DeviceManagement,
  NotSignedInError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  TooManyAttemptsError,
  type AccountDevice,
} from '@mosaic/core';
import { MemoryRemote } from '@mosaic/core/testing';
import { describe, expect, it } from 'vitest';

import { createDevicesStore, type DevicesProblem, type DevicesStatus } from './devices-store';

function device(id: string, overrides: Partial<AccountDevice> = {}): AccountDevice {
  return {
    id,
    name: `Device ${id}`,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-01T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: new Uint8Array(32),
    ...overrides,
  };
}

function setup(devices: AccountDevice[] = [device('laptop', { current: true }), device('phone')]) {
  const remote = new MemoryRemote();
  for (const each of devices) {
    remote.addDevice(each);
  }
  const management = new DeviceManagement({ remote: () => remote });
  const store = createDevicesStore({ management: () => management });
  return { remote, store };
}

function listed(status: DevicesStatus) {
  if (status.state !== 'listed') {
    throw new Error(`The devices are ${status.state}.`);
  }
  return status;
}

function at(list: { devices: AccountDevice[] }, index: number): AccountDevice {
  const found = list.devices[index];
  if (found === undefined) {
    throw new Error(`The list has no device ${String(index)}.`);
  }
  return found;
}

describe('createDevicesStore', () => {
  it('given the account has devices, when they load, then they are listed with the device asking marked', async () => {
    // Arrange
    const { store } = setup();

    // Act
    await store.getState().load();

    // Assert
    const status = listed(store.getState().status);
    expect(status.list.devices.map((each) => [each.name, each.current])).toEqual([
      ['Device laptop', true],
      ['Device phone', false],
    ]);
    expect(status.problem).toBeNull();
  });

  it('given another device, when the User asks to remove it, then a confirmation is asked and nothing is removed yet', async () => {
    // Arrange
    const { remote, store } = setup();
    await store.getState().load();

    // Act
    store.getState().askToRemove(at(listed(store.getState().status).list, 1));

    // Assert
    expect(listed(store.getState().status).confirming?.id).toBe('phone');
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given the User confirmed, when the device is removed, then it is off the list and the deferred replacement is shown', async () => {
    // Arrange
    const { store } = setup();
    await store.getState().load();
    store.getState().askToRemove(at(listed(store.getState().status).list, 1));

    // Act
    await store.getState().confirm();

    // Assert
    const status = listed(store.getState().status);
    expect(status.list.devices.map((each) => each.id)).toEqual(['laptop']);
    expect(status.confirming).toBeNull();
    expect(status.removal).toMatchObject({
      name: 'Device phone',
      replacement: { state: 'deferred', keysDue: { vaultKey: true, contentKeyIds: [] } },
    });
  });

  it('given the User cancelled, when the confirmation closes, then nothing is removed', async () => {
    // Arrange
    const { remote, store } = setup();
    await store.getState().load();
    store.getState().askToRemove(at(listed(store.getState().status).list, 1));

    // Act
    store.getState().cancel();

    // Assert
    expect(listed(store.getState().status).confirming).toBeNull();
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given the device asking, when the User asks to remove it, then it is refused offering to sign out instead (AF-01)', async () => {
    // Arrange
    const { remote, store } = setup();
    await store.getState().load();

    // Act
    store.getState().askToRemove(at(listed(store.getState().status).list, 0));

    // Assert
    const status = listed(store.getState().status);
    expect(status.confirming).toBeNull();
    expect(status.problem).toEqual({ kind: 'current-device' });
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given a device removed meanwhile, when it is removed, then the list is read again saying it was not found (AF-02)', async () => {
    // Arrange
    const { remote, store } = setup();
    await store.getState().load();
    const phone = at(listed(store.getState().status).list, 1);
    await remote.removeDevice('phone');
    store.getState().askToRemove(phone);

    // Act
    await store.getState().confirm();

    // Assert
    const status = listed(store.getState().status);
    expect(status.problem).toEqual({ kind: 'not-found' });
    expect(status.list.devices.map((each) => each.id)).toEqual(['laptop']);
  });

  it.each<[Error, DevicesProblem]>([
    [new RemoteUnavailableError({ cause: new TypeError('fetch failed') }), { kind: 'offline' }],
    [new RemoteTimeoutError(), { kind: 'offline' }],
    [new RemoteUnavailableError(), { kind: 'unavailable' }],
    [
      new AgentDeviceRefusedError('An agent device cannot remove devices. Use a full device.'),
      { kind: 'agent-device' },
    ],
    [new TooManyAttemptsError(90), { kind: 'too-many-attempts', retryAfterSeconds: 90 }],
    [new RemoteUnauthorizedError(), { kind: 'not-signed-in' }],
  ])(
    'given the removal fails with %s, when the device is removed, then it says why and keeps the device',
    async (error, problem) => {
      // Arrange
      const { remote, store } = setup();
      await store.getState().load();
      store.getState().askToRemove(at(listed(store.getState().status).list, 1));
      remote.failNext('removeDevice', error);

      // Act
      await store.getState().confirm();

      // Assert
      const status = listed(store.getState().status);
      expect(status.problem).toEqual(problem);
      expect(status.removal).toBeNull();
      expect(status.list.devices.map((each) => each.id)).toEqual(['laptop', 'phone']);
    },
  );

  it.each<[Error, DevicesProblem]>([
    [new RemoteUnavailableError({ cause: new TypeError('fetch failed') }), { kind: 'offline' }],
    [new NotSignedInError(), { kind: 'not-signed-in' }],
  ])('given the list cannot be read (%s), when it loads, then it says why', async (error, problem) => {
    // Arrange
    const { remote, store } = setup();
    remote.failNext('listDevices', error);

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', problem });
  });

  it('given no server, when the devices load, then it says there is none', async () => {
    // Arrange
    const store = createDevicesStore({ management: null });

    // Act
    await store.getState().load();

    // Assert
    expect(store.getState().status).toEqual({ state: 'failed', problem: { kind: 'no-server' } });
  });

  it('given a removal shown, when it is dismissed or the device signs out, then it is forgotten', async () => {
    // Arrange
    const { store } = setup();
    await store.getState().load();
    store.getState().askToRemove(at(listed(store.getState().status).list, 1));
    await store.getState().confirm();

    // Act
    store.getState().dismiss();
    const dismissed = listed(store.getState().status).removal;
    store.getState().forget();

    // Assert
    expect(dismissed).toBeNull();
    expect(store.getState().status).toEqual({ state: 'loading' });
  });
});
