import {
  AgentKeyStore,
  DeviceSessionStore,
  deviceFingerprint,
  VaultKeyStore,
  type DeviceDescription,
  type DeviceSession,
} from '@mosaic/core';
import {
  FakeClock,
  MemoryPairing,
  MemorySecureStorage,
  PROJECT_A_KEY_ID,
  newDeviceKeys,
  unlockedVault,
} from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { addDevice, formatAddDevice } from './device';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

function terminalOf(options: { interactive: boolean; typed?: string[] }) {
  const typed = [...(options.typed ?? [])];
  const asked: string[] = [];
  const terminal: Terminal = {
    interactive: options.interactive,
    ask: (question) => {
      asked.push(question);
      return Promise.resolve(typed.shift() ?? '');
    },
    readStdin: () => Promise.resolve(''),
  };
  return { terminal, asked };
}

async function newDevice(): Promise<DeviceDescription> {
  const keys = await newDeviceKeys();
  return {
    name: 'Build box',
    platform: 'Linux',
    client: 'Cli',
    encryptionPublicKey: keys.encryptionPublicKey,
    signingPublicKey: keys.signingPublicKey,
  };
}

interface Setup {
  typed?: string[];
  interactive?: boolean;
  signedIn?: boolean;
  unlocked?: boolean;
  agent?: boolean;
  server?: boolean;
  projects?: string[];
  /** What happens while the CLI waits: by default, the new device asks with the code it printed. */
  meanwhile?: 'request' | 'expire';
}

async function setup({
  typed = ['y'],
  interactive = true,
  signedIn = true,
  unlocked = true,
  agent = false,
  server = true,
  projects = [],
  meanwhile = 'request',
}: Setup = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-04T12:00:00Z'));
  const pairing = new MemoryPairing({ clock });
  const storage = new MemorySecureStorage();
  if (signedIn) {
    await new DeviceSessionStore(storage).save(STORED);
  }
  if (unlocked) {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  if (agent) {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, new Uint8Array(32)]]) });
  }
  const { terminal, asked } = terminalOf({ interactive, typed });
  const warnings: { code: string; message: string }[] = [];
  const device = await newDevice();
  let waited = 0;
  const services = createFakeServices({
    terminal,
    sessions: server ? () => ({ renewSession: () => Promise.reject(new Error('Not expected.')) }) : null,
    pairingHost: server ? () => pairing : null,
    projects: { list: () => Promise.resolve(projects) },
    wait: vi.fn(async () => {
      waited += 1;
      if (waited > 1) {
        return;
      }
      if (meanwhile === 'expire') {
        clock.advance(600_001);
        return;
      }
      const code = /([2-9A-HJKMNP-Z]{4})-([2-9A-HJKMNP-Z]{4})/u.exec(warnings[0]?.message ?? '');
      await pairing.requestPairing({ code: `${code?.[1] ?? ''}${code?.[2] ?? ''}` }, device);
    }),
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
  });
  return {
    services,
    pairing,
    asked,
    warnings,
    device,
    warn: (code: string, message: string) => {
      warnings.push({ code, message });
    },
  };
}

function pairingIdOf(pairing: MemoryPairing): string {
  const opened = pairing.calls.find((call) => call.method === 'getPairing');
  return typeof opened?.args[0] === 'string' ? opened.args[0] : '';
}

