import {
  AddDevice,
  FolderPairing,
  FolderRemote,
  folderSelf,
  JoinByPairing,
  LocalDeviceStore,
  loadOrCreateDeviceKeys,
  AgentKeyStore,
  VaultKeyStore,
  type Keeping,
  type RecordStore,
} from '@mosaic/core';
import { createMemoryRecordStore, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { exitCodeFor } from '../output';
import type { Services } from '../services';
import { createFakeServices } from '../testing';
import { addDevice } from './device';
import { listDevices, removeDevice } from './devices';
import { init } from './init';
import { requireServerKeeping } from './keeping';
import { move } from './move';
import { createNote } from './note';
import { pair } from './pair';
import { createProject } from './project';
import { syncNow, syncStatus } from './sync';
import { unlockVault } from './vault';

// UC-56 in the CLI: `mosaic init --keep folder` making a vault in an empty folder or joining one; `mosaic vault unlock`
// and `mosaic pair` through it, both ways with the app; two programs syncing through it; `mosaic device list` and
// `remove` over its signed list; an unreachable folder failing with its reason (AF-03); and what needs a server refused.

const FOLDER = '/home/ada/Sync/Mosaic';
const PASSPHRASE = 'correct horse battery staple';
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

const warn = () => undefined;

/** A CLI on this computer: its keychain and data folder, the folder remote shared, and its answer as it is kept. */
async function cli(remoteFolder: MemoryVaultStore, options: { stdin?: string; answers?: string[] } = {}) {
  const storage = new MemorySecureStorage();
  const store = await openStore();
  const vault = new MemoryVaultStore();
  const trash = new MemoryVaultStore();
  const warnings: { code: string; message: string }[] = [];
  let keeping: Keeping | null = null;
  const answers = options.answers ?? [];
  const asked: string[] = [];
  const services = (): Services =>
    createFakeServices({
      keeping,
      keepKeeping: (answer) => {
        keeping = answer;
        return Promise.resolve();
      },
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
      folderFiles: (path) => {
        if (path !== FOLDER) {
          throw new Error(`Another folder was opened: ${path}`);
        }
        return remoteFolder;
      },
      wait: () =>
        new Promise((resolve) => {
          setTimeout(resolve, 2);
        }),
      terminal: {
        interactive: answers.length > 0,
        ask: (question) => {
          asked.push(question);
          return Promise.resolve(answers.shift() ?? '');
        },
        readStdin: () => Promise.resolve(options.stdin ?? `${PASSPHRASE}\n`),
      },
      reload: () => services(),
    });
  const told = (code: string, message: string) => {
    warnings.push({ code, message });
  };
  return { storage, services, warnings, told, asked };
}

/** A folder where the CLI made a vault, and that CLI. */
async function folderWithVault() {
  const remoteFolder = new MemoryVaultStore();
  const first = await cli(remoteFolder);
  const report = await init(
    first.services(),
    { keep: 'folder', folder: FOLDER, passphraseStdin: true, yes: true, input: false },
    warn,
  );
  return { remoteFolder, first, report };
}

/** The desktop app on this computer, as the core composes it there: its own keychain, the same folder. */
function app(remoteFolder: MemoryVaultStore) {
  const storage = new MemorySecureStorage();
  const describe = () => ({ name: 'Desktop', platform: 'Linux' as const, client: 'App' as const });
  const remote = new FolderRemote(remoteFolder, {
    program: 'the Mosaic app',
    self: folderSelf(() => Promise.resolve(storage), describe),
  });
  const pairing = new FolderPairing(remoteFolder, remote);
  return { storage, remote, pairing };
}

describe('mosaic init --keep folder (UC-56 step 1)', () => {
  it('given an empty folder, when init keeps it, then the CLI makes the vault there, its recovery key shown once, and lists itself', async () => {
    // Act
    const { remoteFolder, first, report } = await folderWithVault();

    // Assert
    expect(report.keeping).toEqual({ kind: 'folder', path: FOLDER });
    expect(report.next).toEqual([]);
    expect(report.recoveryKey).toMatch(/\S{20,}/u);
    expect(await remoteFolder.stat('vault/envelopes')).not.toBeNull();
    const devices = await listDevices(createFakeServices({ ...first.services(), keeping: report.keeping }), warn);
    expect(devices.devices.map((device) => [device.client, device.kind, device.current])).toEqual([
      ['Cli', 'Full', true],
    ]);
  });

  it('given a folder holding a vault, when another CLI keeps it, then unlocking or pairing comes next', async () => {
    // Arrange
    const { remoteFolder } = await folderWithVault();
    const second = await cli(remoteFolder);

    // Act
    const report = await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);

    // Assert
    expect(report).toEqual({
      keeping: { kind: 'folder', path: FOLDER },
      joined: false,
      next: ['mosaic vault unlock', 'mosaic pair'],
    });
  });

  it.each([
    ['the vault folder', '/home/user/.local/share/mosaic-cli/vault'],
    ['a folder inside it', '/home/user/.local/share/mosaic-cli/vault/remote'],
    ['a folder holding it', '/home/user/.local/share'],
  ])('given %s, when init keeps it, then it is refused as a usage error', async (_, folder) => {
    // Arrange
    const { services } = await cli(new MemoryVaultStore());

    // Act
    const error = await init(services(), { keep: 'folder', folder, input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'remote-folder-overlaps-vault' });
    expect(exitCodeFor((error as { code: string }).code)).toBe(2);
  });

  it('given a folder holding other files, when init keeps it, then it is refused and nothing is kept', async () => {
    // Arrange
    const remoteFolder = new MemoryVaultStore();
    await remoteFolder.write('Report.docx', new Uint8Array([1]));
    const { services } = await cli(remoteFolder);

    // Act
    const error = await init(services(), { keep: 'folder', folder: FOLDER, input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'remote-folder-not-empty' });
    expect(exitCodeFor((error as { code: string }).code)).toBe(8);
    expect(services().keeping).toBeNull();
  });

  it('given an empty folder and no passphrase, when init runs without a terminal, then it names --passphrase-stdin', async () => {
    // Arrange
    const { services } = await cli(new MemoryVaultStore());

    // Act
    const error = await init(services(), { keep: 'folder', folder: FOLDER, input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'usage', message: expect.stringContaining('--passphrase-stdin') as string });
  });
});

