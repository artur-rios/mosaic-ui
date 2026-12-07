import {
  AgentDeviceRefusedError,
  AgentKeyStore,
  DeviceSessionStore,
  loadOrCreateDeviceKeys,
  randomKey,
  RecordStoreSyncItems,
  RemoteUnavailableError,
  SessionEndedError,
  storedKeyRing,
  storedSigningDevice,
  SyncEngine,
  VaultKeyStore,
  type AccountDevice,
} from '@mosaic/core';
import { createMemoryRecordStore, MemoryRemote, MemorySecureStorage, MemoryVaultStore } from '@mosaic/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exitCodeFor } from '../output';
import { createFakeServices } from '../testing';
import { deleteFolder, deleteNote } from './note';
import { formatTrash, formatTrashRestored, listTrash, restoreFromTrash, type TrashReport } from './trash';

// UC-51 in the CLI (FR-CL-02): `mosaic trash list` lists the Trash with each entry's deletion date and days left, and
// `mosaic trash restore` brings an entry back, each after or with one sync. An agent device keeps no personal notes, and
// the Trash is none of its business (the System Requirements Document's §7): it is refused.

const KEY_ID = 'c3333333-0000-4000-8000-000000000000';
const CLI_ID = 'c0ffee00-0000-4000-8000-000000000001';
const PHONE_ID = 'c0ffee00-0000-4000-8000-000000000002';
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const closers: (() => void)[] = [];
const warn = () => undefined;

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

/** A device of the vault: a session, the vault's keys (or an agent's), its records, vault folder and Trash area. */
async function deviceOf(remote: MemoryRemote, id: string, contentKey: Uint8Array, agent = false) {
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
  if (agent) {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([['project', new Uint8Array(32)]]) });
  } else {
    await new VaultKeyStore(storage).save({
      vaultKey: await randomKey(),
      personalKeyId: KEY_ID,
      contentKeys: new Map([[KEY_ID, contentKey]]),
      projectKeys: new Map(),
    });
  }
  remote.addDevice(listed(id, keys.signingPublicKey));
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const vault = new MemoryVaultStore();
  const trash = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault, trash });
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    device: () => storedSigningDevice(storage),
  });
  const services = createFakeServices({
    sessions: () => ({ renewSession: () => Promise.reject(new SessionEndedError()) }),
    vaultRemote: () => remote,
    chooseSecureStorage: () => Promise.resolve({ keychain: 'available', backend: 'keychain', storage }),
    openDataFolder: () =>
      Promise.resolve({
        dataDir: '/home/user/.local/share/mosaic-cli',
        store,
        vault,
        trash,
        migration: { applied: 0, schemaVersion: 3 },
        close: () => undefined,
      }),
  });
  return { storage, store, vault, trash, items, engine, services };
}

/** Two devices of one vault, the CLI and a phone, each holding `files`, synced. */
async function setup(files: Record<string, string> = {}, agent = false) {
  const remote = new MemoryRemote();
  const contentKey = await randomKey();
  const cli = await deviceOf(remote, CLI_ID, contentKey, agent);
  const phone = await deviceOf(remote, PHONE_ID, contentKey);
  for (const [path, content] of Object.entries(files)) {
    await phone.engine.save({
      kind: path.endsWith('.md') ? 'note' : 'attachment',
      name: path,
      body: encoder.encode(content),
    });
  }
  await phone.engine.sync();
  if (!agent) {
    await cli.engine.sync();
  }
  return { remote, cli, phone };
}

async function paths(vault: MemoryVaultStore) {
  return (await vault.list()).map((entry) => entry.path).sort();
}

