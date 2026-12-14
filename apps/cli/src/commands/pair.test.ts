import {
  AddDevice,
  AGENT_KEYS_SECRET,
  DeviceSessionStore,
  deviceFingerprint,
  loadOrCreateDeviceKeys,
  VAULT_KEYS_SECRET,
  VaultKeyStore,
  type DeviceSession,
} from '@mosaic/core';
import { FakeClock, MemoryPairing, MemorySecureStorage, unlockedVault } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { formatPair, pair } from './pair';

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

function terminalOf(options: { interactive: boolean; typed?: string[] }) {
  // The answers are read as they are asked, so a test may add one after making the terminal.
  const typed = options.typed ?? [];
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

interface Setup {
  signedIn?: boolean;
  keychain?: boolean;
  server?: boolean;
  terminal?: Terminal;
  /** What the User does on the other device while this one waits. */
  meanwhile?: (adding: AddDevice, pairingId: string, pairing: MemoryPairing, clock: FakeClock) => Promise<void>;
}

async function setup({ signedIn = false, keychain = true, server = true, terminal, meanwhile }: Setup = {}) {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-04T12:00:00Z'));
  const pairing = new MemoryPairing({ clock });
  const adding = new AddDevice({ host: () => pairing, keys: () => Promise.resolve(vault.store) });
  const storage = new MemorySecureStorage();
  if (signedIn) {
    await new DeviceSessionStore(storage).save(STORED);
  }
  const warnings: { code: string; message: string }[] = [];
  let opened: { pairingId: string; code: string } | null = null;
  const services = createFakeServices({
    terminal: terminal ?? terminalOf({ interactive: false }).terminal,
    pairingGuest: server ? () => pairing : null,
    pairedRemote: server ? () => vault.remote : null,
    wait: vi.fn(async () => {
      if (opened !== null && meanwhile !== undefined) {
        const work = meanwhile;
        meanwhile = undefined;
        await work(adding, opened.pairingId, pairing, clock);
      }
    }),
    chooseSecureStorage: () =>
      Promise.resolve(
        keychain
          ? { keychain: 'available', backend: 'keychain', storage }
          : { keychain: 'unavailable', backend: 'none', storage: null },
      ),
  });
  return {
    services,
    storage,
    warnings,
    adding,
    pairing,
    open: async (kind: 'Full' | 'Agent' = 'Full', ids: string[] = []) => {
      const result = await adding.open(kind, ids);
      opened = { pairingId: result.pairingId, code: result.code };
      return result;
    },
    warn: (code: string, message: string) => {
      warnings.push({ code, message });
    },
  };
}

const approve = async (adding: AddDevice, pairingId: string) => {
  await adding.approve(await adding.read(pairingId));
};

describe('pair', () => {
  it('given a code and the User approving on the other device, when paired, then this CLI keeps its session and the vault keys and reports the device (main flow)', async () => {
    // Arrange
    const t = await setup({ meanwhile: approve });
    const opened = await t.open();

    // Act
    const report = await pair(t.services, { code: opened.code.toLowerCase(), input: false }, t.warn);

    // Assert
    const own = await loadOrCreateDeviceKeys(t.storage);
    const fingerprint = await deviceFingerprint(own.encryptionPublicKey, own.signingPublicKey);
    expect(report).toEqual({
      paired: true,
      accountId: expect.any(String) as string,
      deviceId: expect.any(String) as string,
      deviceKind: 'Full',
      contentKeyIds: [],
      fingerprint,
    });
    expect(t.warnings[0]?.message).toContain(`Security code: ${fingerprint}.`);
    expect((await new DeviceSessionStore(t.storage).load())?.deviceId).toBe(report.deviceId);
    expect(await new VaultKeyStore(t.storage).load()).not.toBeNull();
    expect(t.warnings.map((warning) => warning.code)).toEqual(['pairing-waiting']);
    const asked = t.pairing.calls.find((call) => call.method === 'requestPairing')?.args[1];
    expect(asked).toMatchObject({ client: 'Cli', platform: 'Linux', name: 'Mosaic CLI on Linux' });
  });

  it('given an agent pairing approved, when paired, then this CLI keeps only its projects keys and reports them', async () => {
    // Arrange
    const t = await setup({ meanwhile: approve });
    const opened = await t.open('Agent', ['a1111111-0000-4000-8000-000000000000']);

    // Act
    const report = await pair(t.services, { code: opened.code, input: false, name: 'Build box' }, t.warn);

    // Assert
    expect(report.deviceKind).toBe('Agent');
    expect(report.contentKeyIds).toEqual(['a1111111-0000-4000-8000-000000000000']);
    expect(await t.storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(await t.storage.get(AGENT_KEYS_SECRET)).not.toBeNull();
    const asked = t.pairing.calls.find((call) => call.method === 'requestPairing')?.args[1];
    expect(asked).toMatchObject({ name: 'Build box' });
  });

  it('given no code and a terminal, when paired, then asks for it', async () => {
    // Arrange
    const typed: string[] = [];
    const { terminal, asked } = terminalOf({ interactive: true, typed });
    const t = await setup({ terminal, meanwhile: approve });
    typed.push((await t.open()).code);

    // Act
    const report = await pair(t.services, { input: true }, t.warn);

    // Assert
    expect(asked).toEqual(['Pairing code from the other device: ']);
    expect(report.paired).toBe(true);
  });

  it('given no code with --no-input, when paired, then fails naming --code without asking (FR-CL-10)', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const t = await setup({ terminal });

    // Act
    const pairing = pair(t.services, { input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({
      code: 'usage',
      message: 'The pairing code is missing: pass --code.',
    });
    expect(asked).toEqual([]);
  });

  it('given text that is not a code, when paired, then fails before reaching the server', async () => {
    // Arrange
    const t = await setup();

    // Act
    const pairing = pair(t.services, { code: 'nope', input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'pairing-code-invalid' });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given this CLI signed in already, when paired, then fails saying to sign out first', async () => {
    // Arrange
    const t = await setup({ signedIn: true });

    // Act
    const pairing = pair(t.services, { code: '2345-6789', input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'already-signed-in' });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given a code that names no pairing, when paired, then fails saying so (AF-02)', async () => {
    // Arrange
    const t = await setup();

    // Act
    const pairing = pair(t.services, { code: '2345-6789', input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'pairing-not-found' });
  });

  it('given the User declining on the other device, when paired, then fails saying so and keeps nothing (AF-03)', async () => {
    // Arrange
    const t = await setup({ meanwhile: (adding, pairingId) => adding.decline(pairingId) });
    const opened = await t.open();

    // Act
    const pairing = pair(t.services, { code: opened.code, input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'pairing-declined' });
    expect(await new DeviceSessionStore(t.storage).load()).toBeNull();
  });

  it('given the lifetime ending while waiting, when paired, then fails saying the pairing expired (AF-01)', async () => {
    // Arrange
    const t = await setup({
      meanwhile: (_adding, _pairingId, _pairing, clock) => {
        clock.advance(600_001);
        return Promise.resolve();
      },
    });
    const opened = await t.open();

    // Act
    const pairing = pair(t.services, { code: opened.code, input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'pairing-expired' });
  });

  it('given no keychain, when paired, then fails before asking the server', async () => {
    // Arrange
    const t = await setup({ keychain: false });

    // Act
    const pairing = pair(t.services, { code: '2345-6789', input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
    expect(t.pairing.calls).toHaveLength(0);
  });

  it('given no server, when paired, then fails naming the setting', async () => {
    // Arrange
    const t = await setup({ server: false });

    // Act
    const pairing = pair(t.services, { code: '2345-6789', input: false }, t.warn);

    // Assert
    await expect(pairing).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('formatPair', () => {
  it('given a full device, when formatted, then says it holds the vault keys', () => {
    // Act
    const text = formatPair({
      paired: true,
      accountId: 'account',
      deviceId: 'device',
      deviceKind: 'Full',
      contentKeyIds: [],
      fingerprint: 'E3J1 BB6A VS7A YMN8',
    });

    // Assert
    expect(text).toContain('Paired: this device is device in account account, as a full device.');
    expect(text).toContain('Run `mosaic sync`.');
    expect(text).not.toContain('not available');
  });

  it('given an agent device, when formatted, then says how many projects it holds', () => {
    // Act
    const text = formatPair({
      paired: true,
      accountId: 'account',
      deviceId: 'device',
      deviceKind: 'Agent',
      contentKeyIds: ['a', 'b'],
      fingerprint: 'E3J1 BB6A VS7A YMN8',
    });

    // Assert
    expect(text).toContain('as an agent device with the keys of 2 projects');
  });
});
