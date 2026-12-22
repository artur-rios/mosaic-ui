import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  NotSignedInError,
  PassphraseMismatchError,
  RemoteEnvelopeChangedError,
  RemoteUnavailableError,
  SessionEndedError,
  VaultCreation,
  VaultKeyStore,
  VaultUnlock,
  type DeviceSession,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { changePassphrase, formatChangePassphrase } from './change-passphrase';

const PASSPHRASE = 'a long and quiet river';
const NEW_PASSPHRASE = 'a bright and windy hill at dawn';
const LIGHT = { opsLimit: 1, memLimit: 8192 };

const STORED: DeviceSession = {
  accountId: 'account',
  deviceId: 'device',
  accessToken: 'access-1',
  accessTokenExpiresAt: '2999-01-01T00:00:00Z',
  renewalToken: 'renewal-1',
  renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
};

/** A terminal whose answers are `typed`, one per question, and whose standard input is `stdin`. */
function terminalOf(options: { interactive: boolean; typed?: string[]; stdin?: string }) {
  const typed = [...(options.typed ?? [])];
  const asked: { question: string; hidden: boolean }[] = [];
  const readStdin = vi.fn<() => Promise<string>>(() => Promise.resolve(options.stdin ?? ''));
  const terminal: Terminal = {
    interactive: options.interactive,
    ask: (question, askOptions) => {
      asked.push({ question, hidden: askOptions?.hidden === true });
      return Promise.resolve(typed.shift() ?? '');
    },
    readStdin,
  };
  return { terminal, asked, readStdin };
}

interface Setup {
  stored?: DeviceSession | null;
  /** What this CLI holds: the vault's keys (an unlocked full device), an agent's keys, or none. */
  holds?: 'vault' | 'agent' | 'nothing';
  server?: boolean;
  keychain?: boolean;
  terminal?: Terminal;
}

/** A vault created on `remote` with PASSPHRASE, and a CLI signed in to its account holding what `holds` says. */
async function setup({
  stored = STORED,
  holds = 'vault',
  server = true,
  keychain = true,
  terminal = terminalOf({ interactive: false }).terminal,
}: Setup = {}) {
  const remote = new MemoryRemote();
  const storage = new MemorySecureStorage();
  const created = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(created), limits: LIGHT });
  await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();
  const keys = await created.load();
  if (keys === null) {
    throw new Error('The vault was not created.');
  }
  if (holds === 'vault') {
    await new VaultKeyStore(storage).save(keys);
  }
  if (holds === 'agent') {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['project', new Uint8Array(32)]]) });
  }
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  remote.calls.length = 0;
  const services = createFakeServices({
    terminal,
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    vaultRemote: server ? () => remote : null,
    chooseSecureStorage: () =>
      Promise.resolve(
        keychain
          ? { keychain: 'available', backend: 'keychain', storage }
          : { keychain: 'unavailable', backend: 'none', storage: null },
      ),
  });
  return { services, remote, storage, keys };
}

/** Whether `passphrase` unlocks the remote's vault on another device (UC-10). */
async function unlocks(remote: MemoryRemote, passphrase: string): Promise<boolean> {
  const unlock = new VaultUnlock({
    remote: () => remote,
    keys: () => Promise.resolve(new VaultKeyStore(new MemorySecureStorage())),
  });
  try {
    await unlock.unlock(passphrase);
    return true;
  } catch {
    return false;
  }
}

const warnNothing = () => undefined;

