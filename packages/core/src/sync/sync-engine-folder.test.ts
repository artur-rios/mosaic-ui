import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { HISTORY_ENTRY_KIND } from '../history/history-records';
import { ItemHistory } from '../history/item-history';
import { ISSUE_COUNTER_KIND, readIssueCounterRecord } from '../projects/project-records';
import { Projects } from '../projects/projects';
import { WorkItems } from '../projects/work-items';
import { LOCK_FILE } from '../remotes/folder/folder-lock';
import { FolderRemote } from '../remotes/folder/folder-remote';
import { FakeClock } from '../testing/fake-clock';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { sampleEnvelopes } from '../testing/sample-vault';
import { PROJECT_A_KEY_ID, unlockedVault } from '../testing/unlocked-vault';
import type { VaultKeys } from '../vault/vault-keys';
import { AgentKeyStore } from '../vault/agent-keys';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore } from '../vault/vault-keys';
import { SyncEngine } from './sync-engine';
import { storedKeyRing } from './sync-sources';
import { RecordStoreSyncItems } from './sync-items';

// UC-56, syncing through a folder on the computer: the desktop app and the CLI as two devices sharing one folder remote,
// over real records, keys, signatures and sync. Creating, editing, deleting and merging (steps 6 and 7); the folder
// unreachable or emptied, which never removes anything here (AF-03); the lock held (AF-02); the Trash purged once a day
// by a full device (FR-TR-07); issues numbered under the lock (UC-61 AF-03); old history entries removed (UC-69 AF-03).

const DAY = 86_400_000;
const TEXT = new TextEncoder();
const closers: (() => void)[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Folder {
  keys: VaultKeys;
  files: MemoryVaultStore;
  clock: FakeClock;
}

/** A vault made in a folder remote, with its personal key and two projects' keys. */
async function folderVault(files: MemoryVaultStore = new MemoryVaultStore()): Promise<Folder> {
  const unlocked = await unlockedVault();
  await new FolderRemote(files).createVault({
    envelopes: sampleEnvelopes(),
    contentKeys: await unlocked.remote.listContentKeys(),
  });
  return { keys: unlocked.keys, files, clock: new FakeClock(new Date('2026-12-13T10:00:00.000Z')) };
}

interface Options {
  agentKeys?: Map<string, Uint8Array>;
  /** Runs while the device waits for the folder's lock. */
  onWait?: () => void;
}

async function device({ keys, files, clock }: Folder, program: string, { agentKeys, onWait }: Options = {}) {
  const storage = new MemorySecureStorage();
  if (agentKeys === undefined) {
    await new VaultKeyStore(storage).save(keys);
  } else {
    await new AgentKeyStore(storage).save({ contentKeys: agentKeys });
  }
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  const remote = new FolderRemote(files, {
    clock,
    program,
    expectsVault: true,
    wait: (ms) => {
      clock.advance(ms);
      onWait?.();
      return Promise.resolve();
    },
    self: () =>
      Promise.resolve({
        id,
        name: program,
        platform: 'Linux',
        client: program.includes('CLI') ? 'Cli' : 'App',
        kind: agentKeys === undefined ? 'Full' : 'Agent',
        projects: agentKeys === undefined ? null : [...agentKeys.keys()],
        encryptionPublicKey: deviceKeys.encryptionPublicKey,
        signingPublicKey: deviceKeys.signingPublicKey,
        signingPrivateKey: deviceKeys.signingPrivateKey,
        vaultKey: agentKeys === undefined ? keys.vaultKey : null,
      }),
  });
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const folder = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault: folder, trash: new MemoryVaultStore(clock), clock });
  const contentKeys = new ProjectContentKeys({
    storage: () => Promise.resolve(storage),
    uploads: () => Promise.resolve(new RecordStoreContentKeyUploads(store)),
    now: () => clock.now().getTime(),
  });
  const signing = { id, signingPrivateKey: deviceKeys.signingPrivateKey };
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys: () => storedKeyRing(storage),
    contentKeys,
    device: () => Promise.resolve(signing),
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
    device: () => Promise.resolve(signing),
    clock,
  });
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
    history,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
    history,
  });
  return { id, remote, engine, items, workItems, projects };
}

type Device = Awaited<ReturnType<typeof device>>;

