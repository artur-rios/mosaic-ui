import { afterEach, describe, expect, it } from 'vitest';

import { loadOrCreateDeviceKeys } from '../crypto/device-keys';
import { ISSUE_COUNTER_KIND, readIssueCounterRecord } from '../projects/project-records';
import { Projects } from '../projects/projects';
import { WorkItems } from '../projects/work-items';
import { disconnectDropbox } from '../remotes/dropbox/dropbox-auth';
import { DropboxRemote } from '../remotes/dropbox/dropbox-remote';
import { FakeClock } from '../testing/fake-clock';
import { FakeDropbox } from '../testing/fake-dropbox';
import { fakeDropboxClient } from '../testing/fake-dropbox-client';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemorySecureStorage } from '../testing/memory-secure-storage';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { sampleEnvelopes } from '../testing/sample-vault';
import { unlockedVault } from '../testing/unlocked-vault';
import { ProjectContentKeys, RecordStoreContentKeyUploads } from '../vault/project-content-keys';
import { VaultKeyStore, type VaultKeys } from '../vault/vault-keys';
import { SyncEngine } from './sync-engine';
import { storedKeyRing } from './sync-sources';
import { RecordStoreSyncItems } from './sync-items';

// UC-57, syncing through Dropbox: two devices connected to one Dropbox account, over the fake Dropbox, real records,
// keys, signatures and sync. Creating, editing, deleting and merging a conflict (steps 2 and 3, AF-01); Dropbox
// limiting the requests (AF-02), the sign-in revoked (AF-03), Dropbox disconnected (AF-04) and the account full (AF-05),
// none of which removes anything here; issues numbered under the lock (UC-61 AF-03).

const TEXT = new TextEncoder();
const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

interface Account {
  fake: FakeDropbox;
  accountId: string;
  keys: VaultKeys;
  clock: FakeClock;
}

/** A vault made in a Dropbox account's app folder, with its personal key and two projects' keys. */
async function dropboxVault(): Promise<Account> {
  const fake = new FakeDropbox();
  const unlocked = await unlockedVault();
  const { client, accountId } = await fakeDropboxClient(fake);
  await new DropboxRemote(client).createVault({
    envelopes: sampleEnvelopes(),
    contentKeys: await unlocked.remote.listContentKeys(),
  });
  return { fake, accountId, keys: unlocked.keys, clock: new FakeClock(new Date('2026-12-14T10:00:00.000Z')) };
}

