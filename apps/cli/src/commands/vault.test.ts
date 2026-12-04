import {
  DeviceSessionStore,
  NotSignedInError,
  SessionEndedError,
  VAULT_KEYS_SECRET,
  VaultCreation,
  VaultKeyStore,
  VaultNotFoundError,
  type DeviceSession,
  type VaultKeys,
} from '@mosaic/core';
import { MemoryRemote, MemorySecureStorage } from '@mosaic/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { Terminal } from '../platform/terminal';
import type { SessionTokens } from '../services';
import { createFakeServices } from '../testing';
import { formatUnlockVault, unlockVault } from './vault';

const PASSPHRASE = 'a long and quiet river';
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
  vault?: boolean;
  server?: boolean;
  keychain?: boolean;
  terminal?: Terminal;
}

async function setup({
  stored = STORED,
  vault = true,
  server = true,
  keychain = true,
  terminal = terminalOf({ interactive: false }).terminal,
}: Setup = {}) {
  const remote = new MemoryRemote();
  let created: VaultKeys | null = null;
  if (vault) {
    const elsewhere = new VaultKeyStore(new MemorySecureStorage());
    const creation = new VaultCreation({ remote: () => remote, keys: () => Promise.resolve(elsewhere), limits: LIGHT });
    await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();
    created = await elsewhere.load();
    remote.calls.length = 0;
  }
  const storage = new MemorySecureStorage();
  if (stored !== null) {
    await new DeviceSessionStore(storage).save(stored);
  }
  const tokens: (string | null)[] = [];
  const services = createFakeServices({
    terminal,
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    vaultRemote: server
      ? (session: SessionTokens) => {
          void session.accessToken().then((token) => tokens.push(token));
          return remote;
        }
      : null,
    chooseSecureStorage: () =>
      Promise.resolve(
        keychain
          ? { keychain: 'available', backend: 'keychain', storage }
          : { keychain: 'unavailable', backend: 'none', storage: null },
      ),
  });
  return { services, remote, storage, created, tokens };
}

const warnNothing = () => undefined;