const note = (name: string, text: string) => ({ kind: 'note', name, body: TEXT.encode(text) });

async function textOf(on: Device, itemId: string): Promise<string | null> {
  const item = await on.items.get(itemId);
  return item === null ? null : new TextDecoder().decode(item.body);
}

/** The desktop app and the CLI on one computer, both synced with a note the app made. */
async function appAndCli(files?: MemoryVaultStore) {
  const vault = await folderVault(files);
  const app = await device(vault, 'the Mosaic app');
  const cli = await device(vault, 'the Mosaic CLI');
  const { itemId } = await app.engine.save(note('Groceries.md', 'Milk\n'));
  await app.engine.sync();
  await cli.engine.sync();
  return { vault, app, cli, itemId };
}

describe('SyncEngine through a folder remote (UC-56 steps 6 and 7)', () => {
  it('given a note made in the app, when the CLI syncs, edits it and the app syncs, then both hold the edit', async () => {
    // Arrange
    const { app, cli, itemId } = await appAndCli();
    expect(await textOf(cli, itemId)).toBe('Milk\n');

    // Act
    await cli.engine.save({ ...note('Groceries.md', 'Milk\nBread\n'), itemId });
    const pushed = await cli.engine.sync();
    const pulled = await app.engine.sync();

    // Assert
    expect(pushed.state).toMatchObject({ status: 'synced', pending: 0, rejected: 0 });
    expect(pulled.state).toMatchObject({ status: 'synced', rejected: 0 });
    expect(await textOf(app, itemId)).toBe('Milk\nBread\n');
  });

  it('given both programs edited the note at once, when both sync, then the edits merge and both hold the same note', async () => {
    // Arrange
    const { app, cli, itemId } = await appAndCli();
    await app.engine.save({ ...note('Groceries.md', 'Eggs\nMilk\n'), itemId });
    await cli.engine.save({ ...note('Groceries.md', 'Milk\nBread\n'), itemId });

    // Act
    await app.engine.sync();
    const merging = await cli.engine.sync();
    await app.engine.sync();

    // Assert
    expect(merging.state.pending).toBe(0);
    expect(await textOf(cli, itemId)).toBe(await textOf(app, itemId));
    expect(await textOf(app, itemId)).toContain('Eggs');
    expect(await textOf(app, itemId)).toContain('Bread');
  });

  it('given a note deleted permanently in the app, when the CLI syncs, then the folder lists it no more and the CLI removes it', async () => {
    // Arrange
    const { vault, app, cli, itemId } = await appAndCli();
    await app.engine.setTrashed(itemId, vault.clock.now());
    await app.engine.sync();
    await cli.engine.sync();

    // Act
    await app.engine.deletePermanently(itemId);
    await app.engine.sync();
    const report = await cli.engine.sync();

    // Assert
    expect(report.state.status).toBe('synced');
    expect(await cli.items.get(itemId)).toBeNull();
    expect(await vault.files.list('items')).toEqual([]);
  });

  it('given a note never uploaded on the CLI, when a complete feed does not list it, then it stays and uploads', async () => {
    // Arrange
    const { app, cli } = await appAndCli();
    const { itemId } = await cli.engine.save(note('Ideas.md', 'Sail\n'));

    // Act
    await cli.engine.sync();
    await app.engine.sync();

    // Assert
    expect(await textOf(app, itemId)).toBe('Sail\n');
  });
});

describe('rollbacks through a folder (FR-SY-24)', () => {
  it('given an older revision put back in the folder under a higher number, when the CLI syncs, then it refuses it as a rollback', async () => {
    // Arrange
    const { vault, app, cli, itemId } = await appAndCli();
    await app.engine.save({ ...note('Groceries.md', 'Milk\nOld\n'), itemId });
    await app.engine.sync();
    const [older] = await vault.files.list('items');
    const olderBytes = await vault.files.read(older?.path ?? '');
    await app.engine.save({ ...note('Groceries.md', 'Milk\nNew\n'), itemId });
    await app.engine.sync();
    await cli.engine.sync();
    for (const entry of await vault.files.list('items')) {
      await vault.files.delete(entry.path);
    }
    await vault.files.write('items/9-0123456789abcdef0123456789abcdef', olderBytes);

    // Act
    const report = await cli.engine.sync();

    // Assert
    expect(report.state.rejected).toBe(1);
    expect(await textOf(cli, itemId)).toBe('Milk\nNew\n');
  });
});