describe('listTrash (UC-51 step 1, FR-TR-02)', () => {
  it('given a note and a folder deleted on the phone, when the CLI lists the Trash, then it syncs and lists each, the newest first, with its date and days left', async () => {
    // Arrange
    const { cli, phone } = await setup({ 'Plan.md': 'the plan', 'Work/Idea.md': 'idea', 'Work/scan.png': 'png' });
    await deleteNote(phone.services, warn, { note: 'Plan' });
    await deleteFolder(phone.services, warn, { folder: 'Work' });

    // Act
    const report = await listTrash(cli.services, warn, { timeZone: 'UTC' });

    // Assert
    expect(report.entries.map((entry) => [entry.kind, entry.path, entry.files, entry.folders])).toEqual([
      ['folder', 'Work', ['Work/Idea.md', 'Work/scan.png'], ['Work']],
      ['note', 'Plan.md', ['Plan.md'], []],
    ]);
    const [folder] = report.entries;
    const trashedAt = new Date(folder?.trashedAt ?? '');
    expect(folder).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/u) as string,
      purgeAt: new Date(trashedAt.getTime() + 30 * 86_400_000).toISOString(),
      expired: false,
    });
    expect(folder?.daysLeft).toBeGreaterThanOrEqual(29);
    expect(await paths(cli.vault)).toEqual([]);
  });

  it('given an item past its 30 days, when listed, then it is expired with no day left', async () => {
    // Arrange
    const { cli } = await setup({ 'Plan.md': 'the plan' });
    await deleteNote(cli.services, warn, { note: 'Plan' });

    // Act
    const report = await listTrash(cli.services, warn, { now: () => new Date(Date.now() + 31 * 86_400_000) });

    // Assert
    expect(report.entries[0]).toMatchObject({ daysLeft: 0, expired: true });
  });

  it('given nothing deleted, when listed, then the Trash is empty', async () => {
    // Arrange
    const { cli } = await setup({ 'Plan.md': 'the plan' });

    // Act
    const report = await listTrash(cli.services, warn);

    // Assert
    expect(report).toEqual({ entries: [] });
  });

  it('given the server unreachable, when listed, then it lists what this device holds and warns, naming nothing', async () => {
    // Arrange
    const { cli, remote } = await setup({ 'Secret.md': 'secret' });
    await deleteNote(cli.services, warn, { note: 'Secret' });
    remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await listTrash(cli.services, warned);

    // Assert
    expect(report.entries.map((entry) => entry.path)).toEqual(['Secret.md']);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      'trash-out-of-date',
      expect.stringContaining('cannot be reached') as string,
    );
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret/iu);
  });
});