describe('unlockVault', () => {
  it('given a signed-in CLI and the passphrase on standard input, when it unlocks the vault, then it keeps the same keys as the device that created it (UC-10 main flow)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: `${PASSPHRASE}\n` });
    const { services, storage, created, tokens } = await setup({ terminal });

    // Act
    const report = await unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    expect(report).toEqual({ unlocked: true, alreadyUnlocked: false });
    const held = await new VaultKeyStore(storage).load();
    expect(held?.vaultKey).toEqual(created?.vaultKey);
    expect(held?.contentKeys).toEqual(created?.contentKeys);
    expect(held?.personalKeyId).toBe(created?.personalKeyId);
    expect(tokens).toContain('access-1');
  });

  it('given a CLI that already holds the keys, when it unlocks, then says so without asking or reading anything (FR-VK-08)', async () => {
    // Arrange
    const { terminal, readStdin } = terminalOf({ interactive: false, stdin: PASSPHRASE });
    const { services, remote } = await setup({ terminal });
    await unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);
    remote.calls.length = 0;
    readStdin.mockClear();

    // Act
    const report = await unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    expect(report).toEqual({ unlocked: true, alreadyUnlocked: true });
    expect(readStdin).not.toHaveBeenCalled();
    expect(remote.calls).toEqual([]);
  });

  it('given a wrong passphrase on standard input, when unlocking, then fails naming the recovery key and keeps nothing (AF-01)', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: 'a long and quiet rivers' });
    const { services, storage } = await setup({ terminal });

    // Act
    const act = unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({
      code: 'vault-secret-wrong',
      message:
        'This passphrase does not open the vault. If you forgot it, the recovery key opens the vault: recovering it is not available in this version yet.',
    });
    expect(await storage.get(VAULT_KEYS_SECRET)).toBeNull();
  });

  it.each<[string, Terminal]>([
    ['--no-input', terminalOf({ interactive: true }).terminal],
    ['input that is not a terminal', terminalOf({ interactive: false }).terminal],
  ])(
    'given %s without --passphrase-stdin, when unlocking, then fails naming the option without asking (FR-CL-10)',
    async (name, terminal) => {
      // Arrange
      const { services, remote } = await setup({ terminal });

      // Act
      const act = unlockVault(services, { input: name !== '--no-input' }, warnNothing);

      // Assert
      await expect(act).rejects.toMatchObject({
        code: 'usage',
        message: 'The vault passphrase is missing: pass it on standard input with --passphrase-stdin.',
      });
      expect(remote.calls).toEqual([]);
    },
  );

  it('given a terminal, when unlocking, then asks for the passphrase without echo', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true, typed: [PASSPHRASE] });
    const { services } = await setup({ terminal });

    // Act
    const report = await unlockVault(services, { input: true }, warnNothing);

    // Assert
    expect(report.alreadyUnlocked).toBe(false);
    expect(asked).toEqual([{ question: 'Vault passphrase: ', hidden: true }]);
  });

  it('given a wrong passphrase typed at a terminal, when unlocking, then warns and asks again (AF-01)', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true, typed: ['wrong', PASSPHRASE] });
    const { services, storage } = await setup({ terminal });
    const warnings: { code: string; message: string }[] = [];

    // Act
    await unlockVault(services, { input: true }, (code, message) => warnings.push({ code, message }));

    // Assert
    expect(asked).toHaveLength(2);
    expect(warnings).toEqual([
      { code: 'vault-secret-wrong', message: 'This passphrase does not open the vault. Try again.' },
    ]);
    expect(await new VaultKeyStore(storage).load()).not.toBeNull();
  });

  it('given three wrong passphrases typed, when unlocking, then gives up naming the recovery key', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true, typed: ['one', 'two', 'three', PASSPHRASE] });
    const { services } = await setup({ terminal });

    // Act
    const act = unlockVault(services, { input: true }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'vault-secret-wrong' });
    expect(asked).toHaveLength(3);
  });

  it('given an empty passphrase, when unlocking, then fails as a usage error without reaching the server', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: '\n' });
    const { services, remote } = await setup({ terminal });

    // Act
    const act = unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'usage', message: 'The vault passphrase is empty.' });
    expect(remote.calls).toEqual([]);
  });

  it('given a CLI that is not signed in, when unlocking, then fails asking to sign in, without asking for the passphrase', async () => {
    // Arrange
    const { terminal, asked } = terminalOf({ interactive: true, typed: [PASSPHRASE] });
    const { services } = await setup({ stored: null, terminal });

    // Act
    const act = unlockVault(services, { input: true }, warnNothing);

    // Assert
    await expect(act).rejects.toBeInstanceOf(NotSignedInError);
    expect(asked).toEqual([]);
  });

  it('given an account without a vault, when unlocking, then fails as no vault', async () => {
    // Arrange
    const { terminal } = terminalOf({ interactive: false, stdin: PASSPHRASE });
    const { services } = await setup({ vault: false, terminal });

    // Act
    const act = unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultNotFoundError);
  });

  it('given no server, when unlocking, then fails naming the setting', async () => {
    // Arrange
    const { services } = await setup({ server: false });

    // Act
    const act = unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'no-server' });
  });

  it('given no keychain and no key file, when unlocking, then fails as secure storage unavailable', async () => {
    // Arrange
    const { services } = await setup({ keychain: false });

    // Act
    const act = unlockVault(services, { passphraseStdin: true, input: false }, warnNothing);

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'secure-storage-unavailable' });
  });
});

describe('formatUnlockVault', () => {
  it.each([
    [false, 'The vault is unlocked: this device keeps its keys, so it does not ask for the passphrase again.'],
    [true, 'The vault is already unlocked on this device.'],
  ])('given an unlock (already: %s), when formatted, then says so', (alreadyUnlocked, said) => {
    // Act
    const text = formatUnlockVault({ unlocked: true, alreadyUnlocked });

    // Assert
    expect(text).toContain(said);
  });
});