describe('a folder remote that cannot be reached (UC-56 AF-03)', () => {
  it('given the folder emptied (a drive not mounted), when the CLI syncs, then it fails as unreachable and removes nothing', async () => {
    // Arrange
    const { vault, cli, itemId } = await appAndCli();
    for (const entry of await vault.files.list()) {
      await vault.files.delete(entry.path);
    }

    // Act
    const report = await cli.engine.sync();

    // Assert
    expect(report.state).toMatchObject({
      status: 'failing',
      failure: { reason: 'folder-unreachable', folder: 'no-vault' },
    });
    expect(await textOf(cli, itemId)).toBe('Milk\n');
  });

  it('given the folder unmounted while its items were listed, when the CLI syncs, then nothing is removed', async () => {
    // Arrange
    const files = new (class extends MemoryVaultStore {
      unmount = false;
      override async list(folder?: string) {
        if (this.unmount && folder === 'items') {
          await this.delete('vault/envelopes');
          return [];
        }
        return super.list(folder);
      }
    })();
    const { cli, itemId } = await appAndCli(files);
    files.unmount = true;

    // Act
    await cli.engine.sync();

    // Assert
    expect(await textOf(cli, itemId)).toBe('Milk\n');
  });

  it('given a file that cannot be read mid-listing, when the CLI syncs, then it fails as unreadable and removes nothing', async () => {
    // Arrange
    const { vault, app, cli, itemId } = await appAndCli();
    await app.engine.save(note('Later.md', 'New\n'));
    await app.engine.sync();
    const newest = (await vault.files.list('items')).map((entry) => entry.path).sort();
    for (const path of newest) {
      vault.files.makeUnreadable(path);
    }

    // Act
    const report = await cli.engine.sync();

    // Assert
    expect(report.state).toMatchObject({
      status: 'failing',
      failure: { reason: 'folder-unreachable', folder: 'unreadable' },
    });
    expect(await textOf(cli, itemId)).toBe('Milk\n');
  });

  it('given the folder gone while the CLI edits, when it comes back, then the queued change uploads', async () => {
    // Arrange
    const { vault, app, cli, itemId } = await appAndCli();
    vault.files.setFolderState('missing');
    await cli.engine.save({ ...note('Groceries.md', 'Milk\nTea\n'), itemId });

    // Act
    const failing = await cli.engine.sync();
    vault.files.setFolderState('ready');
    const back = await cli.engine.sync();
    await app.engine.sync();

    // Assert
    expect(failing.state).toMatchObject({
      status: 'failing',
      pending: 1,
      failure: { reason: 'folder-unreachable', folder: 'missing' },
    });
    expect(back.state).toMatchObject({ status: 'synced', pending: 0, failure: null });
    expect(await textOf(app, itemId)).toBe('Milk\nTea\n');
  });
});

describe('the folder lock (UC-56 AF-02)', () => {
  it('given the app holding the lock for over a minute, when the CLI syncs a change, then it fails naming the app, the change queued; then it goes', async () => {
    // Arrange
    let held = true;
    const vault = await folderVault();
    const hold = () => {
      if (held) {
        vault.files.writeOutside(
          LOCK_FILE,
          TEXT.encode(
            JSON.stringify({
              format: 1,
              holder: 'app',
              program: 'the Mosaic app',
              nonce: 'n',
              takenAt: vault.clock.now().getTime(),
            }),
          ),
          vault.clock.now(),
        );
      }
    };
    const app = await device(vault, 'the Mosaic app');
    const cli = await device(vault, 'the Mosaic CLI', { onWait: hold });
    const { itemId } = await app.engine.save(note('Groceries.md', 'Milk\n'));
    await app.engine.sync();
    await cli.engine.sync();
    await cli.engine.save({ ...note('Groceries.md', 'Milk\nJam\n'), itemId });
    hold();

    // Act
    const locked = await cli.engine.sync();
    held = false;
    await vault.files.delete(LOCK_FILE);
    const free = await cli.engine.sync();

    // Assert
    expect(locked.state).toMatchObject({
      status: 'failing',
      pending: 1,
      failure: { reason: 'folder-locked', holder: 'the Mosaic app' },
    });
    expect(free.state).toMatchObject({ status: 'synced', pending: 0 });
  });
});

