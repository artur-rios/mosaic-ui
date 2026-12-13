import { afterEach, describe, expect, it } from 'vitest';

import { createDeviceVault, LocalDeviceStore } from '../keeping/device-vault';
import { ItemHistory } from '../history/item-history';
import { VaultInbox } from '../projects/inbox';
import { ISSUE_COUNTER_KIND, readIssueCounterRecord } from '../projects/project-records';
import { Projects } from '../projects/projects';
import { WorkItems } from '../projects/work-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { SyncEngine } from './sync-engine';
import { RecordStoreSyncItems } from './sync-items';
import { storedKeyRing, storedSigningDevice } from './sync-sources';

// A vault kept on the device only (UC-54, FR-VK-23): the same engine keeps its items, and never reaches a remote. What a
// sync does on a server that a device alone can do, it does here: an issue is numbered from its project's counter as
// the device holds it (UC-61), so issues work without a server.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function deviceOnly() {
  const clock = new FakeClock(new Date('2026-12-12T10:00:00.000Z'));
  const storage = new MemorySecureStorage();
  await createDeviceVault(storage);
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  let reached = 0;
  const engine = new SyncEngine({
    remote: () => {
      reached += 1;
      throw new Error('A vault kept on the device has no remote.');
    },
    keptOnDevice: true,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => storedSigningDevice(storage),
    clock,
    retryMs: 60_000,
    pushDelayMs: 60_000,
  });
  closers.push(() => {
    void engine.stop();
  });
  const history = new ItemHistory({
    items: () => Promise.resolve(items),
    sync: engine,
    device: () => storedSigningDevice(storage),
    clock,
  });
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    projects: () => projects,
    vault: () => Promise.resolve(new MemoryVaultStore(clock)),
    clock,
    history,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
    history,
  });
  await new VaultInbox({ keys, items: () => Promise.resolve(items), sync: engine }).ensure();
  return { engine, items, projects, workItems, history, storage, clock, reached: () => reached };
}

describe('SyncEngine kept on the device (UC-54, FR-VK-23)', () => {
  it('given issues created in a vault kept on the device, when it syncs, then they are numbered in turn from the counter it holds, and no remote is reached', async () => {
    // Arrange
    const { engine, projects, workItems, items, reached, clock } = await deviceOnly();
    const app = await projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    const first = await workItems.createIssue({ project: 'app', title: 'Sign-in fails' });
    clock.advance(1_000);
    const second = await workItems.createIssue({ project: 'app', title: 'Fix the login' });

    // Act
    const done = await engine.sync();

    // Assert
    expect(done.state.status).toBe('synced');
    expect(done.pushed).toBe(0);
    expect((await workItems.task(first.id))?.number).toBe(1);
    expect((await workItems.task(second.id))?.number).toBe(2);
    const [counter] = await items.ofKind(ISSUE_COUNTER_KIND);
    expect(counter === undefined ? null : readIssueCounterRecord(counter.body)).toMatchObject({
      project: app.id,
      nextNumber: 3,
    });
    expect(reached()).toBe(0);
  });

  it('given an issue numbered, when another is created and the vault syncs again, then it takes the next number', async () => {
    // Arrange
    const { engine, projects, workItems } = await deviceOnly();
    await projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await workItems.createIssue({ project: 'app', title: 'Sign-in fails' });
    await engine.sync();
    const later = await workItems.createIssue({ project: 'app', title: 'Fix the login' });

    // Act
    await engine.pull();

    // Assert
    expect((await workItems.task(later.id))?.number).toBe(2);
  });

  it('given a vault kept on the device, when its history is read, then its entries are signed with the identifier of its own', async () => {
    // Arrange
    const { projects, workItems, history, storage } = await deviceOnly();
    await projects.create({ kind: 'Normal', name: 'Home', key: 'home' });

    // Act
    const task = await workItems.createTask({ project: 'home', title: 'Water the plants' });

    // Assert
    const [entry] = await history.entriesOf(task.id);
    expect(entry?.device).toBe(await new LocalDeviceStore(storage).load());
  });

  it('given a vault kept on the device, when a device is named, then it is "This device", and any other "another device"', async () => {
    // Arrange
    const { engine, storage } = await deviceOnly();
    const own = (await new LocalDeviceStore(storage).load()) ?? '';

    // Act
    const named = [await engine.deviceOf(own.toUpperCase()), await engine.deviceOf(crypto.randomUUID())];

    // Assert
    expect(named).toEqual([
      { name: 'This device', kind: 'Full' },
      { name: 'another device', kind: null },
    ]);
  });

  it('given a vault kept on the device, when asked, then the engine says so', async () => {
    // Act
    const { engine } = await deviceOnly();

    // Assert
    expect(engine.keptOnDevice).toBe(true);
  });
});
