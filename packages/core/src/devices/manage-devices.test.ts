import { describe, expect, it } from 'vitest';

import { AgentDeviceRefusedError } from '../accounts/errors';
import { MemoryRemote } from '../testing/memory-remote';
import type { AccountDevice, DeviceList } from './devices';
import { CurrentDeviceRemovalError, DeviceAmbiguousError, DeviceNotFoundError } from './errors';
import { deferredKeyReplacement, type KeyReplacement } from './key-replacement';
import { DeviceManagement } from './manage-devices';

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

function managing(devices: AccountDevice[], keyReplacement?: KeyReplacement) {
  const remote = new MemoryRemote();
  for (const each of devices) {
    remote.addDevice(each);
  }
  return { remote, management: new DeviceManagement({ remote: () => remote, keyReplacement }) };
}

function at(list: { devices: AccountDevice[] }, index: number): AccountDevice {
  const found = list.devices[index];
  if (found === undefined) {
    throw new Error(`The list has no device ${String(index)}.`);
  }
  return found;
}

describe('DeviceManagement', () => {
  it('given the account has devices, when they are listed, then the remote list comes back as it is', async () => {
    // Arrange
    const { management } = managing([device('laptop', { current: true }), device('phone')]);

    // Act
    const list = await management.list();

    // Assert
    expect(list.devices.map((each) => [each.id, each.current])).toEqual([
      ['laptop', true],
      ['phone', false],
    ]);
    expect(list.keysDue).toMatchObject({ vaultKey: false, contentKeyIds: [] });
  });

  it('given another full device, when it is removed, then it is off the list and the vault key replacement is deferred', async () => {
    // Arrange
    const { management } = managing([device('laptop', { current: true }), device('phone')]);
    const list = await management.list();

    // Act
    const removal = await management.remove(at(list, 1), list);

    // Assert
    expect(removal.removed).toMatchObject({ deviceId: 'phone', keysDue: { vaultKey: true, contentKeyIds: [] } });
    expect(removal.replacement).toMatchObject({ state: 'deferred', keysDue: { vaultKey: true, contentKeyIds: [] } });
    expect((await management.list()).devices.map((each) => each.id)).toEqual(['laptop']);
  });

  it('given an agent device, when it is removed, then its projects keys are the ones due', async () => {
    // Arrange
    const agent = device('agent', { kind: 'Agent', client: 'Cli', projects: ['project-1', 'project-2'] });
    const { management } = managing([device('laptop', { current: true }), agent]);
    const list = await management.list();

    // Act
    const removal = await management.remove(agent, list);

    // Assert
    expect(removal.replacement).toMatchObject({
      state: 'deferred',
      keysDue: { vaultKey: false, contentKeyIds: ['project-1', 'project-2'] },
    });
  });

  it('given the device asking, when it is removed, then it is refused before reaching the remote (AF-01)', async () => {
    // Arrange
    const { remote, management } = managing([device('laptop', { current: true }), device('phone')]);
    const list = await management.list();

    // Act
    const act = management.remove(at(list, 0), list);

    // Assert
    await expect(act).rejects.toBeInstanceOf(CurrentDeviceRemovalError);
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given an agent device asking, when it removes another device, then it is refused before reaching the remote (AF-04)', async () => {
    // Arrange
    const { remote, management } = managing([
      device('laptop'),
      device('agent', { kind: 'Agent', client: 'Cli', current: true }),
    ]);
    const list: DeviceList = { ...(await management.list()), keysDue: null };

    // Act
    const act = management.remove(at(list, 0), list);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot remove devices. Use a full device.');
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given a device removed meanwhile, when it is removed, then the remote says the account has no such device', async () => {
    // Arrange
    const { management } = managing([device('laptop', { current: true }), device('phone')]);
    const list = await management.list();
    await management.remove(at(list, 1), list);

    // Act
    const act = management.remove(at(list, 1), list);

    // Assert
    await expect(act).rejects.toBeInstanceOf(DeviceNotFoundError);
  });

  it('given a device found by its identifier, when it is looked up, then the list and the device come back', async () => {
    // Arrange
    const { management } = managing([device('laptop', { current: true }), device('phone')]);

    // Act
    const found = await management.find('phone');
    const missing = management.find('tablet');

    // Assert
    expect(found.device.name).toBe('Device phone');
    expect(found.list.devices).toHaveLength(2);
    await expect(missing).rejects.toBeInstanceOf(DeviceNotFoundError);
  });

  it('given devices whose ids share their first 8 characters, when one is looked up by the start of its id, then 8 characters name one, a start two share lists both, and fewer name the rule (FR-CL-05)', async () => {
    // Arrange
    const { management } = managing([
      device('abcd0000-0001-4000-8000-000000000000', { current: true, name: 'Laptop' }),
      device('abcd0000-0002-4000-8000-000000000000', { name: 'Phone' }),
      device('ef123456-0003-4000-8000-000000000000', { name: 'Build box' }),
    ]);

    // Act
    const one = await management.find('EF123456');
    const shared = management.find('abcd0000');
    const short = management.find('ef12');

    // Assert
    expect(one.device.name).toBe('Build box');
    await expect(shared).rejects.toBeInstanceOf(DeviceAmbiguousError);
    await expect(shared).rejects.toMatchObject({
      code: 'device-ambiguous',
      matches: [
        { id: 'abcd0000-0001-4000-8000-000000000000', kind: 'device', title: 'Laptop' },
        { id: 'abcd0000-0002-4000-8000-000000000000', kind: 'device', title: 'Phone' },
      ],
    });
    await expect(short).rejects.toMatchObject({ code: 'id-prefix-too-short' });
  });

  it('given a key replacement that replaces the keys, when a device is removed, then the removal says so', async () => {
    // Arrange
    const replaced: KeyReplacement = { afterRemoval: () => Promise.resolve({ state: 'replaced' }) };
    const { management } = managing([device('laptop', { current: true }), device('phone')], replaced);
    const list = await management.list();

    // Act
    const removal = await management.remove(at(list, 1), list);

    // Assert
    expect(removal.replacement).toEqual({ state: 'replaced' });
  });
});

describe('deferredKeyReplacement', () => {
  it('given no key is due, when a device was removed, then there is nothing to replace', async () => {
    // Act
    const outcome = await deferredKeyReplacement.afterRemoval({ vaultKey: false, contentKeyIds: [] });

    // Assert
    expect(outcome).toEqual({ state: 'none' });
  });
});
