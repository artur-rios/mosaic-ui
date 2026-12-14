import {
  AgentDeviceRefusedError,
  AgentLastProjectError,
  DeviceManagement,
  KeyReplacementHeldError,
  NotSignedInError,
  RemoteTimeoutError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  TooManyAttemptsError,
  type AccountDevice,
  type AgentProjects,
  type AgentProjectsProgress,
  type AgentProjectsResult,
} from '@mosaic/core';
import { MemoryRemote } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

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

describe('createDevicesStore changing an agent device’s projects (UC-60)', () => {
  const AGENT = device('agent', { name: 'Claude', client: 'Cli', kind: 'Agent', projects: ['key-web'] });
  const CHOICES = {
    projects: [
      { id: 'p-web', name: 'Website', contentKeyId: 'key-web' },
      { id: 'p-api', name: 'API', contentKeyId: 'key-api' },
    ],
  };

  function withProjects(change: AgentProjects['change']) {
    const remote = new MemoryRemote();
    for (const each of [device('laptop', { current: true }), AGENT]) {
      remote.addDevice(each);
    }
    const management = new DeviceManagement({ remote: () => remote });
    const changes = vi.fn(change);
    const store = createDevicesStore({
      management: () => management,
      agentProjects: () => ({ change: changes }) as unknown as AgentProjects,
      projectChoices: () => Promise.resolve(CHOICES),
    });
    return { store, changes, remote };
  }

  const done = (result: Partial<AgentProjectsResult> = {}): Promise<AgentProjectsResult> =>
    Promise.resolve({ deviceId: 'agent', added: [], removed: [], replacements: [], ...result });

  it('given an agent device, when its projects are to be changed, then its projects are chosen already', async () => {
    // Arrange
    const { store } = withProjects(() => done());
    await store.getState().load();

    // Act
    store.getState().changeProjects(AGENT);

    // Assert
    expect(listed(store.getState().status).changing).toMatchObject({ chosen: ['key-web'], lastProject: false });
  });

  it('given projects chosen, when saved, then the ones added and taken are changed, with progress, and the change is said', async () => {
    // Arrange
    const progress: AgentProjectsProgress = { removal: 1, removals: 1, keyId: 'key-web', step: null };
    let during: unknown = null;
    const { store, changes } = withProjects((_deviceId, _change, onProgress) => {
      onProgress?.(progress);
      during = listed(store.getState().status).changing?.progress;
      return done({
        added: ['key-api'],
        removed: ['key-web'],
        replacements: [{ keyId: 'key-web', state: 'replaced' }],
      });
    });
    await store.getState().load();
    store.getState().changeProjects(AGENT);
    store.getState().toggleProject('key-api');
    store.getState().toggleProject('key-web');

    // Act
    await store.getState().saveProjects();

    // Assert
    expect(changes).toHaveBeenCalledWith('agent', { add: ['key-api'], remove: ['key-web'] }, expect.any(Function));
    expect(during).toEqual(progress);
    const status = listed(store.getState().status);
    expect(status.changing).toBeNull();
    expect(status.projectsChanged).toMatchObject({ name: 'Claude', result: { removed: ['key-web'] } });
  });

  it('given no project left chosen, when saved, then removing the device instead is offered and nothing changes (AF-01)', async () => {
    // Arrange
    const { store, changes } = withProjects(() => done());
    await store.getState().load();
    store.getState().changeProjects(AGENT);
    store.getState().toggleProject('key-web');

    // Act
    await store.getState().saveProjects();
    store.getState().removeInstead();

    // Assert
    expect(changes).not.toHaveBeenCalled();
    const status = listed(store.getState().status);
    expect(status.changing).toBeNull();
    expect(status.confirming?.id).toBe('agent');
  });

  it('given the User declines to remove it, when cancelled, then nothing changes (AF-01)', async () => {
    // Arrange
    const { store, changes } = withProjects(() => done());
    await store.getState().load();
    store.getState().changeProjects(AGENT);
    store.getState().toggleProject('key-web');
    await store.getState().saveProjects();

    // Act
    store.getState().cancelProjects();

    // Assert
    expect(changes).not.toHaveBeenCalled();
    expect(listed(store.getState().status)).toMatchObject({ changing: null, confirming: null });
  });

  it.each<[string, Error, Partial<DevicesStatus>]>([
    ['its last project, said by the remote', new AgentLastProjectError(), {}],
    ['the server unreachable', new RemoteUnavailableError({ cause: new TypeError('fetch failed') }), {}],
    [
      'another device replacing the keys',
      new KeyReplacementHeldError({ deviceId: 'phone', deviceName: 'Phone', expiresAt: new Date() }),
      {},
    ],
  ])('given %s, when saved, then it is said and nothing changes', async (_case, error) => {
    // Arrange
    const { store } = withProjects(() => Promise.reject(error));
    await store.getState().load();
    store.getState().changeProjects(AGENT);
    store.getState().toggleProject('key-api');

    // Act
    await store.getState().saveProjects();

    // Assert
    const status = listed(store.getState().status);
    if (error instanceof AgentLastProjectError) {
      expect(status.changing?.lastProject).toBe(true);
    } else if (error instanceof KeyReplacementHeldError) {
      expect(status.problem).toEqual({ kind: 'keys-being-replaced', deviceName: 'Phone' });
    } else {
      expect(status.problem).toEqual({ kind: 'offline' });
    }
    expect(status.projectsChanged).toBeNull();
  });
});
