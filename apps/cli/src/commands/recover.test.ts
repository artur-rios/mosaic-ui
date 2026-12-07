import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  formatRecoveryKey,
  generateRecoveryKey,
  NotSignedInError,
  PassphraseMismatchError,
  RecoveryKeyInvalidError,
  RemoteEnvelopeChangedError,
  RemoteUnavailableError,
  SessionEndedError,
  VAULT_KEYS_SECRET,
  VaultCreation,
  VaultKeyStore,
  VaultUnlock,
  type DeviceSession,
  inboxIdentity,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { UsageError } from '../output';
import type { Terminal } from '../platform/terminal';
import { createFakeServices } from '../testing';
import { formatRecoverVault, recoverVault } from './recover';

const FORGOTTEN = 'a long and quiet river';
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
  /** What this CLI holds: nothing yet (a CLI joining the vault), or an agent's keys. */
  holds?: 'agent' | 'nothing';
  server?: boolean;
  keychain?: boolean;
  terminal?: Terminal;
}

/**
 * A vault created on `remote` with FORGOTTEN on another device, its recovery key, and a CLI signed in to its account
 * holding what `holds` says.
 */
async function setup({
  stored = STORED,
  holds = 'nothing',
  server = true,
  keychain = true,
  terminal = terminalOf({ interactive: false }).terminal,
}: Setup = {}) {
  const remote = new MemoryRemote();
  const storage = new MemorySecureStorage();
  const created = new VaultKeyStore(new MemorySecureStorage());
  const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(created), limits: LIGHT });
  const prepared = await creation.prepare(FORGOTTEN, FORGOTTEN);
  const recoveryKey = prepared.recoveryKey;
  await prepared.store();
  const keys = await created.load();
  if (keys === null) {
    throw new Error('The vault was not created.');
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
  return { services, remote, storage, keys, recoveryKey };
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
const CANNOT_BE_RECOVERED =
  'Without the vault passphrase or its recovery key, the vault cannot be recovered, by you or by Mosaic.';

describe('recoverVault', () => {
  it('given the recovery key and a new passphrase on standard input, when recovered, then this CLI keeps the vault keys and the new passphrase unlocks the vault on another device, the forgotten one no longer (UC-13 main flow)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: 'placeholder' });
    const { services, remote, storage, keys, recoveryKey } = await setup({ terminal });
    terminal.readStdin = () => Promise.resolve(`${recoveryKey}\n${NEW_PASSPHRASE}\n`);

    // Act
    const report = await recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    expect(report).toEqual({ recovered: true });
    expect((await new VaultKeyStore(storage).load())?.vaultKey).toEqual(keys.vaultKey);
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
    expect(await unlocks(remote, FORGOTTEN)).toBe(false);
  });

  it('given a vault without an Inbox, when recovered, then this CLI makes the Inbox, its key held for it (FR-PJ-03)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: 'placeholder' });
    const { services, remote, storage, keys, recoveryKey } = await setup({ terminal });
    terminal.readStdin = () => Promise.resolve(`${recoveryKey}\n${NEW_PASSPHRASE}\n`);

    // Act
    await recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    const identity = await inboxIdentity(keys.vaultKey);
    const held = await new VaultKeyStore(storage).load();
    expect(held?.projectKeys.get(identity.projectId)).toBe(identity.keyId);
    expect(held?.contentKeys.has(identity.keyId)).toBe(true);
    expect(remote.calls.map((call) => call.method)).toContain('getItem');
  });

  it('given the recovery key in lower case with spaces and Windows line ends, when recovered, then reads it as the same key', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false });
    const { services, remote, recoveryKey } = await setup({ terminal });
    const typed = recoveryKey.toLowerCase().replaceAll('-', ' ');
    terminal.readStdin = () => Promise.resolve(`${typed}\r\n${NEW_PASSPHRASE}`);

    // Act
    await recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it.each([
    ['one line', 'KEY\n'],
    ['three lines', `KEY\n${NEW_PASSPHRASE}\n${NEW_PASSPHRASE}\n`],
    ['nothing', ''],
  ])(
    'given %s on standard input, when recovered, then fails as a usage error saying what it holds, without reaching the server',
    async (_case, stdin) => {
      // Arrange
      const { terminal } = terminalOf({ interactive: false });
      const { services, remote, recoveryKey } = await setup({ terminal });
      terminal.readStdin = () => Promise.resolve(stdin.replace('KEY', recoveryKey));

      // Act
      const act = recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

      // Assert
      await expect(act).rejects.toThrow(UsageError);
      await expect(act).rejects.toThrow(
        'Standard input holds two lines with --passphrase-stdin: the recovery key, then the new vault passphrase.',
      );
      expect(remote.calls).toEqual([]);
    },
  );

  it('given a terminal, when recovered, then asks for the recovery key and the new passphrase twice, without echo', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const { services, remote, recoveryKey } = await setup({ terminal });
    const answers = [recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE];
    terminal.ask = (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(answers.shift() ?? '');
    };

    // Act
    const report = await recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    expect(report).toEqual({ recovered: true });
    expect(asked).toEqual([
      { question: 'Recovery key: ', hidden: true },
      { question: 'New vault passphrase: ', hidden: true },
      { question: 'Repeat the new vault passphrase: ', hidden: true },
    ]);
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given text that is not a recovery key typed at a terminal, when recovered, then warns and asks for it again before the passphrase (AF-01)', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const { services, remote, recoveryKey } = await setup({ terminal });
    const answers = ['not my recovery key', recoveryKey, NEW_PASSPHRASE, NEW_PASSPHRASE];
    terminal.ask = (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(answers.shift() ?? '');
    };
    const warn = vi.fn<(code: string, message: string) => void>();

    // Act
    await recoverVault(services, { input: true, limits: LIGHT }, warn);

    // Assert
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'recovery-key-invalid',
      'This is not a recovery key: it has 32 letters and digits, in groups of four. Type it again.',
    );
    expect(asked.map((question) => question.question)).toEqual([
      'Recovery key: ',
      'Recovery key: ',
      'New vault passphrase: ',
      'Repeat the new vault passphrase: ',
    ]);
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given text that is not a recovery key typed three times, when recovered, then gives up without asking for a passphrase or reaching the server', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true, typed: ['one', '', 'three', 'four'] });
    const { services, remote } = await setup({ terminal });

    // Act
    const act = recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(RecoveryKeyInvalidError);
    expect(asked).toHaveLength(3);
    expect(remote.calls).toEqual([]);
  });

  it('given new entries that differ at a terminal, when recovered, then warns and asks for the new one twice again (AF-02)', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const { services, remote, recoveryKey } = await setup({ terminal });
    const answers = [recoveryKey, NEW_PASSPHRASE, 'a bright and windy hill', '', '', NEW_PASSPHRASE, NEW_PASSPHRASE];
    terminal.ask = (question, options) => {
      asked.push({ question, hidden: options?.hidden === true });
      return Promise.resolve(answers.shift() ?? '');
    };
    const warn = vi.fn<(code: string, message: string) => void>();

    // Act
    await recoverVault(services, { input: true, limits: LIGHT }, warn);

    // Assert
    expect(warn.mock.calls).toEqual([
      ['passphrase-mismatch', 'The two new passphrases are not the same. Type the new one twice again.'],
      ['passphrase-empty', 'Choose a new vault passphrase: it cannot be empty.'],
    ]);
    expect(asked).toHaveLength(7);
    expect(await unlocks(remote, NEW_PASSPHRASE)).toBe(true);
  });

  it('given new entries that differ three times, when recovered, then gives up and nothing reaches the server', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: true });
    const { services, remote, recoveryKey } = await setup({ terminal });
    const answers = [recoveryKey, 'a', 'b', 'c', 'd', 'e', 'f'];
    terminal.ask = () => Promise.resolve(answers.shift() ?? '');

    // Act
    const act = recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(PassphraseMismatchError);
    expect(remote.calls).toEqual([]);
  });

  it('given a well-formed recovery key that is not this vault’s, when recovered, then fails saying so and that the vault cannot be recovered without them, and nothing changes (AF-01)', async () => {
    // Arrange
    const another = formatRecoveryKey(await generateRecoveryKey());
    const { terminal } = terminalOf({ interactive: false, stdin: `${another}\n${NEW_PASSPHRASE}\n` });
    const { services, remote, storage } = await setup({ terminal });

    // Act
    const act = recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'vault-secret-wrong',
      message: `This recovery key does not open the vault. Nothing changed. ${CANNOT_BE_RECOVERED}`,
    });
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(await unlocks(remote, FORGOTTEN)).toBe(true);
  });

  it('given text that is not a recovery key on standard input, when recovered, then fails as not a recovery key without reaching the server (AF-01)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `${FORGOTTEN}\n${NEW_PASSPHRASE}\n` });
    const { services, remote } = await setup({ terminal });

    // Act
    const act = recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'recovery-key-invalid' });
    expect(remote.calls).toEqual([]);
  });

  it.each([
    ['--no-input', terminalOf({ interactive: true }), false],
    ['no terminal', terminalOf({ interactive: false }), true],
  ])(
    'given %s without --passphrase-stdin, when recovered, then fails naming the option without asking or reading (FR-CL-10)',
    async (_case, { terminal, asked, readStdin }, input) => {
      // Arrange
      const { services } = await setup({ terminal });

      // Act
      const act = recoverVault(services, { input, limits: LIGHT }, warnNothing);

      // Assert
      await expect(act).rejects.toThrow(UsageError);
      await expect(act).rejects.toThrow(
        'The recovery key and the new vault passphrase are missing: pass them on standard input, one per line, with --passphrase-stdin.',
      );
      expect(asked).toEqual([]);
      expect(readStdin).not.toHaveBeenCalled();
    },
  );

  it('given an agent device, when recovered, then fails as refused, without asking', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true });
    const { services } = await setup({ terminal, holds: 'agent' });

    // Act
    const act = recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot recover the vault. Use a full device.');
    expect(asked).toEqual([]);
  });

  it('given the server cannot be reached, when recovered, then says recovery needs it and that nothing changed (AF-03)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false });
    const { services, remote, recoveryKey } = await setup({ terminal });
    terminal.readStdin = () => Promise.resolve(`${recoveryKey}\n${NEW_PASSPHRASE}\n`);
    remote.failNext('getEnvelopes', new RemoteUnavailableError());

    // Act
    const act = recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'remote-unavailable',
      message: 'Recovering the vault needs the server, which cannot be reached right now. Nothing changed.',
    });
  });

  it('given another device changed the passphrase meanwhile, when recovered, then fails saying so, keeps nothing and changes nothing', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false });
    const { services, remote, storage, recoveryKey } = await setup({ terminal });
    terminal.readStdin = () => Promise.resolve(`${recoveryKey}\n${NEW_PASSPHRASE}\n`);
    remote.failNext('replacePassphraseEnvelope', new RemoteEnvelopeChangedError());

    // Act
    const act = recoverVault(services, { passphraseStdin: true, input: false, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'remote-envelope-changed',
      message:
        'The vault passphrase was changed on another device meanwhile. Nothing changed: unlock the vault with the passphrase now current, or run `mosaic vault recover` again.',
    });
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
    expect(await unlocks(remote, FORGOTTEN)).toBe(true);
  });

  it('given a CLI that is not signed in, when recovered, then fails asking to sign in', async () => {
    // Arrange
    const { services } = await setup({ stored: null });

    // Act
    const act = recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toThrow(NotSignedInError);
  });

  it('given no server, when recovered, then fails naming the setting', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
    await expect(act).rejects.toThrow('MOSAIC_CLI_SERVER_URL');
  });

  it('given no keychain, when recovered, then fails as secure storage unavailable', async () => {
    // Arrange
    const { services } = await setup({ keychain: false });

    // Act
    const act = recoverVault(services, { input: true, limits: LIGHT }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
  });
});

describe('formatRecoverVault', () => {
  it('given a recovery, when formatted, then says the vault is recovered, reminds to keep the recovery key safe, with the warning (step 4, FR-VK-05)', () => {
    // Act
    const text = formatRecoverVault();

    // Assert
    expect(text).toBe(
      'The vault is recovered: this device keeps its keys, and the new passphrase unlocks the vault on a new device.\n' +
        'Keep your recovery key safe: it did not change, and it still opens the vault if you forget the passphrase again.\n' +
        'If you lose both the vault passphrase and the recovery key, nobody can open the vault again: not you, and not Mosaic.',
    );
  });
});
