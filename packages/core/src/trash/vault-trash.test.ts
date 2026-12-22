import { afterEach, describe, expect, it } from 'vitest';

import { Events } from '../calendar/events';
import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { Notes } from '../notes/notes';
import { Projects } from '../projects/projects';
import { SyncEngine } from '../sync/sync-engine';
import { storedKeyRing } from '../sync/sync-sources';
import { RecordStoreSyncItems } from '../sync/sync-items';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { unlockedVault } from '../testing/unlocked-vault';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { TrashEntryAmbiguousError } from './trash';
import { VaultTrash } from './vault-trash';

// The vault's one Trash (UC-51, UC-52): the notes, drawings, files and folders deleted, and the projects (UC-31), listed
// together, the latest first, each restored or deleted permanently by its own kind.

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

async function setUp() {
  const vault = await unlockedVault();
  const clock = new FakeClock(new Date('2026-12-07T10:00:00.000Z'));
  const storage = new MemorySecureStorage();
  await new VaultKeyStore(storage).save(vault.keys);
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const folder = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault: folder, trash: new MemoryVaultStore(clock), clock });
  const keys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const engine = new SyncEngine({
    remote: () => vault.remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys: keys,
    device: () => Promise.resolve({ id: crypto.randomUUID(), signingPrivateKey: deviceKeys.signingPrivateKey }),
    clock,
  });
  closers.push(() => {
    void engine.stop();
  });
  const notes = new Notes({
    vault: () => Promise.resolve(folder),
    items: () => Promise.resolve(items),
    sync: engine,
    settings: () => Promise.resolve(store),
    clock,
  });
  const projects = new Projects({ items: () => Promise.resolve(items), sync: engine, keys, clock });
  const events = new Events({ items: () => Promise.resolve(items), sync: engine, keys, clock, timeZone: 'UTC' });
  return { clock, notes, projects, events, trash: new VaultTrash({ notes, projects, events }) };
}

describe('VaultTrash', () => {
  it('given a note and a project deleted, when the Trash is read, then both are listed, the latest first', async () => {
    // Arrange
    const { clock, notes, projects, trash } = await setUp();
    await notes.create({ name: 'Plan', folder: '' });
    await projects.create({ kind: 'Normal', name: 'Home' });
    await notes.trash('Plan.md');
    clock.advance(1_000);
    await projects.delete('home');

    // Act
    const entries = await trash.trashEntries();

    // Assert
    expect(entries.map((entry) => [entry.kind, entry.path, entry.project?.key])).toEqual([
      ['project', 'Home', 'home'],
      ['note', 'Plan.md', undefined],
    ]);
  });

  it('given a project deleted whose name and key were taken since, when restored by its name, then it comes back numbered, and says so', async () => {
    // Arrange
    const { projects, trash } = await setUp();
    await projects.create({ kind: 'Issue', name: 'Work' });
    await projects.delete('work');
    await projects.create({ kind: 'Normal', name: 'Work' });

    // Act
    const restored = await trash.restore('WORK');

    // Assert
    expect(restored).toMatchObject({
      kind: 'project',
      from: 'Work',
      path: 'Work 2',
      files: [],
      folders: [],
      renamed: [],
      project: { kind: 'Issue', key: 'work-2', fromKey: 'work' },
    });
    expect((await projects.list()).map((project) => project.name)).toEqual(['Work', 'Work 2']);
  });

  it('given a note deleted, when restored through the Trash, then it is the notes that restore it', async () => {
    // Arrange
    const { notes, trash } = await setUp();
    await notes.create({ name: 'Plan', folder: '' });
    await notes.trash('Plan.md');

    // Act
    const restored = await trash.restore('Plan.md');

    // Assert
    expect(restored).toMatchObject({ kind: 'note', path: 'Plan.md' });
    expect(restored.project).toBeUndefined();
    expect(await trash.trashEntries()).toEqual([]);
  });

  it('given a folder and a project of one name in the Trash, when one is named, then it asks for the identifier', async () => {
    // Arrange
    const { notes, projects, trash } = await setUp();
    await notes.createFolder('Home');
    await projects.create({ kind: 'Normal', name: 'Home' });
    await notes.trash('Home');
    await projects.delete('home');

    // Act
    const finding = trash.restore('home');

    // Assert
    await expect(finding).rejects.toBeInstanceOf(TrashEntryAmbiguousError);
  });

  it('given a project and a note deleted, when one is deleted permanently and then the Trash emptied, then each goes by its kind', async () => {
    // Arrange
    const { notes, projects, trash } = await setUp();
    await notes.create({ name: 'Plan', folder: '' });
    const home = await projects.create({ kind: 'Normal', name: 'Home' });
    await projects.create({ kind: 'Normal', name: 'Work' });
    await notes.trash('Plan.md');
    await projects.delete('home');
    await projects.delete('work');

    // Act
    const deleted = await trash.deletePermanently(home.id);
    const emptied = await trash.emptyTrash();

    // Assert
    expect(deleted.entry).toMatchObject({ kind: 'project', path: 'Home' });
    expect(emptied.map(({ entry }) => entry.path).sort()).toEqual(['Plan.md', 'Work']);
    expect(await trash.trashEntries()).toEqual([]);
  });

  it('given no projects, as without a vault of projects, when the Trash is read, then it holds the notes alone', async () => {
    // Arrange
    const { notes } = await setUp();
    await notes.create({ name: 'Plan', folder: '' });
    await notes.trash('Plan.md');
    const trash = new VaultTrash({ notes, projects: null });

    // Act
    const entries = await trash.trashEntries();

    // Assert
    expect(entries.map((entry) => entry.path)).toEqual(['Plan.md']);
  });

  it('given an event deleted beside a note, when the Trash is read, restored and emptied, then the event is an entry of its own that the events restore and delete (UC-41 AF-02)', async () => {
    // Arrange
    const { clock, notes, events, trash } = await setUp();
    await notes.create({ name: 'Plan', folder: '' });
    await notes.trash('Plan.md');
    clock.advance(1_000);
    const dentist = await events.create({ title: 'Dentist', start: '2026-12-10T15:00', end: '2026-12-10T15:30' });
    await events.delete(dentist.id);

    // Act
    const listed = await trash.trashEntries();
    const restored = await trash.restore('Dentist');
    await events.delete(dentist.id);
    const emptied = await trash.emptyTrash();

    // Assert
    expect(listed.map((entry) => [entry.kind, entry.path, entry.event])).toEqual([
      ['event', 'Dentist', { date: '2026-12-10', time: '15:00', repeats: false }],
      ['note', 'Plan.md', undefined],
    ]);
    expect(restored).toMatchObject({
      id: dentist.id,
      kind: 'event',
      from: 'Dentist',
      path: 'Dentist',
      files: [],
      folders: [],
      renamed: [],
      event: { date: '2026-12-10', time: '15:00', repeats: false },
    });
    expect(emptied.map(({ entry }) => entry.kind).sort()).toEqual(['event', 'note']);
    expect(await events.events()).toEqual([]);
  });
});
