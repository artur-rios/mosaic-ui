import {
  AgentDeviceRefusedError,
  CurrentDeviceRemovalError,
  DeviceNotFoundError,
  DeviceSessionStore,
  NotSignedInError,
  SessionEndedError,
  type AccountDevice,
  type DeviceSession,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { exitCodeFor, UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import {
  DeviceRemovalCancelledError,
  formatDeviceList,
  formatRemoveDevice,
  listDevices,
  removeDevice,
} from './devices';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'laptop',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

function device(id: string, overrides: Partial<AccountDevice> = {}): AccountDevice {
  return {
    id,
    name: `Device ${id}`,
    platform: 'Linux',
    client: 'Cli',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-01T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T09:30:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: new Uint8Array(32),
    ...overrides,
  };
}

const LAPTOP = device('laptop', { name: 'Laptop', current: true });
const PHONE = device('phone', { name: 'Phone', platform: 'Android', client: 'App' });
const AGENT = device('agent', { name: 'Claude', kind: 'Agent', projects: ['project-1'] });

function terminalAnswering(answer: string) {
  const ask = vi.fn<Terminal['ask']>(() => Promise.resolve(answer));
  const terminal: Terminal = { interactive: true, ask, readStdin: () => Promise.resolve('') };
  return { terminal, ask };
}

interface Setup {
  devices?: AccountDevice[];
  stored?: DeviceSession | null;
  server?: boolean;
  terminal?: Terminal;
}

async function setup({ devices = [LAPTOP, PHONE, AGENT], stored = STORED, server = true, terminal }: Setup = {}) {
  const remote = new MemoryRemote();
  for (const each of devices) {
    remote.addDevice(each);
  }
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  const services = createFakeServices({
    ...(terminal === undefined ? {} : { terminal }),
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    vaultRemote: server ? () => remote : null,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
  });
  return { services, remote, storage };
}

const warn = () => undefined;

describe('listDevices', () => {
  it('given a signed-in CLI, when it lists the devices, then each comes with its details and this one marked (step 1)', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const report = await listDevices(services, warn);

    // Assert
    expect(report).toEqual({
      devices: [
        {
          id: 'laptop',
          name: 'Laptop',
          platform: 'Linux',
          client: 'Cli',
          kind: 'Full',
          projects: null,
          projectNames: null,
          signedInAt: '2026-12-01T10:00:00.000Z',
          lastActiveAt: '2026-12-05T09:30:00.000Z',
          current: true,
        },
        expect.objectContaining({ id: 'phone', current: false }),
        expect.objectContaining({ id: 'agent', kind: 'Agent', projects: ['project-1'] }),
      ],
      keysDue: { vaultKey: false, contentKeyIds: [], retiringKeyIds: [], claim: null },
    });
  });

  it('given a removed device, when the devices are listed, then it is not among them though it still signs (UC-15)', async () => {
    // Arrange
    const { services, remote } = await setup();
    await remote.removeDevice('phone');

    // Act
    const report = await listDevices(services, warn);

    // Assert
    expect((await remote.listDevices()).removedSigners.map((signer) => signer.id)).toEqual(['phone']);
    expect(report.devices.map((each) => each.id)).toEqual(['laptop', 'agent']);
    expect(Object.keys(report)).toEqual(['devices', 'keysDue']);
  });

  it('given the list, when it is printed, then each device reads on its own lines with this one marked', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const text = formatDeviceList(await listDevices(services, warn));

    // Assert
    expect(text).toContain('Laptop (this device)');
    expect(text).toContain('  id: phone');
    expect(text).toContain('  Android · Mosaic app · full device');
    expect(text).toContain('  Linux · Mosaic CLI · agent device');
    expect(text).toContain('  projects: project-1');
    expect(text).toContain('  signed in 2026-12-01T10:00:00Z, last active 2026-12-05T09:30:00Z');
    expect(text).not.toContain('replaced');
  });

  it('given keys of removed devices due, when the list is printed, then it says to replace them (UC-59)', () => {
    // Act
    const text = formatDeviceList({ devices: [], keysDue: { vaultKey: true, contentKeyIds: [] } });

    // Assert
    expect(text).toContain(
      "The vault's keys, which removed devices held, are due to be replaced: run `mosaic keys replace` on a full device.",
    );
  });

  it('given a CLI not signed in, when it lists the devices, then it is asked to sign in', async () => {
    // Arrange
    const { services } = await setup({ stored: null });

    // Act
    const act = listDevices(services, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(NotSignedInError);
  });

  it('given no server, when it lists the devices, then it says so', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = listDevices(services, warn);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('removeDevice', () => {
  it('given --yes, when another device is removed, then it is removed without asking and its keys are due (steps 2–4)', async () => {
    // Arrange
    const { services, remote } = await setup();

    // Act
    const report = await removeDevice(services, { deviceId: 'phone', yes: true, input: false }, warn);

    // Assert
    // This CLI holds no vault key: the keys stay due for a full device (UC-59).
    expect(report).toEqual({
      removed: true,
      deviceId: 'phone',
      name: 'Phone',
      keyReplacement: 'deferred',
      keysDue: { vaultKey: true, contentKeyIds: [], retiringKeyIds: [] },
    });
    expect((await remote.listDevices()).devices.map((each) => each.id)).toEqual(['laptop', 'agent']);
  });

  it('given a person at a terminal who says yes, when a device is removed, then it was asked naming the device', async () => {
    // Arrange
    const { terminal, ask } = terminalAnswering('y');
    const { services } = await setup({ terminal });

    // Act
    const report = await removeDevice(services, { deviceId: 'phone', input: true }, warn);

    // Assert
    expect(report.removed).toBe(true);
    expect(ask).toHaveBeenCalledExactlyOnceWith(
      'Remove Phone (Android · Mosaic app · full device)? It is signed out at once, and removes its keys when it next reaches the server. [y/N] ',
    );
  });

  it('given a person at a terminal who says no, when a device is removed, then nothing is removed', async () => {
    // Arrange
    const { terminal } = terminalAnswering('n');
    const { services, remote } = await setup({ terminal });

    // Act
    const act = removeDevice(services, { deviceId: 'phone', input: true }, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(DeviceRemovalCancelledError);
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it.each([
    ['--no-input', true, false],
    ['no terminal', false, true],
  ])(
    'given %s and no --yes, when a device is removed, then it fails naming --yes and removes nothing (FR-CL-10)',
    async (_case, interactive, input) => {
      // Arrange
      const { services, remote } = await setup({
        terminal: { interactive, ask: () => Promise.reject(new Error('asked')), readStdin: () => Promise.resolve('') },
      });

      // Act
      const act = removeDevice(services, { deviceId: 'phone', input }, warn);

      // Assert
      await expect(act).rejects.toBeInstanceOf(UsageError);
      await expect(act).rejects.toThrow('Pass --yes to remove it without asking.');
      expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
    },
  );

  it('given this CLI, when it removes itself, then it is refused pointing to mosaic sign-out (AF-01)', async () => {
    // Arrange
    const { services, remote } = await setup();

    // Act
    const act = removeDevice(services, { deviceId: 'laptop', yes: true, input: false }, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(CurrentDeviceRemovalError);
    await expect(act).rejects.toThrow(
      "This is the device you are using: sign it out with `mosaic sign-out` instead. Removing is for the account's other devices.",
    );
    expect(exitCodeFor('current-device-removal')).toBe(8);
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given an agent CLI, when it removes a device, then it is refused (AF-04)', async () => {
    // Arrange
    const { services, remote } = await setup({
      devices: [device('laptop', { name: 'Laptop' }), device('agent', { kind: 'Agent', current: true })],
    });

    // Act
    const act = removeDevice(services, { deviceId: 'laptop', yes: true, input: false }, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(remote.calls.map((call) => call.method)).toEqual(['listDevices']);
  });

  it('given a device the account does not have, when it is removed, then it is not found (AF-02)', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = removeDevice(services, { deviceId: 'tablet', yes: true, input: false }, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(DeviceNotFoundError);
    expect(exitCodeFor('device-not-found')).toBe(8);
  });

  it('given an agent device removed from a CLI holding no vault key, when it is printed, then its projects keys are said to be due', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const text = formatRemoveDevice(await removeDevice(services, { deviceId: 'agent', yes: true, input: false }, warn));

    // Assert
    expect(text).toContain('Removed Claude: it is signed out, and removes its keys when it next reaches the server.');
    expect(text).toContain(
      "The removed device held its projects' keys, which are due to be replaced: run `mosaic keys replace` on a full device.",
    );
    expect(text).toContain(
      'If the device was lost or stolen, also change your account password, so it cannot be used to sign in again.',
    );
  });

  it('given --yes is not --no-input, when a device id is missing, then it is a usage error', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = removeDevice(services, { deviceId: '  ', yes: true, input: false }, warn);

    // Assert
    await expect(act).rejects.toBeInstanceOf(UsageError);
  });
});