describe('the Trash purge through a folder (UC-53 AF-03, FR-TR-07)', () => {
  it('given a note in the Trash 31 days and one 29 days, when the app syncs, then only the first is purged, everywhere, once that day', async () => {
    // Arrange
    const { vault, app, cli, itemId } = await appAndCli();
    await app.engine.setTrashed(itemId, vault.clock.now());
    vault.clock.advance(2 * DAY);
    const { itemId: recent } = await app.engine.save(note('Recent.md', 'Kept\n'));
    await app.engine.setTrashed(recent, vault.clock.now());
    await app.engine.sync();
    await cli.engine.sync();
    vault.clock.advance(29 * DAY + 1);
    const purge = vi.spyOn(cli.remote, 'purgeExpiredTrash');

    // Act
    await app.engine.sync();
    await cli.engine.sync();

    // Assert
    expect(await cli.items.get(itemId)).toBeNull();
    expect(await app.items.get(itemId)).toBeNull();
    expect(await cli.items.get(recent)).not.toBeNull();
    expect(purge).toHaveResolvedWith(null);
  });

  it('given an agent device, when it syncs, then it never purges', async () => {
    // Arrange
    const vault = await folderVault();
    const agent = await device(vault, 'an agent', {
      agentKeys: new Map([[PROJECT_A_KEY_ID, vault.keys.contentKeys.get(PROJECT_A_KEY_ID) ?? new Uint8Array()]]),
    });
    const purge = vi.spyOn(agent.remote, 'purgeExpiredTrash');

    // Act
    await agent.engine.sync();

    // Assert
    expect(purge).not.toHaveBeenCalled();
  });
});

describe('issues and history through a folder (UC-61 AF-03, UC-69 AF-03)', () => {
  async function withIssues() {
    const vault = await folderVault();
    const app = await device(vault, 'the Mosaic app');
    const project = await app.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await app.engine.sync();
    const cli = await device(vault, 'the Mosaic CLI');
    await cli.engine.sync();
    return { vault, app, cli, project };
  }

  it('given issues created in the app and the CLI at once, when both sync, then each has its own number', async () => {
    // Arrange
    const { vault, app, cli, project } = await withIssues();
    const inApp = await app.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const inCli = await cli.workItems.createIssue({ project: 'app', title: 'Add dark mode' });
    vault.clock.advance(1_000);
    const alsoInCli = await cli.workItems.createIssue({ project: 'app', title: 'Faster sync' });

    // Act
    await app.engine.sync();
    await cli.engine.sync();
    await app.engine.sync();

    // Assert
    const numbers = await Promise.all(
      [inApp, inCli, alsoInCli].map(async (issue) => (await app.workItems.task(issue.id))?.number),
    );
    expect(numbers).toEqual([1, 2, 3]);
    const counter = (await app.items.ofKind(ISSUE_COUNTER_KIND))
      .map((item) => readIssueCounterRecord(item.body))
      .find((record) => record?.project === project.id);
    expect(counter?.nextNumber).toBe(4);
  });

  it('given history entries over a year old, when the app syncs, then the folder holds them no more and the CLI removes them', async () => {
    // Arrange
    const { vault, app, cli } = await withIssues();
    const issue = await app.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    await app.engine.sync();
    const old = (await app.items.ofKind(HISTORY_ENTRY_KIND)).map((item) => item.itemId);
    vault.clock.advance(2 * DAY);
    await app.workItems.editTask(issue.id, { title: 'Fix the sign-in' });
    await app.engine.sync();
    await cli.engine.sync();
    const start = new Date('2026-12-13T10:00:00.000Z');
    vault.clock.set(new Date(new Date(start).setUTCFullYear(start.getUTCFullYear() + 1) + DAY));

    // Act
    await app.engine.sync();
    await cli.engine.sync();

    // Assert
    expect(old.length).toBeGreaterThan(0);
    for (const id of old) {
      expect(await app.remote.getItem(id)).toBeNull();
      expect(await cli.items.get(id)).toBeNull();
    }
    expect((await cli.items.ofKind(HISTORY_ENTRY_KIND)).length).toBeGreaterThan(0);
  });
});