describe('restoreFromTrash (UC-51 steps 2 and 3, FR-TR-03)', () => {
  it('given a note deleted on the phone and listed here, when restored by its path, then it is back here, uploaded, and back on the phone after its sync (main flow)', async () => {
    // Arrange
    const { cli, phone } = await setup({ 'Work/Plan.md': 'the plan', 'Work/Other.md': 'other' });
    await deleteNote(phone.services, warn, { note: 'Work/Plan' });
    await listTrash(cli.services, warn);

    // Act
    const report = await restoreFromTrash(cli.services, warn, { entry: 'work/plan.md' });

    // Assert
    expect(report).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/u) as string,
      kind: 'note',
      from: 'Work/Plan.md',
      path: 'Work/Plan.md',
      files: ['Work/Plan.md'],
      folders: [],
      renamed: [],
      synced: true,
    });
    expect(decoder.decode(await cli.vault.read('Work/Plan.md'))).toBe('the plan');
    await phone.engine.sync();
    expect(await paths(phone.vault)).toEqual(['Work/Other.md', 'Work/Plan.md']);
    expect((await phone.trash.list()).length).toBe(0);
  });

  it('given a folder deleted with its files, when restored by its identifier, then it all comes back together', async () => {
    // Arrange
    const { cli } = await setup({ 'Work/Idea.md': 'idea', 'Work/Deep/Note.md': 'deep' });
    await deleteFolder(cli.services, warn, { folder: 'Work' });
    const [entry] = (await listTrash(cli.services, warn)).entries;

    // Act
    const report = await restoreFromTrash(cli.services, warn, { entry: entry?.id ?? '' });

    // Assert
    expect(report).toMatchObject({
      kind: 'folder',
      path: 'Work',
      files: ['Work/Deep/Note.md', 'Work/Idea.md'],
      folders: ['Work'],
      synced: true,
    });
    expect(await paths(cli.vault)).toEqual(['Work/Deep/Note.md', 'Work/Idea.md']);
  });

  it("given a note made at a deleted one's path since, when the deleted one is restored, then it comes back with a numbered name (AF-01)", async () => {
    // Arrange
    const { cli } = await setup({ 'Plan.md': 'the old plan' });
    await deleteNote(cli.services, warn, { note: 'Plan' });
    await cli.engine.save({ kind: 'note', name: 'Plan.md', body: encoder.encode('the new plan') });

    // Act
    const report = await restoreFromTrash(cli.services, warn, { entry: 'Plan.md' });

    // Assert
    expect(report).toMatchObject({
      from: 'Plan.md',
      path: 'Plan 1.md',
      renamed: [{ from: 'Plan.md', to: 'Plan 1.md' }],
    });
    expect(decoder.decode(await cli.vault.read('Plan 1.md'))).toBe('the old plan');
    expect(decoder.decode(await cli.vault.read('Plan.md'))).toBe('the new plan');
  });

  it.each([
    ['nothing at the path', 'Nothing.md', 'trash-entry-not-found'],
    ['a file deleted with its folder', 'Work/Idea.md', 'trash-entry-in-folder'],
  ])('given %s, when restored, then it is refused, exit 2, and nothing changes', async (_case, given, code) => {
    // Arrange
    const { cli } = await setup({ 'Work/Idea.md': 'idea', 'Plan.md': 'plan' });
    await deleteFolder(cli.services, warn, { folder: 'Work' });

    // Act
    const act = restoreFromTrash(cli.services, warn, { entry: given });

    // Assert
    await expect(act).rejects.toMatchObject({ code });
    expect(exitCodeFor(code)).toBe(2);
    expect(await paths(cli.vault)).toEqual(['Plan.md']);
  });

  it('given a path deleted twice, when restored by it, then it is refused as ambiguous, exit 2', async () => {
    // Arrange
    const { cli } = await setup({ 'Plan.md': 'first' });
    await deleteNote(cli.services, warn, { note: 'Plan' });
    await cli.engine.save({ kind: 'note', name: 'Plan.md', body: encoder.encode('second') });
    await deleteNote(cli.services, warn, { note: 'Plan' });

    // Act
    const act = restoreFromTrash(cli.services, warn, { entry: 'Plan.md' });

    // Assert
    await expect(act).rejects.toMatchObject({ code: 'trash-entry-ambiguous' });
    expect(exitCodeFor('trash-entry-ambiguous')).toBe(2);
  });

  it('given the server unreachable, when restored, then it is back here, waits to upload, and the warning names nothing', async () => {
    // Arrange
    const { cli, remote } = await setup({ 'Secret.md': 'secret words' });
    await deleteNote(cli.services, warn, { note: 'Secret' });
    remote.failNext('listChanges', new RemoteUnavailableError());
    const warned = vi.fn();

    // Act
    const report = await restoreFromTrash(cli.services, warned, { entry: 'Secret.md' });

    // Assert
    expect(report.synced).toBe(false);
    expect(await paths(cli.vault)).toEqual(['Secret.md']);
    expect(await cli.items.countPending()).toBe(1);
    expect(warned).toHaveBeenCalledExactlyOnceWith(
      'sync-pending',
      expect.stringContaining('the restoring waits') as string,
    );
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/secret/iu);
  });
});

