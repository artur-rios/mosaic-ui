import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  EntryNameInvalidError,
  loadOrCreateDeviceKeys,
  NotSignedInError,
  randomKey,
  RecordStoreSyncItems,
  RemoteUnavailableError,
  SessionEndedError,
  storedKeyRing,
  storedSigningDevice,
  SyncEngine,
  TemplatesFolderNotSetError,
  VaultKeyStore,
  VaultLockedError,
  type AccountDevice,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import {
  createNote,
  formatNoteCreated,
  formatNoteTemplates,
  formatTemplatesFolder,
  noteTemplates,
  setTemplatesFolder,
} from './note';

const KEY_ID = 'c3333333-0000-4000-8000-000000000000';
const CLI_ID = 'c0ffee00-0000-4000-8000-000000000001';
const PHONE_ID = 'c0ffee00-0000-4000-8000-000000000002';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

function listed(id: string, signingPublicKey: Uint8Array): AccountDevice {
  return {
    id,
    name: id,
    platform: 'Linux',
    client: 'Cli',
    kind: 'Full',
    projects: null,
    signedInAt: new Date('2026-12-05T10:00:00Z'),
    lastActiveAt: new Date('2026-12-05T10:00:00Z'),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey,
  };
}

type Holds = 'vault' | 'agent' | 'nothing';

/** A device of the vault: its secure storage holding a session and the keys it `holds`, its records and vault folder. */
async function deviceOf(remote: MemoryRemote, id: string, contentKey: Uint8Array, holds: Holds = 'vault') {
  const storage = new MemorySecureStorage();
  const keys = await loadOrCreateDeviceKeys(storage);
  await new DeviceSessionStore(storage).save({
    accountId: 'account',
    deviceId: id,
    accessToken: 'access',
    accessTokenExpiresAt: '2999-01-01T00:00:00Z',
    renewalToken: 'renewal',
    renewalTokenExpiresAt: '2999-01-01T00:00:00Z',
  });
  if (holds === 'vault') {
    await new VaultKeyStore(storage).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, contentKey]]),
      projectKeys: new Map(),
    });
  } else if (holds === 'agent') {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['project', new Uint8Array(32)]]) });
  }
  remote.addDevice(listed(id, keys.signingPublicKey));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const vault = new MemoryVaultStore();
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(new RecordStoreSyncItems(store, { vault })),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
  });
  return { storage, store, vault, engine };
}

async function setup(options: { holds?: Holds; signedIn?: boolean; server?: boolean } = {}) {
  const remote = new MemoryRemote();
  const contentKey = await randomKey();
  const cli = await deviceOf(remote, CLI_ID, contentKey, options.holds);
  if (options.signedIn === false) {
    await new DeviceSessionStore(cli.storage).clear();
  }
  const phone = await deviceOf(remote, PHONE_ID, contentKey);
  const server = options.server ?? true;
  const services = createFakeServices({
    sessions: server ? () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }) : null,
    vaultRemote: server ? () => remote : null,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage: cli.storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store: cli.store,
        vault: cli.vault,
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  return { remote, cli, phone, services };
}

async function text(vault: MemoryVaultStore, path: string): Promise<string> {
  return decoder.decode(await vault.read(path));
}

const warn = () => undefined;

