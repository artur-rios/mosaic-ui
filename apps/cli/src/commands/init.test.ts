import {
  DeviceSessionStore,
  SessionEndedError,
  VaultCreation,
  type SignIn,
  type SignInResult,
  LocalDeviceStore,
  randomKey,
  VaultKeyStore,
  type Keeping,
  type RecordStore,
  type ServerCheck,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import type { Terminal } from '../platform/terminal';
import type { Services } from '../services';
import { createFakeServices } from '../testing';
import { formatInit, init, NoVaultError } from './init';
import { listProjects } from './project';

const HOSTED = 'https://mosaic-api.example.net';
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function openStore(): Promise<RecordStore> {
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  return store;
}

/** A CLI never set up: no answer kept, an empty keychain and data folder; `answers` typed at its terminal, if any. */
async function freshCli({
  answers,
  check = (address: string): Promise<ServerCheck> =>
    Promise.resolve({ outcome: 'mosaic', url: address, version: '1.4.0' }),
  overrides = {},
}: {
  answers?: string[];
  check?: (address: string) => Promise<ServerCheck>;
  overrides?: Partial<Services>;
} = {}) {
  const storage = new MemorySecureStorage();
  const store = await openStore();
  const vault = new MemoryVaultStore();
  const trash = new MemoryVaultStore();
  const kept: Keeping[] = [];
  const asked: string[] = [];
  const terminal: Terminal | undefined =
    answers === undefined
      ? undefined
      : {
          interactive: true,
          ask: (question) => {
            asked.push(question);
            return Promise.resolve(answers.shift() ?? '');
          },
          readStdin: () => Promise.resolve(''),
        };
  const checkServer = vi.fn(check);
  const services = createFakeServices({
    keeping: null,
    keepKeeping: (keeping) => {
      kept.push(keeping);
      return Promise.resolve();
    },
    checkServer,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/ada/.local/share/mosaic-cli',
        store,
        vault,
        trash,
        migration: { applied: 0, schemaVersion: 1 },
        close: () => undefined,
      }),
    ...(terminal === undefined ? {} : { terminal }),
    ...overrides,
  });
  return { services, storage, kept, asked, checkServer };
}

const warn = () => undefined;

