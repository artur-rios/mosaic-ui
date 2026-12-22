// A full device's projects over real records, keys and sync, with no remote reached: what the projects' stores and
// screens are tested with. Imported by tests only.
import {
  AgentKeyStore,
  Comments,
  HistoryReview,
  ItemHistory,
  VaultTrash,
  Events,
  joinProjectWorkItems,
  loadOrCreateDeviceKeys,
  Milestones,
  ProjectContentKeys,
  Projects,
  ProjectViews,
  recordStoreLastViews,
  recordStoreRoadmapPlaces,
  RecordStoreContentKeyUploads,
  RecordStoreSyncItems,
  storedKeyRing,
  SyncEngine,
  Notes,
  VaultInbox,
  VaultKeyStore,
  WorkItems,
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
  /** The projects' tasks (UC-32), plugged into the projects unless the test gave its own work items. */
  workItems: WorkItems;
  /** The device's notes, over the same items and sync: its Trash holds both (UC-31). */
  notes: Notes;
  /** The calendar's events (UC-41), over the same items and sync. */
  events: Events;
  /** The issue projects' milestones (UC-65), which the work items name and the projects move and trash with theirs. */
  milestones: Milestones;
  /** The projects' views (UC-66), the one each project was last shown in kept in this device's records. */
  views: ProjectViews;
  /**
   * The issues' threads (UC-64), written as this device, `This laptop`, a full one or an agent per `agent`; the devices
   * `devices` names are the account's others.
   */
  comments: Comments;
  /** This device's id: the writer of the comments it writes. */
  deviceId: string;
  /** The threads as another device of the account, `deviceId`, writes them here, as a sync would bring them. */
  commentsAs: (deviceId: string) => Comments;
  engine: SyncEngine;
  storage: MemorySecureStorage;
  /** With `history`, the vault's history (UC-69), each change recorded, reviewed and undone; otherwise null. */
  review: HistoryReview | null;
  /** Makes the vault's Inbox (FR-PJ-03), as unlocking does. */
  makeInbox: () => Promise<void>;
  close: () => void;
}

/**
 * A device holding the vault's keys, or, with `agent`, an agent device's keys only; its boards' work items are
 * `workItems`, and its projects' `projectWorkItems` (UC-31), when given: otherwise its tasks (UC-32).
 */
export async function projectsDevice({
  agent = false,
  workItems,
  projectWorkItems,
  devices = {},
  history = false,
}: {
  /** Records each change in the history (FR-HI-01), reviewed and undone (UC-69). */
  history?: boolean;
  agent?: boolean;
  workItems?: BoardWorkItems;
  projectWorkItems?: ProjectWorkItems;
  devices?: Record<string, { name: string; kind: 'Full' | 'Agent' }>;
} = {}): Promise<ProjectsDevice> {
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
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const signing = { id: crypto.randomUUID(), signingPrivateKey: deviceKeys.signingPrivateKey };
  const itemHistory = history
    ? new ItemHistory({ items: () => Promise.resolve(items), sync: engine, device: () => Promise.resolve(signing) })
    : null;
  const recorded = itemHistory === null ? {} : { history: itemHistory };
  const tasks: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    milestones: () => milestones,
    ...recorded,
  });
  const milestones: Milestones = new Milestones({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    workItems: () => tasks,
    ...recorded,
  });
  const views: ProjectViews = new ProjectViews({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    workItems: () => tasks,
    lastViews: recordStoreLastViews(() => Promise.resolve(store)),
    roadmapPlaces: recordStoreRoadmapPlaces(() => Promise.resolve(store)),
    ...recorded,
  });
  const fakes = workItems !== undefined || projectWorkItems !== undefined;
  const projects: Projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    workItems: workItems ?? (fakes ? undefined : tasks.board),
    projectWorkItems: projectWorkItems ?? (fakes ? undefined : joinProjectWorkItems(tasks.project, milestones.project)),
    views,
    ...recorded,
  });
  // Each comment a millisecond after the one before, so the thread's order is the order they were written.
  let lastAt = 0;
  const clock = { now: () => new Date((lastAt = Math.max(Date.now(), lastAt + 1))) };
  const deviceOf = (deviceId: string) =>
    Promise.resolve(
      deviceId === signing.id
        ? { name: 'This laptop', kind: agent ? ('Agent' as const) : ('Full' as const) }
        : (devices[deviceId] ?? { name: 'another device', kind: null }),
    );
  const commentsBy = (writer: { id: string; signingPrivateKey: Uint8Array }) =>
    new Comments({
      items: () => Promise.resolve(items),
      sync: engine,
      keys,
      device: () => Promise.resolve(writer),
      clock,
      devices: deviceOf,
      ...recorded,
    });
  const comments = commentsBy(signing);
  const notes = new Notes({
    vault: () => Promise.resolve(folder),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
  });
  const review =
    itemHistory === null
      ? null
      : new HistoryReview({
          history: () => itemHistory,
          items: () => Promise.resolve(items),
          devices: deviceOf,
          device: () => Promise.resolve(signing),
          keys,
          targets: () => ({
            workItems: tasks,
            milestones,
            projects,
            views,
            comments,
            trash: new VaultTrash({ notes, projects, workItems: tasks, milestones }),
          }),
        });
  return {
    review,
    projects,
    workItems: tasks,
    comments,
    deviceId: signing.id,
    commentsAs: (deviceId) => commentsBy({ id: deviceId, signingPrivateKey: deviceKeys.signingPrivateKey }),
    notes,
    events: new Events({ items: () => Promise.resolve(items), sync: engine, keys }),
    milestones,
    views,
    engine,
    storage,
    makeInbox: () =>
      new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }).ensure().then(() => undefined),
    close,
  };
}
