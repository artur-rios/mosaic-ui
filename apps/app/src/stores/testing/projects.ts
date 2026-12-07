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
  VaultKeyStore,
  type BoardWorkItems,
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

/** A sync whose finished syncs the test announces. */
export class FakeProjectsSync {
  private readonly listeners = new Set<(state: SyncState) => void>();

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
  engine: SyncEngine;
  storage: MemorySecureStorage;
  close: () => void;
}

/**
 * A device holding the vault's keys, or, with `agent`, an agent device's keys only; its boards' work items are
 * `workItems`, none when absent, until tasks (UC-32) and issues (UC-61) exist.
 */
export async function projectsDevice({
  agent = false,
  workItems,
}: { agent?: boolean; workItems?: BoardWorkItems } = {}): Promise<ProjectsDevice> {
  const vault = await unlockedVault();
  const storage = new MemorySecureStorage();
  if (agent) {
    await new AgentKeyStore(storage).save({ contentKeys: new Map([[PROJECT_A_KEY_ID, vault.keys.vaultKey]]) });
  } else {
    await new VaultKeyStore(storage).save(vault.keys);
  }
  const { store, close } = await createMemoryRecordStore();
  const items = new RecordStoreSyncItems(store, { vault: new MemoryVaultStore(), trash: new MemoryVaultStore() });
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
    }),
    engine,
    storage,
    close,
  };
}