describe('mosaic init (UC-54)', () => {
  it('given --keep device, when run, then the vault is made on this computer with its keys, its own identifier and its Inbox, and the answer is kept', async () => {
    // Arrange
    const { services, storage, kept } = await freshCli();

    // Act
    const report = await init(services, { keep: 'device', input: false }, warn);

    // Assert
    expect(report).toEqual({ keeping: { kind: 'device' }, joined: true, next: [] });
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(await new VaultKeyStore(storage).load()).not.toBeNull();
    expect(await new LocalDeviceStore(storage).load()).toMatch(/^[0-9a-f-]{36}$/u);
    const kept1 = createFakeServices({ ...services, keeping: { kind: 'device' } });
    const projects = await listProjects(kept1, warn);
    expect(projects.projects.map((project) => project.name)).toEqual(['Inbox']);
  });

  it('given --keep server, when the address answers as Mosaic, then it is kept and the next commands are named', async () => {
    // Arrange
    const { services, kept, checkServer } = await freshCli();

    // Act
    const report = await init(services, { keep: 'server', server: 'https://mosaic.example.org', input: false }, warn);

    // Assert
    expect(checkServer).toHaveBeenCalledWith('https://mosaic.example.org');
    expect(report).toEqual({
      keeping: { kind: 'server', url: 'https://mosaic.example.org' },
      joined: false,
      next: ['mosaic sign-in', 'mosaic pair'],
    });
    expect(kept).toEqual([{ kind: 'server', url: 'https://mosaic.example.org' }]);
    expect(formatInit(report)).toBe(
      'Mosaic keeps your data through the Mosaic server at https://mosaic.example.org.\nNext: sign in with `mosaic sign-in`, or join a vault from another device with `mosaic pair`.',
    );
  });

  it('given --keep server without --server, when run, then the configured server is checked', async () => {
    // Arrange
    const { services, checkServer } = await freshCli();

    // Act
    await init(services, { keep: 'server', input: false }, warn);

    // Assert
    expect(checkServer).toHaveBeenCalledWith(HOSTED);
  });

  it.each([
    [
      { outcome: 'no-answer', url: 'https://down.example.org' } as const,
      'remote-unavailable',
      6,
      'The server at https://down.example.org does not answer: check the address and your connection.',
    ],
    [
      { outcome: 'not-mosaic', url: 'https://example.org' } as const,
      'not-mosaic-server',
      8,
      'https://example.org answers, but not as a Mosaic server: check the address.',
    ],
    [
      { outcome: 'invalid-address', url: 'ftp://example.org' } as const,
      'invalid-server-address',
      8,
      'The server address must be an https:// URL.',
    ],
  ])(
    'given a server that is %j, when init checks it, then fails with %s, exit %i, and keeps nothing (AF-03)',
    async (check, code, exit, message) => {
      // Arrange
      const { services, kept } = await freshCli({ check: () => Promise.resolve(check) });

      // Act
      const failing = init(services, { keep: 'server', server: check.url, input: false }, warn);

      // Assert
      const error = await failing.catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code, message });
      expect(exitCodeFor((error as { code: string }).code)).toBe(exit);
      expect(kept).toEqual([]);
    },
  );

  it('given --no-input and no --keep, when run, then it is a usage error naming --keep', async () => {
    // Arrange
    const { services } = await freshCli();

    // Act
    const error = await init(services, { input: false }, warn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({
      code: 'usage',
      message: 'Where to keep the data is missing: pass --keep device, --keep folder, --keep dropbox or --keep server.',
    });
  });

  it.each(['onedrive'])('given --keep %s, when run, then it says it comes later', async (keep) => {
    // Arrange
    const { services } = await freshCli();

    // Act
    const error = await init(services, { keep, input: false }, warn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ code: 'not-available-yet' });
    expect(exitCodeFor((error as { code: string }).code)).toBe(3);
  });

  it('given an unknown --keep, when run, then it is a usage error', async () => {
    // Arrange
    const { services } = await freshCli();

    // Act
    const error = await init(services, { keep: 'cloud', input: false }, warn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({ code: 'usage', message: '--keep must be device, folder, dropbox or server.' });
  });

  it('given --server with --keep device, when run, then it is a usage error', async () => {
    // Arrange
    const { services } = await freshCli();

    // Act
    const error = await init(services, { keep: 'device', server: HOSTED, input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'usage', message: 'Pass --server with --keep server.' });
  });

  it('given a terminal and a build without Dropbox, when init asks, then the ways not offered are listed, and an answer of one asks again', async () => {
    // Arrange
    const { services, asked, kept } = await freshCli({ answers: ['3', '4', '1'] });

    // Act
    const report = await init(services, { input: true }, warn);

    // Assert
    expect(report.keeping).toEqual({ kind: 'device' });
    expect(kept).toEqual([{ kind: 'device' }]);
    expect(asked[0]).toBe(
      [
        'Where should Mosaic keep your data?',
        '  1. On this computer only: no account, and it does not sync.',
        '  2. A folder on this computer: the Mosaic app here syncs with this CLI through it, no account.',
        '  3. Dropbox: not configured in this build.',
        '  4. OneDrive: comes later.',
        '  5. A Mosaic server: an account, and your devices in sync.',
        'Choose 1, 2 or 5: ',
      ].join('\n'),
    );
    expect(asked[1]).toContain('Dropbox is not configured in this build of Mosaic.');
    expect(asked[2]).toContain('OneDrive comes later.');
  });

  it('given a terminal, when the server is chosen, then its address is asked, the configured one by default', async () => {
    // Arrange
    const { services, asked, checkServer } = await freshCli({ answers: ['5', ''] });

    // Act
    const report = await init(services, { input: true }, warn);

    // Assert
    expect(asked[1]).toBe(`Server address [${HOSTED}]: `);
    expect(checkServer).toHaveBeenCalledWith(HOSTED);
    expect(report.keeping).toEqual({ kind: 'server', url: HOSTED });
  });

  it('given a CLI signed in already, when init keeps its server, then nothing is next', async () => {
    // Arrange
    const { services, storage } = await freshCli();
    await new DeviceSessionStore(storage).save({
      accountId: 'account',
      deviceId: 'c0ffee00-0000-4000-8000-000000000001',
      accessToken: 'access',
      accessTokenExpiresAt: '2999-01-01T00:00:00Z',
      renewalToken: 'renewal',
      renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
    });

    // Act
    const report = await init(services, { keep: 'server', input: false }, warn);

    // Assert
    expect(report).toEqual({ keeping: { kind: 'server', url: HOSTED }, joined: true, next: [] });
    expect(formatInit(report)).toBe(
      `Mosaic keeps your data through the Mosaic server at ${HOSTED}.\nThis CLI is signed in there already.`,
    );
  });

  it('given a CLI holding the keys of a vault from before, when init is asked to keep the data on the computer, then changing it comes later (UC-55)', async () => {
    // Arrange
    const { services, storage, kept } = await freshCli();
    await new VaultKeyStore(storage).save({
      vaultKey: await randomKey(),
      personalKeyId: 'c3333333-0000-4000-8000-000000000000',
      contentKeys: new Map([['c3333333-0000-4000-8000-000000000000', await randomKey()]]),
      projectKeys: new Map(),
    });

    // Act
    const error = await init(services, { keep: 'device', input: false }, warn).catch((caught: unknown) => caught);

    // Assert
    expect(error).toMatchObject({
      code: 'not-available-yet',
      message: `This CLI keeps its data through the Mosaic server at ${HOSTED}: to change where it is kept, move the vault with \`mosaic move\`.`,
    });
    expect(kept).toEqual([]);
  });

  it('given the vault kept on this computer, when init keeps it there again, then nothing changes', async () => {
    // Arrange
    const { services, storage } = await freshCli();
    await init(services, { keep: 'device', input: false }, warn);
    const id = await new LocalDeviceStore(storage).load();

    // Act
    const report = await init({ ...services, keeping: { kind: 'device' } }, { keep: 'device', input: false }, warn);

    // Assert
    expect(report.keeping).toEqual({ kind: 'device' });
    expect(await new LocalDeviceStore(storage).load()).toBe(id);
  });

  it('given a vault joined with its passphrase through a server, when formatted, then says where and that it joined, naming nothing next', () => {
    // Act
    const text = formatInit({
      keeping: { kind: 'server', url: HOSTED },
      joined: true,
      next: [],
      signedIn: { accountId: 'a', deviceId: 'd', hasVault: true },
      unlocked: { unlocked: true, alreadyUnlocked: false },
    });

    // Assert
    expect(text).toBe(
      `Mosaic keeps your data through the Mosaic server at ${HOSTED}.\nJoined the vault with its passphrase: this CLI holds its keys as a full device.`,
    );
  });

  it('given the device-only answer, when formatted, then says it does not sync', () => {
    // Act + Assert
    expect(formatInit({ keeping: { kind: 'device' }, joined: true, next: [] })).toBe(
      'Mosaic keeps your data on this computer only: it does not sync. The vault is ready, with its Inbox.',
    );
  });

  it('given no vault, when the error is made, then it says to run mosaic init, exit 9', () => {
    // Act
    const error = new NoVaultError();

    // Assert
    expect(error.message).toBe(
      'There is no vault on this computer yet: run `mosaic init` to choose where to keep the data.',
    );
    expect(exitCodeFor(error.code)).toBe(9);
  });
});