/** The app on this computer holding the vault's keys, its pairing opened for a device of `kind`. */
async function appAdding(
  remoteFolder: MemoryVaultStore,
  first: { storage: MemorySecureStorage },
  kind: 'Full' | 'Agent',
) {
  const desktop = app(remoteFolder);
  const keys = await new VaultKeyStore(first.storage).load();
  if (keys === null) {
    throw new Error('The first CLI holds no keys.');
  }
  await new VaultKeyStore(desktop.storage).save(keys);
  await new LocalDeviceStore(desktop.storage).ensure();
  await desktop.remote.listChanges(null);
  const adding = new AddDevice({
    host: () => desktop.pairing,
    keys: () => Promise.resolve(new VaultKeyStore(desktop.storage)),
  });
  const projectKeys = [...keys.contentKeys.keys()].filter((id) => id !== keys.personalKeyId);
  const opened = await adding.open(kind, kind === 'Agent' ? projectKeys : []);
  /** Approves the device once it asks, as the person does on the app. */
  const approve = async () => {
    let state = await adding.read(opened.pairingId);
    while (state.status !== 'Requested') {
      await new Promise((resolve) => setTimeout(resolve, 2));
      state = await adding.read(opened.pairingId);
    }
    await adding.approve(state);
  };
  return { code: opened.code, approve };
}

