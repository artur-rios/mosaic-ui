import { loadOrCreateDeviceKeys, type DeviceKeys } from '../crypto/device-keys';
import { DropboxRemote } from '../remotes/dropbox/dropbox-remote';
import { FolderRemote } from '../remotes/folder/folder-remote';
import { folderSelf } from '../remotes/folder/folder-self';
import type { Remote, WrappedContentKey } from '../remotes/remote';
import { SyncEngine } from '../sync/sync-engine';
import { RecordStoreSyncItems } from '../sync/sync-items';
import type { RecordStore } from '../storage/record-store';
import { storedKeyRing } from '../sync/sync-sources';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { KeyReplacer } from '../vault/replace-keys';
import { passphraseBytes, randomKey, wrapContentKey, wrapVaultKey, type Argon2idLimits } from '../vault/vault-crypto';
import { VaultKeyStore, type VaultKeys } from '../vault/vault-keys';
import { FakeClock } from './fake-clock';
import { FakeDropbox } from './fake-dropbox';
import { fakeDropboxClient } from './fake-dropbox-client';
import { createMemoryRecordStore } from './memory-record-store';
import { MemoryRemote } from './memory-remote';
import { MemorySecureStorage } from './memory-secure-storage';
import { MemoryVaultStore } from './memory-vault-store';

// A vault on one remote and the devices of a key replacement's tests (UC-59), each with its own secure storage, records,
// keys, signatures and sync: real crypto throughout. The remote is the in-memory one, which answers as the server does,
// a folder (UC-56), or Dropbox's app folder through the fake Dropbox (UC-57). Imported by tests only.

export type Backend = 'server' | 'folder' | 'dropbox';

export const PASSPHRASE = 'correct horse battery staple';
export const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
export const PROJECT_A = 'a1111111-0000-4000-8000-000000000000';
export const PROJECT_B = 'b2222222-0000-4000-8000-000000000000';
export const LIGHT: Argon2idLimits = { opsLimit: 1, memLimit: 8192 };

const START = new Date('2026-12-14T10:00:00.000Z');

export interface WorldDevice {
  id: string;
  name: string;
  kind: 'Full' | 'Agent';
  storage: MemorySecureStorage;
  deviceKeys: DeviceKeys;
  remote: Remote;
  items: RecordStoreSyncItems;
  /** The device's records, and its vault folder and Trash: what a CLI's data folder holds. */
  store: RecordStore;
  vaultFiles: MemoryVaultStore;
  trash: MemoryVaultStore;
  engine: SyncEngine;
  contentKeys: ProjectContentKeys;
  replacer: KeyReplacer;
  /** The vault's keys this device holds now; null on an agent device. */
  vault(): Promise<VaultKeys | null>;
}

export interface World {
  backend: Backend;
  clock: FakeClock;
  /** The vault's first keys, which every device held before any replacement. */
  keys: VaultKeys;
  /** The in-memory remote, for the server; null otherwise. */
  memory: MemoryRemote | null;
  /** The folder's files, for a folder or Dropbox; null for the server. */
  files: MemoryVaultStore | null;
  fake: FakeDropbox | null;
  device(name: string, options?: { agentOf?: string[] }): Promise<WorldDevice>;
  close(): void;
}