describe('addDevice', () => {
  it('given an unlocked full CLI, when a device asks and the User answers y, then it prints the code, shows the device with its fingerprint, and seals the vault key to it (main flow)', async () => {
    // Arrange
    const t = await setup({ typed: ['y'] });

    // Act
    const report = await addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

    // Assert
    const fingerprint = await deviceFingerprint(t.device.encryptionPublicKey, t.device.signingPublicKey);
    expect(report).toEqual({
      approved: true,
      deviceKind: 'Full',
      requester: { name: 'Build box', platform: 'Linux', client: 'Cli' },
      fingerprint,
    });
    expect(t.warnings.map((warning) => warning.code)).toEqual(['pairing-code', 'pairing-requested']);
    expect(t.warnings[0]?.message).toMatch(/type [2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}\./u);
    expect(t.warnings[1]?.message).toContain(
      'Build box (Linux, the Mosaic CLI) asks to join your vault as a full device.',
    );
    expect(t.warnings[1]?.message).toContain(`Security code: ${fingerprint}.`);
    expect(t.warnings[1]?.message).toContain('Approve only if the new device shows the same code.');
    expect(t.asked).toEqual(['Approve this device? [y/N] ']);
    expect(t.pairing.sealedKeysOf(pairingIdOf(t.pairing))).toHaveLength(1);
  });

  it.each([[''], ['n'], ['no'], ['maybe']])(
    'given the answer %j, when asked to approve, then the pairing is declined and no key is sealed (AF-03)',
    async (answer) => {
      // Arrange
      const t = await setup({ typed: [answer] });

      // Act
      const report = await addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

      // Assert
      expect(report.approved).toBe(false);
      expect(t.pairing.calls.some((call) => call.method === 'declinePairing')).toBe(true);
      expect(t.pairing.sealedKeysOf(pairingIdOf(t.pairing))).toBeNull();
    },
  );

  it.each([
    ['--no-input', { input: false, interactive: true }],
    ['no terminal', { input: true, interactive: false }],
  ])(
    'given %s, when adding, then it fails saying approval needs a terminal, before opening a pairing (FR-CL-10)',
    async (_case, how) => {
      // Arrange
      const t = await setup({ interactive: how.interactive });

      // Act
      const adding = addDevice(t.services, { kind: 'full', project: [], input: how.input }, t.warn);

      // Assert
      await expect(adding).rejects.toMatchObject({
        code: 'usage',
        message:
          'Adding a device needs you at a terminal to approve it: run `mosaic device add` at a terminal without --no-input. No option approves it for you.',
      });
      expect(t.pairing.calls).toHaveLength(0);
    },
  );

  it('given --kind agent without projects on this device, when adding, then it fails saying one is needed (AF-07)', async () => {
    // Arrange
    const t = await setup();

    // Act
    const adding = addDevice(t.services, { kind: 'agent', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'agent-projects-required' });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given --kind agent and a project on this device, when approved, then that project key alone is sealed', async () => {
    // Arrange
    const t = await setup({ projects: ['project-a'] });

    // Act
    const report = await addDevice(t.services, { kind: 'agent', project: ['project-a'], input: true }, t.warn);

    // Assert
    expect(report.deviceKind).toBe('Agent');
    expect(t.pairing.calls.find((call) => call.method === 'openPairing')?.args).toEqual(['Agent', [PROJECT_A_KEY_ID]]);
    expect(t.warnings[1]?.message).toContain('as an agent device');
  });

  it('given a project not on this device, when adding an agent device, then it fails naming it', async () => {
    // Arrange
    const t = await setup({ projects: ['project-a'] });

    // Act
    const adding = addDevice(t.services, { kind: 'agent', project: ['nope'], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'usage', message: 'No project "nope" is on this device.' });
  });

  it('given --project with --kind full, when adding, then it fails', async () => {
    // Arrange
    const t = await setup({ projects: ['project-a'] });

    // Act
    const adding = addDevice(t.services, { kind: 'full', project: ['project-a'], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'usage', message: 'Pass --project with --kind agent.' });
  });

  it('given an unknown kind, when adding, then it fails naming the kinds', async () => {
    // Arrange
    const t = await setup();

    // Act
    const adding = addDevice(t.services, { kind: 'phone', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'usage', message: '--kind is full or agent.' });
  });

  it('given the lifetime ending before any device asks, when waiting, then it fails saying the pairing expired (AF-01)', async () => {
    // Arrange
    const t = await setup({ meanwhile: 'expire' });

    // Act
    const adding = addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'pairing-expired' });
    expect(t.asked).toEqual([]);
  });

  it('given an agent device, when adding, then it is refused', async () => {
    // Arrange
    const t = await setup({ unlocked: false, agent: true });

    // Act
    const adding = addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'agent-device-refused' });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given a full device without the vault keys, when adding, then it fails saying to unlock first', async () => {
    // Arrange
    const t = await setup({ unlocked: false });

    // Act
    const adding = addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'vault-locked' });
  });

  it('given a CLI not signed in, when adding, then it fails saying to sign in', async () => {
    // Arrange
    const t = await setup({ signedIn: false });

    // Act
    const adding = addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'not-signed-in' });
  });

  it('given no server, when adding, then it fails naming the setting', async () => {
    // Arrange
    const t = await setup({ server: false });

    // Act
    const adding = addDevice(t.services, { kind: 'full', project: [], input: true }, t.warn);

    // Assert
    await expect(adding).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('formatAddDevice', () => {
  it('given an approval, when formatted, then says the device finishes joining by itself', () => {
    // Act
    const text = formatAddDevice({
      approved: true,
      deviceKind: 'Full',
      requester: { name: 'Build box', platform: 'Linux', client: 'Cli' },
      fingerprint: 'E3J1 BB6A VS7A YMN8',
    });

    // Assert
    expect(text).toBe('Approved Build box as a full device: it finishes joining by itself.');
  });

  it('given a decline, when formatted, then says no key was handed over', () => {
    // Act
    const text = formatAddDevice({
      approved: false,
      deviceKind: 'Agent',
      requester: { name: 'Build box', platform: 'Linux', client: 'Cli' },
      fingerprint: 'E3J1 BB6A VS7A YMN8',
    });

    // Assert
    expect(text).toBe('Declined Build box: the pairing is closed and no key was handed over.');
  });
});