describe('changePassphrase', () => {
  it('given the current and the new passphrase on standard input, when changed, then the new one unlocks the vault on another device and the old one no longer does (UC-12 main flow)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `${PASSPHRASE}\n${NEW_PASSPHRASE}\n` });
    const { services, remote, storage, keys } = await setup({ terminal });

    // Act
    const report = await changePassphrase(
      services,
      { passphraseStdin: true, input: false, limits: LIGHT },
      warnNothing,
    );

    // Assert
    expect(report).toEqual({ changed: true });
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
    expect(await unlocks(remote, PASSPHRASE)).toBe(false);
    // This CLI keeps the vault key it holds (step 5).
    expect(await new VaultKeyStore(storage).load()).toEqual(keys);
  });

  it('given standard input with Windows line ends and no final one, when changed, then reads the two lines', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `${PASSPHRASE}\r\n${NEW_PASSPHRASE}` });
    const { services, remote } = await setup({ terminal });

    // Act
    await changePassphrase(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it.each([
    ['one line', `${PASSPHRASE}\n`],
    ['three lines', `${PASSPHRASE}\n${NEW_PASSPHRASE}\n${NEW_PASSPHRASE}\n`],
    ['nothing', ''],
  ])(
    'given %s on standard input, when changed, then fails as a usage error saying what it holds, without reaching the server',
    async (_case, stdin) => {
      // Arrange
      const { terminal } = terminalOf({ interactive: false, stdin });
      const { services, remote } = await setup({ terminal });

      // Act
      const act = changePassphrase(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

      // Assert
      await expect(act).rejects.toThrow(UsageError);
      await expect(act).rejects.toThrow(
        'Standard input holds two lines with --passphrase-stdin: the current vault passphrase, then the new one.',
      );
      expect(remote.calls).toEqual([]);
    },
  );

  it('given a terminal, when changed, then asks for the current passphrase and the new one twice, without echo', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true, typed: [PASSPHRASE, NEW_PASSPHRASE, NEW_PASSPHRASE] });
    const { services, remote } = await setup({ terminal });

    // Act
    const report = await changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    expect(report).toEqual({ changed: true });
    expect(asked).toEqual([
      { question: 'Current vault passphrase: ', hidden: true },
      { question: 'New vault passphrase: ', hidden: true },
      { question: 'Repeat the new vault passphrase: ', hidden: true },
    ]);
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given new entries that differ at a terminal, when changed, then warns and asks for the new one twice again (AF-02)', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({
      interactive: true,
      typed: [PASSPHRASE, NEW_PASSPHRASE, 'a bright and windy hill', NEW_PASSPHRASE, NEW_PASSPHRASE],
    });
    const { services, remote } = await setup({ terminal });
    const warn = vi.fn<(code: string, message: string) => void>();

    // Act
    await changePassphrase(services, { input: true, limits: LIGHT }, warn);

    // Assert
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'passphrase-mismatch',
      'The two new passphrases are not the same. Type the new one twice again.',
    );
    expect(asked.map((question) => question.question)).toEqual([
      'Current vault passphrase: ',
      'New vault passphrase: ',
      'Repeat the new vault passphrase: ',
      'New vault passphrase: ',
      'Repeat the new vault passphrase: ',
    ]);
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given an empty new passphrase at a terminal, when changed, then warns and asks again (AF-02)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: true, typed: [PASSPHRASE, '', '', NEW_PASSPHRASE, NEW_PASSPHRASE] });
    const { services } = await setup({ terminal });
    const warn = vi.fn<(code: string, message: string) => void>();

    // Act
    await changePassphrase(services, { input: true, limits: LIGHT }, warn);

    // Assert
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'passphrase-empty',
      'Choose a new vault passphrase: it cannot be empty.',
    );
  });

  it('given new entries that differ three times, when changed, then gives up and nothing changes', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: true, typed: [PASSPHRASE, 'a', 'b', 'c', 'd', 'e', 'f'] });
    const { services, remote } = await setup({ terminal });

    // Act
    const act = changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(PassphraseMismatchError);
    expect(remote.calls).toEqual([]);
  });

  it('given a wrong current passphrase, when changed, then fails saying nothing changed (AF-01)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `a long and quiet rivers\n${NEW_PASSPHRASE}\n` });
    const { services, remote } = await setup({ terminal });

    // Act
    const act = changePassphrase(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'vault-secret-wrong',
      message: 'This is not the current vault passphrase. Nothing changed.',
    });
    expect(await unlocks(remote, PASSPHRASE)).toBe(true);
  });

  it('given an empty current passphrase, when changed, then fails as a usage error without reaching the server', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `\n${NEW_PASSPHRASE}\n` });
    const { services, remote } = await setup({ terminal });

    // Act
    const act = changePassphrase(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'current-passphrase-empty' });
    expect(remote.calls).toEqual([]);
  });

  it.each([
    ['--no-input', terminalOf({ interactive: true }), false],
    ['no terminal', terminalOf({ interactive: false }), true],
  ])(
    'given %s without --passphrase-stdin, when changed, then fails naming the option without asking or reading (FR-CL-10)',
    async (_case, { terminal, asked, readStdin }, input) => {
      // Arrange
      const { services } = await setup({ terminal });

      // Act
      const act = changePassphrase(services, { input, limits: LIGHT }, warnNothing);

      // Assert
      await expect(act).rejects.toThrow(UsageError);
      await expect(act).rejects.toThrow(
        'The vault passphrases are missing: pass the current one and the new one on standard input, one per line, with --passphrase-stdin.',
      );
      expect(asked).toEqual([]);
      expect(readStdin).not.toHaveBeenCalled();
    },
  );

  it('given a CLI that holds no vault key, when changed, then fails saying to unlock it first, without asking', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const { services } = await setup({ terminal, holds: 'nothing' });

    // Act
    const act = changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'vault-locked',
      message: 'This CLI does not hold the vault key: unlock the vault with `mosaic vault unlock` first.',
    });
    expect(asked).toEqual([]);
  });

  it('given an agent device, when changed, then fails as refused, without asking', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const { services } = await setup({ terminal, holds: 'agent' });

    // Act
    const act = changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot change the vault passphrase. Use a full device.');
    expect(asked).toEqual([]);
  });

  it('given the server cannot be reached, when changed, then says changing needs it and that nothing changed (AF-03)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `${PASSPHRASE}\n${NEW_PASSPHRASE}\n` });
    const { services, remote } = await setup({ terminal });
    remote.failNext('getEnvelopes', new RemoteUnavailableError());

    // Act
    const act = changePassphrase(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'remote-unavailable',
      message: 'Changing the vault passphrase needs the server, which cannot be reached right now. Nothing changed.',
    });
  });

  it('given another device changed the passphrase meanwhile, when changed, then fails saying so', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `${PASSPHRASE}\n${NEW_PASSPHRASE}\n` });
    const { services, remote } = await setup({ terminal });
    remote.failNext('replacePassphraseEnvelope', new RemoteEnvelopeChangedError());

    // Act
    const act = changePassphrase(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(RemoteEnvelopeChangedError);
  });

  it('given a CLI that is not signed in, when changed, then fails asking to sign in', async () => {
    // Arrange
    const { services } = await setup({ stored: null });

    // Act
    const act = changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(NotSignedInError);
  });

  it('given no server, when changed, then fails naming the setting', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
    await expect(act).rejects.toThrow('MOSAIC_CLI_SERVER_URL');
  });

  it('given no keychain, when changed, then fails as secure storage unavailable', async () => {
    // Arrange
    const { services } = await setup({ keychain: false });

    // Act
    const act = changePassphrase(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
  });
});

describe('formatChangePassphrase', () => {
  it('given a change, when formatted, then says it changed on every device, which keep their keys, with the warning (FR-VK-05)', () => {
    // Act
    const text = formatChangePassphrase();

    // Assert
    expect(text).toBe(
      'The vault passphrase changed on every device. Your devices keep their keys, so none of them asks for it: use the new passphrase to unlock the vault on a new device.\n' +
        'If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.',
    );
  });
});