describe('mosaic init joining the vault (UC-70 step 2, FR-CL-06)', () => {
  it('given a folder holding a vault and the passphrase on standard input, when init keeps it with --no-input, then this CLI joins as a full device and syncs', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    const second = await cli(remoteFolder);
    const note = await createNote(first.services(), warn, { name: 'Groceries' });

    // Act
    const report = await init(
      second.services(),
      { keep: 'folder', folder: FOLDER, passphraseStdin: true, input: false },
      warn,
    );

    // Assert
    expect(report).toEqual({
      keeping: { kind: 'folder', path: FOLDER },
      joined: true,
      next: [],
      unlocked: { unlocked: true, alreadyUnlocked: false },
    });
    expect(note.synced).toBe(true);
    expect((await syncNow(second.services(), warn)).status).toBe('synced');
    expect((await listDevices(first.services(), warn)).devices).toHaveLength(2);
  });

  it.each([['Full' as const], ['Agent' as const]])(
    'given a folder holding a vault and a %s pairing the app opened, when init keeps it with --pair-code, then this CLI joins as that kind of device',
    async (kind) => {
      // Arrange
      const { remoteFolder, first } = await folderWithVault();
      await createProject(first.services(), warn, { kind: 'normal', name: 'Garden' });
      const { code, approve } = await appAdding(remoteFolder, first, kind);
      const second = await cli(remoteFolder);

      // Act
      const joining = init(
        second.services(),
        { keep: 'folder', folder: FOLDER, pairCode: code, name: 'Build agent', input: false },
        warn,
      );
      await approve();
      const report = await joining;

      // Assert
      expect(report).toMatchObject({
        keeping: { kind: 'folder', path: FOLDER },
        joined: true,
        next: [],
        paired: { paired: true, accountId: null, deviceKind: kind },
      });
      expect(await new LocalDeviceStore(second.storage).load()).toBe(report.paired?.deviceId);
      expect(await new VaultKeyStore(second.storage).load()).toEqual(kind === 'Full' ? expect.anything() : null);
      expect((await syncNow(second.services(), warn)).status).toBe('synced');
    },
  );

  it('given a folder holding a vault and a terminal, when init keeps it with no way of joining given, then it asks how, and joins with the passphrase typed', async () => {
    // Arrange
    const { remoteFolder } = await folderWithVault();
    const second = await cli(remoteFolder, { answers: ['2', PASSPHRASE] });

    // Act
    const report = await init(second.services(), { keep: 'folder', folder: FOLDER, input: true }, warn);

    // Assert
    expect(second.asked[0]).toContain('How should this CLI join the vault?');
    expect(second.asked[0]).toContain('pairing code');
    expect(second.asked[0]).toContain('vault passphrase');
    expect(report).toMatchObject({ joined: true, unlocked: { unlocked: true } });
  });

  it('given a folder holding a vault and a terminal, when the person answers later, then nothing is joined and the commands to join are named', async () => {
    // Arrange
    const { remoteFolder } = await folderWithVault();
    const second = await cli(remoteFolder, { answers: ['3'] });

    // Act
    const report = await init(second.services(), { keep: 'folder', folder: FOLDER, input: true }, warn);

    // Assert
    expect(report).toEqual({
      keeping: { kind: 'folder', path: FOLDER },
      joined: false,
      next: ['mosaic vault unlock', 'mosaic pair'],
    });
  });

  it.each([
    ['--email', { email: 'ada@example.com' }, '--keep server'],
    ['--password-stdin', { passwordStdin: true }, '--keep server'],
    ['--pair-code with --passphrase-stdin', { pairCode: 'ABCD-EFGH', passphraseStdin: true }, 'not both'],
  ])(
    'given a folder holding a vault and %s, when init keeps it, then it is a usage error, and nothing is joined',
    async (_case, given, said) => {
      // Arrange
      const { remoteFolder } = await folderWithVault();
      const second = await cli(remoteFolder);

      // Act
      const error = await init(
        second.services(),
        { keep: 'folder', folder: FOLDER, input: false, ...given },
        warn,
      ).catch((caught: unknown) => caught);

      // Assert
      expect(error).toMatchObject({ code: 'usage', message: expect.stringContaining(said) as string });
      expect(await new VaultKeyStore(second.storage).load()).toBeNull();
    },
  );

  it('given a vault kept on this computer, when init is given a pairing code, then it is a usage error: there is nothing to join', async () => {
    // Arrange
    const only = await cli(new MemoryVaultStore());

    // Act
    const error = await init(only.services(), { keep: 'device', pairCode: 'ABCD-EFGH', input: false }, warn).catch(
      (caught: unknown) => caught,
    );

    // Assert
    expect(error).toMatchObject({ code: 'usage', message: expect.stringContaining('--pair-code') as string });
    expect(only.services().keeping).toBeNull();
  });
});