describe('mosaic init --keep server joining the vault (UC-70 step 2, FR-CL-06)', () => {
  const PASSPHRASE = 'a long and quiet river';

  /** A server whose account has a vault made elsewhere, and a fresh CLI keeping through it, `stdin` its input. */
  async function serverWithVault(stdin: string) {
    const remote = new MemoryRemote();
    const elsewhere = new VaultKeyStore(new MemorySecureStorage());
    const creation = new VaultCreation({
      remote: () => remote,
      keys: () => Promise.resolve(elsewhere),
      limits: { opsLimit: 1, memLimit: 8192 },
    });
    await (await creation.prepare(PASSPHRASE, PASSPHRASE)).store();
    const signedIn = vi.fn<(signIn: SignIn) => Promise<SignInResult>>(() =>
      Promise.resolve({
        kind: 'signed-in',
        hasVault: true,
        session: {
          accountId: 'account',
          deviceId: 'device',
          accessToken: 'access',
          accessTokenExpiresAt: '2999-01-01T00:00:00Z',
          renewalToken: 'renewal',
          renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
        },
      }),
    );
    const cli = await freshCli({
      overrides: {
        accounts: () => ({
          signIn: signedIn,
          verifyTwoFactor: () => Promise.reject(new Error('A code was sent.')),
          resendTwoFactorCode: () => Promise.reject(new Error('A code was resent.')),
          signInWithGoogle: () => Promise.reject(new Error('Google was used.')),
        }),
        sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
        vaultRemote: () => remote,
        terminal: {
          interactive: false,
          ask: () => Promise.reject(new Error('Asked.')),
          readStdin: () => Promise.resolve(stdin),
        },
      },
    });
    return { ...cli, signedIn, created: await elsewhere.load() };
  }

  it('given the email, the password and the passphrase on two lines of standard input, when init keeps the server with --no-input, then it signs in and joins as a full device', async () => {
    // Arrange
    const { services, storage, signedIn, created } = await serverWithVault(`the password\n${PASSPHRASE}\n`);

    // Act
    const report = await init(
      services,
      { keep: 'server', email: 'ada@example.com', passwordStdin: true, passphraseStdin: true, input: false },
      warn,
    );

    // Assert
    expect(report).toEqual({
      keeping: { kind: 'server', url: HOSTED },
      joined: true,
      next: [],
      signedIn: { accountId: 'account', deviceId: 'device', hasVault: true },
      unlocked: { unlocked: true, alreadyUnlocked: false },
    });
    expect(signedIn.mock.calls[0]?.[0]).toMatchObject({ email: 'ada@example.com', password: 'the password' });
    expect((await new VaultKeyStore(storage).load())?.vaultKey).toEqual(created?.vaultKey);
  });

  it.each([
    [{ passphraseStdin: true }, '--email, --password-stdin'],
    [{ email: 'ada@example.com', passwordStdin: true }, '--passphrase-stdin'],
  ])(
    'given %j with --no-input, when init keeps the server, then it fails naming %s before signing in',
    async (given, named) => {
      // Arrange
      const { services, signedIn } = await serverWithVault('');

      // Act
      const error = await init(services, { keep: 'server', input: false, ...given }, warn).catch(
        (caught: unknown) => caught,
      );

      // Assert
      expect(error).toMatchObject({ code: 'usage', message: expect.stringContaining(named) as string });
      expect(signedIn).not.toHaveBeenCalled();
    },
  );
});