describe('createNote', () => {
  it('given a name and a folder, when a note is created, then its file is in the vault folder, it is uploaded, and another device gets it (main flow)', async () => {
    // Arrange
    const { cli, phone, services } = await setup();

    // Act
    const report = await createNote(services, warn, { name: 'Idea', folder: 'Projects' });

    // Assert
    expect(report).toEqual({ itemId: expect.any(String) as string, path: 'Projects/Idea.md', synced: true });
    expect(await text(cli.vault, 'Projects/Idea.md')).toBe('');
    await phone.engine.sync();
    expect(await phone.vault.stat('Projects/Idea.md')).not.toBeNull();
  });

  it('given a templates folder, when a note is created from a template, then it holds a copy of it (FR-NO-02)', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.vault.write('Templates/Meeting.md', encoder.encode('# Meeting\n'));
    await setTemplatesFolder(services, 'Templates');

    // Act
    const report = await createNote(services, warn, { name: 'Standup', template: 'Meeting' });

    // Assert
    expect(report.path).toBe('Standup.md');
    expect(await text(cli.vault, 'Standup.md')).toBe('# Meeting\n');
  });

  it.each([
    ['', 'empty'],
    ['a:b', 'forbidden-character'],
    ['Idea', 'taken'],
  ])(
    'given the name %j, when a note is created, then it fails with code name-invalid, exit 2 (AF-01)',
    async (name, problem) => {
      // Arrange
      const { cli, services } = await setup();
      await cli.vault.write('Idea.md', new Uint8Array());

      // Act
      const act = createNote(services, warn, { name });

      // Assert
      await expect(act).rejects.toBeInstanceOf(EntryNameInvalidError);
      await expect(act).rejects.toMatchObject({ code: 'name-invalid', problem });
      expect(exitCodeFor('name-invalid')).toBe(2);
    },
  );

  it('given a folder the vault cannot hold, when a note is created, then it fails with code folder-name-invalid, exit 2', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = createNote(services, warn, { name: 'Idea', folder: 'a|b' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid' });
    expect(exitCodeFor('folder-name-invalid')).toBe(2);
  });

  it('given no templates folder, when a note is created from a template, then it fails saying to set one, exit 2 (AF-02)', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = createNote(services, warn, { name: 'Standup', template: 'Meeting' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(TemplatesFolderNotSetError);
    await expect(act).rejects.toMatchObject({
      message: expect.stringContaining('mosaic note templates-folder') as string,
    });
    expect(exitCodeFor('templates-folder-not-set')).toBe(2);
    expect(exitCodeFor('template-not-found')).toBe(2);
  });

  it('given the server unreachable, when a note is created, then it is kept, waits to upload, and a warning says so', async () => {
    // Arrange
    const { cli, remote, services } = await setup();
    remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await createNote(services, warned, { name: 'Offline' });

    // Assert
    expect(report).toMatchObject({ path: 'Offline.md', synced: false });
    expect(await cli.vault.stat('Offline.md')).not.toBeNull();
    expect(warned).toHaveBeenCalledExactlyOnceWith('sync-pending', expect.stringContaining('next sync') as string);
    expect(JSON.stringify(warned.mock.calls)).not.toContain('Offline');
  });

  it('given an agent device, when a note is created, then it is refused and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'agent' });

    // Act
    const act = createNote(services, warn, { name: 'Idea' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    expect(await cli.vault.list()).toEqual([]);
  });

  it('given a locked vault, when a note is created, then it asks to unlock it first and nothing is written', async () => {
    // Arrange
    const { cli, services } = await setup({ holds: 'nothing' });

    // Act
    const act = createNote(services, warn, { name: 'Idea' });

    // Assert
    await expect(act).rejects.toBeInstanceOf(VaultLockedError);
    expect(await cli.vault.list()).toEqual([]);
  });

  it('given a signed-out CLI, when a note is created, then it asks to sign in', async () => {
    const { services } = await setup({ signedIn: false });

    await expect(createNote(services, warn, { name: 'Idea' })).rejects.toBeInstanceOf(NotSignedInError);
  });

  it('given no server, when a note is created, then it says there is none', async () => {
    const { services } = await setup({ server: false });

    await expect(createNote(services, warn, { name: 'Idea' })).rejects.toMatchObject({ code: 'no-server' });
  });
});

describe('note templates', () => {
  it('given no templates folder, when the templates are listed, then none is set', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const report = await noteTemplates(services);

    // Assert
    expect(report).toEqual({ folder: null, templates: [] });
    expect(formatNoteTemplates(report)).toBe(
      'No templates folder is set: set one with `mosaic note templates-folder <folder>`.',
    );
  });

  it('given a templates folder, when the templates are listed, then answers them by name', async () => {
    // Arrange
    const { cli, services } = await setup();
    await cli.vault.write('Templates/Meeting.md', new Uint8Array());
    await cli.vault.write('Templates/Work/Weekly.md', new Uint8Array());

    // Act
    const set = await setTemplatesFolder(services, 'Templates');
    const report = await noteTemplates(services);

    // Assert
    expect(set).toEqual({ folder: 'Templates' });
    expect(formatTemplatesFolder(set)).toBe('The templates folder is Templates.');
    expect(report).toEqual({ folder: 'Templates', templates: ['Meeting', 'Work/Weekly'] });
    expect(formatNoteTemplates(report)).toBe(['Templates in Templates:', '  Meeting', '  Work/Weekly'].join('\n'));
  });

  it('given a templates folder without templates, when listed, then says it holds none', () => {
    expect(formatNoteTemplates({ folder: 'Templates', templates: [] })).toBe('Templates holds no templates.');
  });

  it('given a folder the vault cannot hold, when set as the templates folder, then it fails with exit 2', async () => {
    // Arrange
    const { services } = await setup();

    // Act
    const act = setTemplatesFolder(services, 'a*b');

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'folder-name-invalid' });
  });
});

describe('formatNoteCreated', () => {
  it.each([
    [true, 'Created Projects/Idea.md and uploaded it.'],
    [false, 'Created Projects/Idea.md.'],
  ])('given a note created, synced %s, when shown as text, then says where it is', (synced, shown) => {
    expect(formatNoteCreated({ itemId: 'i', path: 'Projects/Idea.md', synced })).toBe(shown);
  });
});