describe('two programs syncing through the folder (UC-56 steps 4 and 5)', () => {
  it('given a second CLI unlocked with the passphrase, when each command syncs, then each sees the notes of the other', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    const second = await cli(remoteFolder);
    await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);

    // Act
    const unlocked = await unlockVault(second.services(), { passphraseStdin: true, input: false }, warn);
    const note = await createNote(first.services(), warn, { name: 'Groceries' });
    const synced = await syncNow(second.services(), warn);
    const status = await syncStatus(second.services(), warn);

    // Assert
    expect(unlocked).toEqual({ unlocked: true, alreadyUnlocked: false });
    expect(note.synced).toBe(true);
    expect(synced.status).toBe('synced');
    expect(status.pending).toBe(0);
    expect((await listDevices(first.services(), warn)).devices).toHaveLength(2);
  });

  it('given the app adds the CLI, when the CLI pairs with the code, then it joins as a full device with no account', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    const desktop = app(remoteFolder);
    // The app joined first, with the passphrase, as UC-10 does there.
    const keys = await new VaultKeyStore(first.storage).load();
    if (keys === null) {
      throw new Error('The first CLI holds no keys.');
    }
    await new VaultKeyStore(desktop.storage).save(keys);
    await new LocalDeviceStore(desktop.storage).ensure();
    await desktop.remote.listChanges(null);
    const adding = new AddDevice({
      host: () => desktop.pairing,
      keys: () => Promise.resolve(new VaultKeyStore(desktop.storage)),
    });
    const opened = await adding.open('Full');
    const second = await cli(remoteFolder);
    await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);

    // Act
    const pairing = pair(second.services(), { code: opened.code, input: false }, warn);
    let state = await adding.read(opened.pairingId);
    while (state.status !== 'Requested') {
      await new Promise((resolve) => setTimeout(resolve, 2));
      state = await adding.read(opened.pairingId);
    }
    await adding.approve(state);
    const report = await pairing;

    // Assert
    expect(report).toMatchObject({ paired: true, accountId: null, deviceKind: 'Full' });
    expect(await new LocalDeviceStore(second.storage).load()).toBe(report.deviceId);
    expect((await syncNow(second.services(), warn)).status).toBe('synced');
    expect((await desktop.remote.listDevices()).devices.map((device) => device.client).sort()).toEqual([
      'App',
      'Cli',
      'Cli',
    ]);
  });

  it('given the CLI adds the app, when the app joins with the code, then the app holds the vault key', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    const host = await cli(remoteFolder, { answers: ['y'] });
    // The same CLI as `first`, at a terminal to approve.
    const services = (): Services =>
      createFakeServices({ ...first.services(), terminal: host.services().terminal, wait: host.services().wait });
    const desktop = app(remoteFolder);
    const joining = new JoinByPairing({
      guest: () => desktop.pairing,
      deviceKeys: () => loadOrCreateDeviceKeys(desktop.storage),
      saveSession: () => Promise.reject(new Error('A folder gives no session.')),
      saveDeviceId: (id) => new LocalDeviceStore(desktop.storage).keep(id),
      remoteFor: () => desktop.remote,
      vaultKeys: () => Promise.resolve(new VaultKeyStore(desktop.storage)),
      agentKeys: () => Promise.resolve(new AgentKeyStore(desktop.storage)),
      wait: () => new Promise((resolve) => setTimeout(resolve, 2)),
    });
    let joined: Promise<unknown> = Promise.resolve();

    // Act
    const report = await addDevice(services(), { kind: 'full', project: [], input: true }, (code, message) => {
      if (code === 'pairing-code') {
        const typed = /type (\S{4}-\S{4})/u.exec(message)?.[1] ?? '';
        joined = joining
          .request({ code: typed }, { name: 'Desktop', platform: 'Linux', client: 'App' })
          .then((pending) => joining.complete(pending));
      }
    });
    await joined;

    // Assert
    expect(report).toMatchObject({ approved: true, deviceKind: 'Full', requester: { client: 'App' } });
    expect((await new VaultKeyStore(desktop.storage).load())?.vaultKey).toEqual(
      (await new VaultKeyStore(first.storage).load())?.vaultKey,
    );
  });

  it('given an agent pairing through the folder, when the CLI opens it, then it warns that the agent reaches every file (FR-RM-06)', async () => {
    // Arrange
    const { first } = await folderWithVault();
    const host = await cli(new MemoryVaultStore(), { answers: ['y'] });
    const services = createFakeServices({ ...first.services(), terminal: host.services().terminal });

    // Act
    await addDevice(services, { kind: 'agent', project: ['project-a'], input: true }, first.told).catch(
      () => undefined,
    );

    // Assert
    expect(first.warnings[0]).toMatchObject({
      code: 'agent-reach',
      message: expect.stringContaining('every file') as string,
    });
  });
});