/** A vault with its personal key and two projects' keys, its envelopes opened by PASSPHRASE, on `backend`. */
export async function keyReplacementWorld(backend: Backend): Promise<World> {
  const clock = new FakeClock(START);
  const vaultKey = await randomKey();
  const contentKeys = new Map<string, Uint8Array>([
    [PERSONAL, await randomKey()],
    [PROJECT_A, await randomKey()],
    [PROJECT_B, await randomKey()],
  ]);
  const keys: VaultKeys = { vaultKey, personalKeyId: PERSONAL, contentKeys, projectKeys: new Map() };
  const wrapped: WrappedContentKey[] = [];
  for (const [keyId, key] of contentKeys) {
    const kind = keyId === PERSONAL ? 'Personal' : 'Project';
    wrapped.push({ keyId, kind, wrappedKey: await wrapContentKey(vaultKey, keyId, kind, key) });
  }
  const envelopes = {
    passphrase: await wrapVaultKey(vaultKey, passphraseBytes(PASSPHRASE), 'passphrase', LIGHT),
    recovery: await wrapVaultKey(vaultKey, new Uint8Array(20), 'recovery', LIGHT),
  };
  const closers: (() => void)[] = [];
  const memory = backend === 'server' ? new MemoryRemote() : null;
  if (memory !== null) {
    memory.clock = clock;
  }
  const files = backend === 'folder' ? new MemoryVaultStore(clock) : null;
  const fake = backend === 'dropbox' ? new FakeDropbox() : null;
  const dropboxAccount = fake === null ? null : (await fakeDropboxClient(fake, undefined, { clock })).accountId;
  const devices: WorldDevice[] = [];
  let created = false;

  const remoteFor = async (id: string, storage: MemorySecureStorage, name: string): Promise<Remote> => {
    if (memory !== null) {
      return memory.as(id);
    }
    const options = {
      clock,
      program: name,
      expectsVault: created,
      self: folderSelf(
        () => Promise.resolve(storage),
        () => ({ name, platform: 'Linux' as const, client: 'App' as const }),
        () => Promise.resolve(id),
      ),
      wait: (ms: number) => {
        clock.advance(ms);
        return Promise.resolve();
      },
    };
    if (files !== null) {
      return new FolderRemote(files, options);
    }
    if (fake === null) {
      throw new Error('Dropbox is faked for a Dropbox world only.');
    }
    const { client } = await fakeDropboxClient(fake, dropboxAccount ?? undefined, { clock, storage });
    return new DropboxRemote(client, options);
  };

  const device = async (name: string, options: { agentOf?: string[] } = {}): Promise<WorldDevice> => {
    const storage = new MemorySecureStorage();
    const id = crypto.randomUUID();
    const agent = options.agentOf !== undefined;
    if (agent) {
      await new AgentKeyStore(storage).save({
        contentKeys: new Map(
          (options.agentOf ?? []).map((keyId) => [keyId, (contentKeys.get(keyId) ?? new Uint8Array()).slice()]),
        ),
      });
    } else {
      await new VaultKeyStore(storage).save(keys);
    }
    const deviceKeys = await loadOrCreateDeviceKeys(storage);
    const remote = await remoteFor(id, storage, name);
    if (memory !== null) {
      if (!created) {
        await memory.createVault({ envelopes, contentKeys: wrapped });
        created = true;
      }
      memory.addDevice({
        id,
        name,
        platform: 'Linux',
        client: agent ? 'Cli' : 'App',
        kind: agent ? 'Agent' : 'Full',
        projects: agent ? [...(options.agentOf ?? [])] : null,
        signedInAt: START,
        lastActiveAt: START,
        current: false,
        encryptionPublicKey: deviceKeys.encryptionPublicKey,
        signingPublicKey: deviceKeys.signingPublicKey,
      });
    } else if (!created) {
      if (agent) {
        throw new Error('The first device of a folder vault is a full device.');
      }
      await remote.createVault({ envelopes, contentKeys: wrapped });
      created = true;
    } else {
      const first = devices.find((each) => each.kind === 'Full');
      await (first?.remote as FolderRemote).addPairedDevice({
        id,
        name,
        platform: 'Linux',
        client: agent ? 'Cli' : 'App',
        kind: agent ? 'Agent' : 'Full',
        projects: agent ? [...(options.agentOf ?? [])].sort() : null,
        encryptionPublicKey: deviceKeys.encryptionPublicKey,
        signingPublicKey: deviceKeys.signingPublicKey,
      });
    }
    const { store, close } = await createMemoryRecordStore();
    closers.push(close);
    const vaultFiles = new MemoryVaultStore(clock);
    const trash = new MemoryVaultStore(clock);
    const items = new RecordStoreSyncItems(store, { vault: vaultFiles, trash, clock });
    const projectKeys = new ProjectContentKeys({
      storage: () => Promise.resolve(storage),
      uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
      now: () => clock.now().getTime(),
    });
    const engine = new SyncEngine({
      remote: () => remote,
      items: () => Promise.resolve(items),
      keys: () => storedKeyRing(storage),
      contentKeys: projectKeys,
      device: () => Promise.resolve({ id, signingPrivateKey: deviceKeys.signingPrivateKey }),
      clock,
      retryMs: 60_000,
      pushDelayMs: 60_000,
    });
    closers.push(() => {
      void engine.stop();
    });
    const replacer = new KeyReplacer({
      remote: () => remote,
      storage: () => Promise.resolve(storage),
      keys: projectKeys,
      sync: engine,
      limits: LIGHT,
      renewalMs: 0,
      clock,
    });
    const made: WorldDevice = {
      id,
      name,
      kind: agent ? 'Agent' : 'Full',
      storage,
      deviceKeys,
      remote,
      items,
      store,
      vaultFiles,
      trash,
      engine,
      contentKeys: projectKeys,
      replacer,
      vault: () => new VaultKeyStore(storage).load(),
    };
    devices.push(made);
    return made;
  };

  return {
    backend,
    clock,
    keys,
    memory,
    files,
    fake,
    device,
    close: () => {
      for (const close of closers.splice(0)) {
        close();
      }
    },
  };
}
