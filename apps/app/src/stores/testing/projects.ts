// A full device's projects over real records, keys and sync, with no remote reached: what the projects' stores and
// screens are tested with. Imported by tests only.
import {
  AgentKeyStore,
  ProjectContentKeys,
  Projects,
  RecordStoreContentKeyUploads,
  RecordStoreSyncItems,
  storedKeyRing,
  SyncEngine,
  Notes,
  VaultInbox,
  VaultKeyStore,
  type BoardWorkItems,
  type ProjectWorkItems,
  type RemoteChange,
  type SyncState,
} from '@mosaic/core';
import {
  createMemoryRecordStore,
  MemoryRemote,
  MemorySecureStorage,
  MemoryVaultStore,
  PROJECT_A_KEY_ID,
  unlockedVault,
} from '@mosaic/core/testing';

/** A sync whose finished syncs, and other devices' changes heard, the test announces. */
export class FakeProjectsSync {
  private readonly listeners = new Set<(state: SyncState) => void>();
  private readonly changes = new Set<(change: RemoteChange) => void>();

  onRemoteChange(listener: (change: RemoteChange) => void) {
    this.changes.add(listener);
    return () => this.changes.delete(listener);
  }

  heard(change: RemoteChange) {
    for (const listener of this.changes) {
      listener(change);
    }
  }

  subscribe(listener: (state: SyncState) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  synced(at: Date) {
    for (const listener of this.listeners) {
      listener({ status: 'synced', pending: 0, rejected: 0, lastSyncedAt: at, failure: null });
    }
  }
}

export interface ProjectsDevice {
  projects: Projects;
  /** The device's notes, over the same items and sync: its Trash holds both (UC-31). */
  notes: Notes;
  engine: SyncEngine;
  storage: MemorySecureStorage;
  /** Makes the vault's Inbox (FR-PJ-03), as unlocking does. */
  makeInbox: () => Promise<void>;
  close: () => void;
}

/**
 * A device holding the vault's keys, or, with `agent`, an agent device's keys only; its boards' work items are
 * `workItems`, and its projects' `projectWorkItems` (UC-31), none when absent, until tasks (UC-32) and issues (UC-61)
 * exist.
 */
export async function projectsDevice({
  agent = false,
  workItems,
  projectWorkItems,
}: { agent?: boolean; workItems?: BoardWorkItems; projectWorkItems?: ProjectWorkItems } = {}): Promise<ProjectsDevice> {
  const vault = await unlockedVault();
  const storage = new MemorySecureStorage();
  if (agent) {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, vault.keys.vaultKey]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  const { store, close } = await createMemoryRecordStore();
  const folder = new MemoryVaultStore();
  const items = new RecordStoreSyncItems(store, { vault: folder, trash: new MemoryVaultStore() });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
  });
  const engine = new SyncEngine({
    remote: () => new MemoryRemote(),
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve(null),
  });
  return {
    projects: new Projects({
      items: () => Promise.resolve(items),
      sync: engine,
      keys,
      ...(workItems === undefined ? {} : { workItems }),
      ...(projectWorkItems === undefined ? {} : { projectWorkItems }),
    }),
    notes: new Notes({
      vault: () => Promise.resolve(folder),
      items: () => Promise.resolve(items),
      sync: engine,
      settings: () => Promise.resolve(store),
    }),
    engine,
    storage,
    makeInbox: () =>
      new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }).ensure().then(() => undefined),
    close,
  };
}