describe('devices and failures through the folder (UC-14, UC-56 AF-03)', () => {
  it('given a second CLI, when the first removes it, then it is off the list and its next sync ends its session', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    const second = await cli(remoteFolder);
    await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);
    await unlockVault(second.services(), { passphraseStdin: true, input: false }, warn);
    await syncNow(second.services(), warn);
    const id = await new LocalDeviceStore(second.storage).load();

    // Act
    const removed = await removeDevice(first.services(), { deviceId: id ?? '', yes: true, input: false }, warn);
    const error = await syncNow(second.services(), warn).catch((caught: unknown) => caught);

    // Assert
    expect(removed).toMatchObject({ removed: true, deviceId: id, keysDue: { vaultKey: true } });
    expect((await listDevices(first.services(), warn)).devices).toHaveLength(1);
    expect(error).toMatchObject({ code: 'session-ended' });
  });

  it('given the folder gone, when the CLI syncs, then it fails as unreachable with the reason, exit 6, and the change waits', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    remoteFolder.setFolderState('missing');
    await createNote(first.services(), warn, { name: 'Offline' });

    // Act
    const error = await syncNow(first.services(), warn).catch((caught: unknown) => caught);
    remoteFolder.setFolderState('ready');
    const back = await syncNow(first.services(), warn);

    // Assert
    expect(error).toMatchObject({
      code: 'remote-unavailable',
      message: expect.stringContaining('The remote folder is gone') as string,
    });
    expect(exitCodeFor((error as { code: string }).code)).toBe(6);
    expect(back).toMatchObject({ status: 'synced', pending: 0 });
  });

  it('given a vault synced through a folder, when a command needs a server, then it is refused naming the folder', () => {
    // Arrange
    const services = createFakeServices({ keeping: { kind: 'folder', path: FOLDER } });

    // Act
    const act = () => {
      requireServerKeeping(services, 'there is no account to sign in to');
    };

    // Assert
    expect(act).toThrow(expect.objectContaining({ code: 'kept-in-folder' }) as Error);
    expect(exitCodeFor('kept-in-folder')).toBe(3);
  });
});

describe('moving the vault to and from a folder (UC-55, UC-56)', () => {
  it('given a vault kept on this computer, when it is moved to a folder, then a second CLI joins it there with the passphrase', async () => {
    // Arrange
    const remoteFolder = new MemoryVaultStore();
    const first = await cli(remoteFolder);
    await init(first.services(), { keep: 'device', input: false }, warn);
    await createNote(first.services(), warn, { name: 'Plans' });

    // Act
    const moved = await move(
      first.services(),
      { keep: 'folder', folder: FOLDER, passphraseStdin: true, yes: true, input: false },
      warn,
    );
    const second = await cli(remoteFolder);
    await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);
    await unlockVault(second.services(), { passphraseStdin: true, input: false }, warn);
    const status = await syncStatus(second.services(), warn);

    // Assert
    expect(moved).toMatchObject({ keeping: { kind: 'folder', path: FOLDER }, items: expect.any(Number) as number });
    expect(moved.recoveryKey).toMatch(/\S{20,}/u);
    expect(status.items).toBe(moved.items);
    expect((await listDevices(first.services(), warn)).devices).toHaveLength(2);
  });

  it('given a vault in a folder, when it is moved to this computer only, then the folder records it and the other CLI is told where it went', async () => {
    // Arrange
    const { remoteFolder, first } = await folderWithVault();
    const second = await cli(remoteFolder);
    await init(second.services(), { keep: 'folder', folder: FOLDER, input: false }, warn);
    await unlockVault(second.services(), { passphraseStdin: true, input: false }, warn);

    // Act
    const moved = await move(first.services(), { keep: 'device', yes: true, input: false }, warn);
    const error = await syncNow(second.services(), warn).catch((caught: unknown) => caught);

    // Assert
    expect(moved.keeping).toEqual({ kind: 'device' });
    expect(await new FolderRemote(remoteFolder).getMove()).toMatchObject({ kind: 'Device' });
    expect(error).toMatchObject({ code: 'vault-moved' });
  });
});