describe('the Trash on an agent device', () => {
  it.each([
    ['listTrash', (services: ReturnType<typeof createFakeServices>) => listTrash(services, warn)],
    [
      'restoreFromTrash',
      (services: ReturnType<typeof createFakeServices>) => restoreFromTrash(services, warn, { entry: 'Plan.md' }),
    ],
  ])('given an agent device, when %s runs, then it is refused before anything is read', async (_name, run) => {
    // Arrange
    const { cli } = await setup({}, true);

    // Act
    const act = run(cli.services);

    // Assert
    await expect(act).rejects.toBeInstanceOf(AgentDeviceRefusedError);
    await expect(act).rejects.toThrow('An agent device cannot use the Trash. Use a full device.');
  });
});

describe('formatTrash', () => {
  const entry = {
    id: 'n1',
    kind: 'note',
    path: 'Plan.md',
    trashedAt: '2027-01-14T09:00:00.000Z',
    purgeAt: '2027-02-13T09:00:00.000Z',
    daysLeft: 30,
    expired: false,
    files: ['Plan.md'],
    folders: [],
  };

  it.each<[string, TrashReport, string]>([
    ['an empty Trash', { entries: [] }, 'The Trash is empty.'],
    [
      'a note, a folder, the last day and an expired item',
      {
        entries: [
          entry,
          {
            ...entry,
            id: 'f1',
            kind: 'folder',
            path: 'Work',
            daysLeft: 1,
            files: ['Work/a.md', 'Work/b/c.png'],
            folders: ['Work', 'Work/b'],
          },
          { ...entry, id: 'd1', kind: 'drawing', path: 'Sketch.excalidraw', daysLeft: 0 },
          { ...entry, id: 'a1', kind: 'attachment', path: 'scan.png', daysLeft: 0, expired: true },
        ],
      },
      [
        'Plan.md (note), deleted 2027-01-14, 30 days left. Id n1',
        'Work (folder, with 2 files and 1 folder), deleted 2027-01-14, 1 day left. Id f1',
        'Sketch.excalidraw (drawing), deleted 2027-01-14, purged today. Id d1',
        'scan.png (attachment), deleted 2027-01-14, purged soon. Id a1',
        '',
        'Restore one with `mosaic trash restore <path or id>`.',
      ].join('\n'),
    ],
  ])('given %s, when shown, then lists it', (_case, report, text) => {
    expect(formatTrash(report, 'UTC')).toBe(text);
  });
});

describe('formatTrashRestored', () => {
  const base = { id: 'n1', synced: true, renamed: [] };

  it.each([
    [
      { kind: 'note', from: 'Plan.md', path: 'Plan.md', files: ['Plan.md'], folders: [] },
      'Restored Plan.md and uploaded the change.',
    ],
    [
      {
        kind: 'note',
        from: 'Plan.md',
        path: 'Plan 1.md',
        files: ['Plan 1.md'],
        folders: [],
        renamed: [{ from: 'Plan.md', to: 'Plan 1.md' }],
        synced: false,
      },
      'Restored Plan.md as Plan 1.md: a file named Plan.md is there now.',
    ],
    [
      {
        kind: 'folder',
        from: 'Work',
        path: 'Work',
        files: ['Work/a 1.md', 'Work/b/c.md'],
        folders: ['Work', 'Work/b'],
        renamed: [{ from: 'Work/a.md', to: 'Work/a 1.md' }],
      },
      'Restored the folder Work with 2 files and 1 folder in it, and uploaded the change. Work/a.md came back as Work/a 1.md: a file of that name is there now.',
    ],
    [
      { kind: 'folder', from: 'Empty', path: 'Empty', files: [], folders: ['Empty'] },
      'Restored the folder Empty and uploaded the change.',
    ],
  ] as const)('given %j, when shown, then says %j', (report, message) => {
    expect(
      formatTrashRestored({
        ...base,
        ...report,
        files: [...report.files],
        folders: [...report.folders],
        renamed: 'renamed' in report ? [...report.renamed] : [],
      }),
    ).toBe(message);
  });
});