async function device({ fake, accountId, keys, clock }: Account, name: string) {
  const storage = new MemorySecureStorage();
  await new VaultKeyStore(storage).save(keys);
  const deviceKeys = await loadOrCreateDeviceKeys(storage);
  const id = crypto.randomUUID();
  const { client, tokens } = await fakeDropboxClient(fake, accountId, { clock, storage });
  const remote = new DropboxRemote(client, {
    clock,
    program: name,
    expectsVault: true,
    self: () =>
      Promise.resolve({
        id,
        name,
        platform: 'Linux',
        client: 'App',
        kind: 'Full',
        projects: null,
        encryptionPublicKey: deviceKeys.encryptionPublicKey,
        signingPublicKey: deviceKeys.signingPublicKey,
        signingPrivateKey: deviceKeys.signingPrivateKey,
        vaultKey: keys.vaultKey,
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
  const workItems: WorkItems = new WorkItems({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    projects: () => projects,
    vault: () => Promise.resolve(folder),
    clock,
  });
  const projects = new Projects({
    items: () => Promise.resolve(items),
    sync: engine,
    keys: contentKeys,
    clock,
    workItems: workItems.board,
    projectWorkItems: workItems.project,
  });
  return { id, remote, client, tokens, engine, items, workItems, projects };
}

type Device = Awaited<ReturnType<typeof device>>;

const note = (name: string, text: string) => ({ kind: 'note', name, body: TEXT.encode(text) });

async function textOf(on: Device, itemId: string): Promise<string | null> {
  const item = await on.items.get(itemId);
  return item === null ? null : new TextDecoder().decode(item.body);
}

/** A laptop and a phone on one Dropbox account, both synced with a note the laptop made. */
async function laptopAndPhone() {
  const account = await dropboxVault();
  const laptop = await device(account, 'Laptop');
  const phone = await device(account, 'Phone');
  const { itemId } = await laptop.engine.save(note('Groceries.md', 'Milk\n'));
  await laptop.engine.sync();
  await phone.engine.sync();
  return { account, laptop, phone, itemId };
}

describe('SyncEngine through Dropbox (UC-57 steps 2 and 3)', () => {
  it('given a note made on the laptop, when the phone syncs, edits it and the laptop syncs, then both hold the edit', async () => {
    // Arrange
    const { laptop, phone, itemId } = await laptopAndPhone();
    expect(await textOf(phone, itemId)).toBe('Milk\n');

    // Act
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nBread\n'), itemId });
    const pushed = await phone.engine.sync();
    const pulled = await laptop.engine.sync();

    // Assert
    expect(pushed.state).toMatchObject({ status: 'synced', pending: 0, rejected: 0 });
    expect(pulled.state).toMatchObject({ status: 'synced', rejected: 0 });
    expect(await textOf(laptop, itemId)).toBe('Milk\nBread\n');
  });

  it('given both devices edited the note at once, when both sync, then the stale upload is refused and the edits merge (AF-01)', async () => {
    // Arrange
    const { laptop, phone, itemId } = await laptopAndPhone();
    await laptop.engine.save({ ...note('Groceries.md', 'Eggs\nMilk\n'), itemId });
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nBread\n'), itemId });

    // Act
    await laptop.engine.sync();
    const merging = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(merging.merged).toBe(1);
    expect(merging.state.pending).toBe(0);
    expect(await textOf(phone, itemId)).toBe(await textOf(laptop, itemId));
    expect(await textOf(laptop, itemId)).toContain('Eggs');
    expect(await textOf(laptop, itemId)).toContain('Bread');
  });

  it('given a note deleted permanently on the laptop, when the phone syncs, then the app folder holds none of it and the phone removes it', async () => {
    // Arrange
    const { account, laptop, phone, itemId } = await laptopAndPhone();
    await laptop.engine.setTrashed(itemId, account.clock.now());
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    await laptop.engine.deletePermanently(itemId);
    await laptop.engine.sync();
    const report = await phone.engine.sync();

    // Assert
    expect(report.state.status).toBe('synced');
    expect(await phone.items.get(itemId)).toBeNull();
    expect(account.fake.paths(account.accountId).filter((path) => path.startsWith('/items/'))).toEqual([]);
  });

  it('given issues created on both devices at once, when both sync, then each has its own number (BR-52)', async () => {
    // Arrange
    const account = await dropboxVault();
    const laptop = await device(account, 'Laptop');
    const project = await laptop.projects.create({ kind: 'Issue', name: 'Mosaic app', key: 'app' });
    await laptop.engine.sync();
    const phone = await device(account, 'Phone');
    await phone.engine.sync();
    const onLaptop = await laptop.workItems.createIssue({ project: 'app', title: 'Fix the login' });
    const onPhone = await phone.workItems.createIssue({ project: 'app', title: 'Add dark mode' });

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    const numbers = await Promise.all(
      [onLaptop, onPhone].map(async (issue) => (await laptop.workItems.task(issue.id))?.number),
    );
    expect(numbers).toEqual([1, 2]);
    const counter = (await laptop.items.ofKind(ISSUE_COUNTER_KIND))
      .map((item) => readIssueCounterRecord(item.body))
      .find((record) => record?.project === project.id);
    expect(counter?.nextNumber).toBe(3);
  });
});

describe('Dropbox refusing the sync (AF-02 to AF-05)', () => {
  it('given Dropbox limiting the requests, when the phone syncs an edit, then the sync is delayed until Dropbox asked and the edit waits (AF-02)', async () => {
    // Arrange
    const { account, laptop, phone, itemId } = await laptopAndPhone();
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nTea\n'), itemId });
    account.fake.limitRequests(1, 120);

    // Act
    const delayed = await phone.engine.sync();
    account.clock.advance(120_000);
    const after = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(delayed.state).toMatchObject({
      status: 'delayed',
      pending: 1,
      retryAt: new Date('2026-12-14T10:02:00.000Z'),
    });
    expect(after.state).toMatchObject({ status: 'synced', pending: 0 });
    expect(await textOf(laptop, itemId)).toBe('Milk\nTea\n');
  });

  it('given the sign-in revoked in Dropbox, when the phone syncs, then it asks to connect again, the edit waits and nothing is removed (AF-03)', async () => {
    // Arrange
    const { account, phone, itemId } = await laptopAndPhone();
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nTea\n'), itemId });
    account.fake.revokeTokens(account.accountId);

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(report.state).toMatchObject({
      status: 'failing',
      pending: 1,
      failure: { reason: 'drive-signed-out', drive: 'Dropbox' },
    });
    expect(await textOf(phone, itemId)).toBe('Milk\nTea\n');
  });

  it('given the access token expired, when the phone syncs, then it is refreshed silently and the sync goes on (AF-03)', async () => {
    // Arrange
    const { account, laptop, phone, itemId } = await laptopAndPhone();
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nTea\n'), itemId });
    account.fake.expireAccessTokens();

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'synced', pending: 0 });
    expect(await textOf(laptop, itemId)).toBe('Milk\nTea\n');
  });

  it('given Dropbox disconnected on the phone, when it syncs, then the vault stays, unsynced, offering to connect again (AF-04)', async () => {
    // Arrange
    const { account, phone, itemId } = await laptopAndPhone();
    await disconnectDropbox(phone.client, phone.tokens);
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nTea\n'), itemId });

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(report.state).toMatchObject({
      status: 'failing',
      pending: 1,
      failure: { reason: 'drive-not-connected', drive: 'Dropbox' },
    });
    expect(await textOf(phone, itemId)).toBe('Milk\nTea\n');
    expect(account.fake.paths(account.accountId).length).toBeGreaterThan(0);
  });

  it('given a full Dropbox account, when the phone syncs an edit, then the drive storage error shows and the edit waits (AF-05)', async () => {
    // Arrange
    const { account, phone, itemId } = await laptopAndPhone();
    await phone.engine.save({ ...note('Groceries.md', 'Milk\nTea and a long list of other things\n'), itemId });
    account.fake.setAllocation(account.accountId, 1);

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(report.state).toMatchObject({
      status: 'failing',
      pending: 1,
      failure: { reason: 'drive-full', drive: 'Dropbox' },
    });
  });
});
