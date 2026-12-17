import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentDeviceRefusedError, SessionEndedError } from '../accounts/errors';
import { VaultLockedError } from '../pairing/errors';
import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import {
  ItemTooLargeError,
  QuotaExceededError,
  RemoteBadResponseError,
  RemoteConflictError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
  PaymentOverdueError,
  SubscriptionRequiredError,
} from '../remotes/errors';
import { FakeClock } from '../testing/fake-clock';
import { FakeLiveConnection } from '../testing/fake-live-connection';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { randomKey } from '../vault/vault-crypto';
import { writeFieldRecord } from './field-merge';
import { encryptItem } from './item-envelope';
import { signRevision, verifyRevision } from './revision-signature';
import {
  ContentKeyUnavailableError,
  ItemChangedError,
  SyncEngine,
  type ContentKeyRing,
  type RemoteChange,
} from './sync-engine';
import { RecordStoreSyncItems } from './sync-items';

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const PROJECT = 'a1111111-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();
const read = (body: Uint8Array | undefined) => new TextDecoder().decode(body);

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
  vi.useRealTimers();
});

interface Vault {
  remote: MemoryRemote;
  ring: ContentKeyRing;
  clock: FakeClock;
}

async function vault(): Promise<Vault> {
  return {
    remote: new MemoryRemote(),
    ring: {
      keys: new Map([
        [PERSONAL, await randomKey()],
        [PROJECT, await randomKey()],
      ]),
      personalKeyId: PERSONAL,
    },
    clock: new FakeClock(new Date('2026-12-05T10:00:00.000Z')),
  };
}

interface Device {
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  vault: MemoryVaultStore;
  trash: MemoryVaultStore;
  listed: AccountDevice;
  privateKey: Uint8Array;
}

async function device(
  { remote, ring, clock }: Vault,
  name: string,
  options: { kind?: 'Full' | 'Agent'; projects?: string[] | null; ring?: ContentKeyRing; listed?: boolean } = {},
): Promise<Device> {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const listed: AccountDevice = {
    id: crypto.randomUUID(),
    name,
    platform: 'Linux',
    client: options.kind === 'Agent' ? 'Cli' : 'App',
    kind: options.kind ?? 'Full',
    projects: options.projects ?? null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: keys.publicKey,
  };
  if (options.listed !== false) {
    remote.addDevice(listed);
  }
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const vault = new MemoryVaultStore(clock);
  const trash = new MemoryVaultStore(clock);
  const items = new RecordStoreSyncItems(store, { vault, trash, clock });
  const engine = new SyncEngine({
    remote: () => remote,
    items: () => Promise.resolve(items),
    keys: () => Promise.resolve(options.ring ?? ring),
    device: () => Promise.resolve({ id: listed.id, signingPrivateKey: keys.privateKey }),
    clock,
    retryMs: 60_000,
    pushDelayMs: 0,
  });
  return { engine, items, vault, trash, listed, privateKey: keys.privateKey };
}

const note = (name: string, text: string, itemId?: string) => ({ itemId, kind: 'note', name, body: TEXT.encode(text) });

describe('SyncEngine', () => {
  it('given a note saved on one device, when both sync, then the other holds it decrypted and the remote only ciphertext', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const saved = await laptop.engine.save(note('Groceries', 'milk\n'));

    // Act
    const pushed = await laptop.engine.sync();
    const pulled = await phone.engine.sync();

    // Assert
    expect(pushed).toMatchObject({ pushed: 1, pending: 0, state: { status: 'synced' } });
    expect(pulled).toMatchObject({ pulled: 1, rejected: 0, state: { status: 'synced' } });
    const received = await phone.items.get(saved.itemId);
    expect(received).toMatchObject({ name: 'Groceries', kind: 'note', contentKeyId: PERSONAL, pending: false });
    expect(read(received?.body)).toBe('milk\n');
    expect(received?.revision).toBe((await laptop.items.get(saved.itemId))?.revision);
    const stored = await shared.remote.getItem(saved.itemId);
    expect(new TextDecoder('latin1').decode(stored?.content)).not.toContain('milk');
    expect(new TextDecoder('latin1').decode(stored?.content)).not.toContain('Groceries');
    expect(stored?.deviceId).toBe(laptop.listed.id);
    expect(stored?.baseRevision).toBeNull();
  });

  it("given a note created in a folder on one device, when both sync, then it is a Markdown file in the other's vault folder (UC-18)", async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const saved = await laptop.engine.save(note('Projects/App/Idea.md', '# Idea\n'));

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(read(await laptop.vault.read('Projects/App/Idea.md'))).toBe('# Idea\n');
    expect(read(await phone.vault.read('Projects/App/Idea.md'))).toBe('# Idea\n');
    const stored = new TextDecoder('latin1').decode((await shared.remote.getItem(saved.itemId))?.content);
    expect(stored).not.toContain('Projects');
    expect(stored).not.toContain('Idea');
  });

  it('given two devices that each created a note with the same name, when both sync until settled, then both hold the two notes under the same two names', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const first = await laptop.engine.save(note('Ideas.md', 'from the laptop\n'));
    const second = await phone.engine.save(note('ideas.md', 'from the phone\n'));

    // Act
    for (let round = 0; round < 3; round += 1) {
      await laptop.engine.sync();
      await phone.engine.sync();
    }

    // Assert
    const names = async (on: Device) =>
      Object.fromEntries((await on.items.states()).map((state) => [state.itemId, state.name]));
    expect(await names(laptop)).toEqual(await names(phone));
    const settled = await names(laptop);
    expect(new Set([settled[first.itemId], settled[second.itemId]]).size).toBe(2);
    for (const on of [laptop, phone]) {
      expect(read(await on.vault.read(settled[first.itemId] ?? ''))).toBe('from the laptop\n');
      expect(read(await on.vault.read(settled[second.itemId] ?? ''))).toBe('from the phone\n');
      expect(await on.engine.pendingUploads.count()).toBe(0);
    }
  });

  it('given its own upload in the feed, when the uploader syncs again, then it does not download it', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('a', 'b'));
    await laptop.engine.sync();
    shared.remote.calls.length = 0;

    const report = await laptop.engine.sync();

    expect(report.pulled).toBe(0);
    expect(shared.remote.calls.map((call) => call.method)).not.toContain('getItem');
  });

  it('given the device offline, when it syncs, then its change stays queued and shows offline until the connection returns (AF-02)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('Offline', 'typed on the train'));
    shared.remote.failNext('listChanges', new RemoteUnavailableError());

    const offline = await laptop.engine.sync();

    expect(offline).toMatchObject({ pushed: 0, pending: 1, state: { status: 'offline', pending: 1 } });
    expect(laptop.engine.state.status).toBe('offline');
    const online = await laptop.engine.sync();
    expect(online).toMatchObject({ pushed: 1, pending: 0, state: { status: 'synced' } });
  });

  it('given changes made while a device was away, when it reconnects, then it fetches the feed from its last revision (AF-03)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    await laptop.engine.save(note('one', '1'));
    await laptop.engine.sync();
    await phone.engine.sync();
    for (const name of ['two', 'three', 'four']) {
      await laptop.engine.save(note(name, name));
    }
    await laptop.engine.sync();
    shared.remote.calls.length = 0;

    const report = await phone.engine.sync();

    expect(report.pulled).toBe(3);
    expect(shared.remote.calls.find((call) => call.method === 'listChanges')?.args).toEqual(['1']);
    expect((await phone.items.all()).map((item) => item.name).sort()).toEqual(['four', 'one', 'three', 'two']);
    expect(await phone.items.cursor()).toBe('4');
  });

  it('given a feed in pages, when a device syncs, then it reads every page', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    await laptop.engine.save(note('one', '1'));
    await laptop.engine.save(note('two', '2'));
    await laptop.engine.sync();
    const listChanges = shared.remote.listChanges.bind(shared.remote);
    vi.spyOn(shared.remote, 'listChanges').mockImplementation(async (cursor) => {
      const feed = await listChanges(cursor);
      const first = feed.changes.slice(0, 1);
      return feed.changes.length > 1 ? { changes: first, cursor: first[0]?.revision ?? '0', more: true } : feed;
    });

    const report = await phone.engine.sync();

    expect(report.pulled).toBe(2);
  });

  it('given a note both devices changed, when the second uploads on a stale base, then it merges three-way and uploads again (AF-01)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List', 'a\nb\nc\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(note('List', 'A\nb\nc\n', itemId));
    await phone.engine.save(note('List', 'a\nb\nC\n', itemId));
    await laptop.engine.sync();

    // The phone uploads before it pulls: the server refuses the stale base, and the phone merges.
    const pushed = await phone.engine.push();
    await laptop.engine.sync();

    expect(pushed).toMatchObject({ pushed: 1, merged: 1 });
    expect(read((await phone.items.get(itemId))?.body)).toBe('A\nb\nC\n');
    expect(read((await laptop.items.get(itemId))?.body)).toBe('A\nb\nC\n');
    expect((await phone.items.get(itemId))?.base?.body).toEqual(TEXT.encode('A\nb\nC\n'));
  });

  it('given a pending note when another device changed it, when the device pulls, then it merges before it uploads', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List', 'a\nb\nc\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(note('List', 'A\nb\nc\n', itemId));
    await laptop.engine.sync();
    await phone.engine.save(note('Shopping', 'a\nb\nC\n', itemId));

    const report = await phone.engine.sync();

    expect(report).toMatchObject({ merged: 1, pushed: 1, state: { status: 'synced' } });
    await laptop.engine.sync();
    const merged = await laptop.items.get(itemId);
    expect(read(merged?.body)).toBe('A\nb\nC\n');
    expect(merged?.name).toBe('Shopping');
  });

  it('given a record both devices changed in different fields, when they sync, then each field keeps its change', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const record = (fields: Record<string, { v: unknown; t: number }>, itemId?: string) => ({
      itemId,
      kind: 'record',
      name: 'Task',
      body: writeFieldRecord({ fields }),
    });
    const { itemId } = await laptop.engine.save(record({ title: { v: 'x', t: 1 }, done: { v: false, t: 1 } }));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(record({ title: { v: 'Buy milk', t: 5 }, done: { v: false, t: 1 } }, itemId));
    await phone.engine.save(record({ title: { v: 'x', t: 1 }, done: { v: true, t: 6 } }, itemId));
    await laptop.engine.sync();

    await phone.engine.sync();
    await laptop.engine.sync();

    expect(JSON.parse(read((await laptop.items.get(itemId))?.body))).toEqual({
      fields: { done: { v: true, t: 6 }, title: { v: 'Buy milk', t: 5 } },
    });
  });

  it('given a file both devices changed, when they sync, then the merging device keeps its version and the other one becomes a conflict copy named after that device (FR-SY-07)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const file = (body: number[], itemId?: string) => ({
      itemId,
      kind: 'file',
      name: 'scan.pdf',
      body: new Uint8Array(body),
    });
    const { itemId } = await laptop.engine.save(file([1]));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(file([2], itemId));
    await phone.engine.save(file([3], itemId));
    await laptop.engine.sync();

    const report = await phone.engine.sync();
    await laptop.engine.sync();

    expect(report.conflictCopies).toBe(1);
    const items = await laptop.items.all();
    expect(items).toHaveLength(2);
    expect(items.find((item) => item.itemId === itemId)?.body).toEqual(new Uint8Array([3]));
    const copy = items.find((item) => item.itemId !== itemId);
    expect(copy?.body).toEqual(new Uint8Array([2]));
    expect(copy?.name).toBe('scan (conflict copy from Laptop, 2026-12-05).pdf');
  });

  it('given a revision signed by a device not in the vault, when downloaded, then it is rejected and the own version kept (AF-08)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const intruder = await device(shared, 'Removed', { listed: false });
    const { itemId } = await laptop.engine.save(note('Mine', 'own words'));
    await laptop.engine.sync();
    await intruder.engine.pull();
    await intruder.engine.save(note('Mine', 'forged words', itemId));
    await intruder.engine.push();

    const report = await laptop.engine.sync();

    expect(report).toMatchObject({ pulled: 0, rejected: 1, state: { rejected: 1 } });
    const kept = await laptop.items.get(itemId);
    expect(read(kept?.body)).toBe('own words');
    expect(kept?.rejection).toBe('unknown-device');
  });

  it('given an item a removed device wrote last, when another device syncs, then it reads it, and nothing it signs after (AF-08)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await phone.engine.save(note('Plans', 'from the phone'));
    await phone.engine.sync();
    await laptop.engine.sync();
    await shared.remote.removeDevice(phone.listed.id);
    const tablet = await device(shared, 'Tablet');

    const report = await tablet.engine.sync();

    expect(report).toMatchObject({ pulled: 1, rejected: 0 });
    expect(read((await tablet.items.get(itemId))?.body)).toBe('from the phone');
    // The removed phone still holds a copy and its key: whatever it uploads now is numbered after its removal.
    await phone.engine.save(note('Plans', 'written after the removal', itemId));
    await phone.engine.push();
    const after = await tablet.engine.sync();
    expect(after).toMatchObject({ pulled: 0, rejected: 1 });
    const kept = await tablet.items.get(itemId);
    expect(read(kept?.body)).toBe('from the phone');
    expect(kept?.rejection).toBe('removed-device');
  });

  describe('rollback (AF-08)', () => {
    async function heldAtSecondRevision() {
      const shared = await vault();
      const laptop = await device(shared, 'Laptop');
      const phone = await device(shared, 'Phone');
      const { itemId } = await laptop.engine.save(note('Plans', 'first'));
      await laptop.engine.sync();
      const first = await shared.remote.getItem(itemId);
      await laptop.engine.save(note('Plans', 'second', itemId));
      await laptop.engine.sync();
      await phone.engine.sync();
      expect((await phone.items.get(itemId))?.revision).toBe('2');
      if (first === null) {
        throw new Error('The first revision is missing.');
      }
      return { shared, phone, itemId, first };
    }

    it.each([
      ['an older revision replayed', (revision: string) => revision],
      ['an older revision renumbered after the one held', () => '3'],
    ])('given %s, when downloaded, then it is rejected as a rollback and the own version kept', async (_, number) => {
      const { shared, phone, itemId, first } = await heldAtSecondRevision();
      const replayed = { ...first, revision: number(first.revision) };
      vi.spyOn(shared.remote, 'listChanges').mockResolvedValueOnce({
        changes: [{ itemId, revision: replayed.revision }],
        cursor: '3',
      });
      vi.spyOn(shared.remote, 'getItem').mockResolvedValueOnce(replayed);

      const report = await phone.engine.sync();

      expect(report).toMatchObject({ pulled: 0, rejected: 1 });
      const kept = await phone.items.get(itemId);
      expect(read(kept?.body)).toBe('second');
      expect(kept?.revision).toBe('2');
      expect(kept?.rejection).toBe('rollback');
    });

    it('given a change waiting on the revision held, when a stale upload finds an older current one, then it is a rollback', async () => {
      const { shared, phone, itemId, first } = await heldAtSecondRevision();
      await phone.engine.save(note('Plans', 'third', itemId));
      vi.spyOn(shared.remote, 'putItem').mockRejectedValueOnce(new RemoteConflictError('1'));
      vi.spyOn(shared.remote, 'getItem').mockResolvedValueOnce(first);

      const report = await phone.engine.push();

      expect(report.rejected).toBe(1);
      const kept = await phone.items.get(itemId);
      expect(read(kept?.body)).toBe('third');
      expect(kept).toMatchObject({ revision: '2', pending: true, rejection: 'rollback' });
    });
  });

  it('given a revision whose signature does not hold, when downloaded, then it is rejected (AF-08)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const itemId = crypto.randomUUID();
    const content = await encryptItem(shared.ring.keys.get(PERSONAL) ?? new Uint8Array(), itemId, PERSONAL, {
      kind: 'note',
      name: 'n',
      body: TEXT.encode('x'),
    });
    await shared.remote.putItem({
      itemId,
      baseRevision: null,
      contentKeyId: PERSONAL,
      deviceId: phone.listed.id,
      trashedAt: null,
      signature: await signRevision(laptop.privateKey, {
        itemId,
        baseRevision: null,
        contentKeyId: PERSONAL,
        trashedAt: null,
        content,
      }),
      content,
    });

    const report = await laptop.engine.sync();

    expect(report.rejected).toBe(1);
    expect(await laptop.items.get(itemId)).toBeNull();
    expect(laptop.engine.state.rejected).toBe(1);
  });

  it("given an agent device's revision outside its projects, when downloaded, then it is rejected (AF-08, AF-09)", async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const agent = await device(shared, 'Agent', { kind: 'Agent', projects: [PROJECT] });
    await agent.engine.save({ kind: 'note', name: 'n', body: TEXT.encode('x'), contentKeyId: PERSONAL });
    await agent.engine.sync();

    const report = await laptop.engine.sync();

    expect(report.rejected).toBe(1);
  });

  it('given the quota full, when uploading, then the change stays local and the state names the use and the quota (AF-04)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('Big', 'x'));
    shared.remote.failNext('putItem', new QuotaExceededError(90, 92, true));

    const report = await laptop.engine.sync();

    expect(report.state).toMatchObject({
      status: 'failing',
      pending: 1,
      failure: { reason: 'quota-exceeded', storedBytes: 90, quotaBytes: 92, paymentsEnabled: true },
    });
    expect((await laptop.items.get(itemId))?.failure).toBe('quota-exceeded');
    expect(await laptop.engine.sync()).toMatchObject({ pushed: 1, state: { status: 'synced', failure: null } });
    expect((await laptop.items.get(itemId))?.failure).toBeNull();
  });

  it('given an item past the item limit, when uploading, then the state names the item and the others still upload (AF-05)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('Huge video', 'x'));
    shared.clock.advance(1000);
    await laptop.engine.save(note('Small note', 'y'));
    // A limit the small note's encrypted size, its header's change time included, stays under.
    shared.remote.failNext('putItem', new ItemTooLargeError(300, 200, false));

    const report = await laptop.engine.sync();

    expect(report).toMatchObject({
      pushed: 1,
      pending: 1,
      state: { status: 'failing', failure: { reason: 'item-too-large', itemName: 'Huge video', itemBytes: 200 } },
    });
  });

  it.each<[Error, string]>([
    [new SubscriptionRequiredError(true), 'subscription-required'],
    [new AgentDeviceRefusedError(), 'agent-refused'],
    [new RemoteUnauthorizedError(), 'signed-out'],
    [new SessionEndedError(), 'signed-out'],
  ])(
    'given the upload refused with %s, when syncing, then the change stays queued and the state says %s',
    async (error, reason) => {
      const shared = await vault();
      const laptop = await device(shared, 'Laptop');
      await laptop.engine.save(note('n', 'x'));
      shared.remote.failNext('putItem', error);

      const report = await laptop.engine.sync();

      expect(report.state).toMatchObject({ status: 'failing', pending: 1, failure: { reason } });
    },
  );

  it('given an attachment saved on one device, when both sync, then the other holds its bytes in its vault folder, byte for byte (UC-23 step 4)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const bytes = Uint8Array.from({ length: 4096 }, (_, index) => (index * 37) % 256);
    const saved = await laptop.engine.save({ kind: 'attachment', name: 'attachments/photo.png', body: bytes });

    // Act
    await laptop.engine.sync();
    const pulled = await phone.engine.sync();

    // Assert
    expect(pulled).toMatchObject({ pulled: 1, state: { status: 'synced' } });
    expect(await phone.vault.read('attachments/photo.png')).toEqual(bytes);
    expect((await phone.items.get(saved.itemId))?.kind).toBe('attachment');
    const stored = await shared.remote.getItem(saved.itemId);
    expect(new TextDecoder('latin1').decode(stored?.content)).not.toContain('photo.png');
  });

  it('given the quota full, when an attachment uploads, then it stays in the vault folder, waiting, and the state says the quota (UC-23 AF-02)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const bytes = new Uint8Array([1, 2, 3]);
    await laptop.engine.save({ kind: 'attachment', name: 'attachments/scan.pdf', body: bytes });
    shared.remote.failNext('putItem', new QuotaExceededError(90, 92, false));

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'failing', pending: 1, failure: { reason: 'quota-exceeded' } });
    expect(await laptop.vault.read('attachments/scan.pdf')).toEqual(bytes);
  });

  it('given an item refused past the item limit, when the limit is asked, then it is the one the server said; none before', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('Huge video', 'x'));
    shared.remote.failNext('putItem', new ItemTooLargeError(300, 100, false));
    const before = laptop.engine.knownItemLimit();

    // Act
    await laptop.engine.sync();

    // Assert
    expect(before).toBeNull();
    expect(laptop.engine.knownItemLimit()).toBe(100);
  });

  it('given an item limit the server said, when an item larger than it waits, then it is refused without uploading it again (AF-05)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('First', 'x'));
    shared.remote.failNext('putItem', new ItemTooLargeError(300, 60, false));
    await laptop.engine.sync();
    await laptop.engine.save(note('Big', 'y'.repeat(100)));
    const put = vi.spyOn(shared.remote, 'putItem');

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(put).not.toHaveBeenCalled();
    expect(report.state).toMatchObject({
      status: 'failing',
      pending: 2,
      failure: { reason: 'item-too-large', itemBytes: 60 },
    });
    expect((await laptop.items.get(itemId))?.failure).toBe('item-too-large');
  });

  it('given an item limit the server said, when the device signs out (sync cleared), then the limit is forgotten', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('First', 'x'));
    shared.remote.failNext('putItem', new ItemTooLargeError(300, 60, false));
    await laptop.engine.sync();

    // Act
    await laptop.engine.clear();

    // Assert
    expect(laptop.engine.knownItemLimit()).toBeNull();
  });

  it('given an attachment both devices changed, when they sync, then the conflict copy is named before its extension (UC-16 AF-01)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const file = (body: number[], itemId?: string) => ({
      itemId,
      kind: 'attachment',
      name: 'attachments/scan.pdf',
      body: new Uint8Array(body),
    });
    const { itemId } = await laptop.engine.save(file([1]));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(file([2], itemId));
    await phone.engine.save(file([3], itemId));
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.vault.read('attachments/scan.pdf')).toEqual(new Uint8Array([3]));
    expect(await phone.vault.read('attachments/scan (conflict copy from Laptop, 2026-12-05).pdf')).toEqual(
      new Uint8Array([2]),
    );
  });

  it('given a drawing saved on one device, when both sync, then the other holds it in its vault folder, byte for byte (UC-26 step 2)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const bytes = new TextEncoder().encode('{\r\n  "type": "excalidraw",\r\n  "elements": []\r\n}');
    const saved = await laptop.engine.save({ kind: 'drawing', name: 'Sketches/Plan.excalidraw', body: bytes });

    // Act
    await laptop.engine.sync();
    const pulled = await phone.engine.sync();

    // Assert
    expect(pulled).toMatchObject({ pulled: 1, state: { status: 'synced' } });
    expect(await phone.vault.read('Sketches/Plan.excalidraw')).toEqual(bytes);
    expect((await phone.items.get(saved.itemId))?.kind).toBe('drawing');
  });

  it('given a drawing both devices changed, when they sync, then both are kept, the conflict copy named before its extension (FR-SY-07)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const file = (body: number[], itemId?: string) => ({
      itemId,
      kind: 'drawing',
      name: 'Plan.excalidraw',
      body: new Uint8Array(body),
    });
    const { itemId } = await laptop.engine.save(file([1]));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(file([2], itemId));
    await phone.engine.save(file([3], itemId));
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();

    // Assert
    expect(await phone.vault.read('Plan.excalidraw')).toEqual(new Uint8Array([3]));
    expect(await phone.vault.read('Plan (conflict copy from Laptop, 2026-12-05).excalidraw')).toEqual(
      new Uint8Array([2]),
    );
  });

  it('given an answer the device does not understand, when syncing, then the state says failing, not offline', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('n', 'x'));
    shared.remote.failNext('listChanges', new RemoteBadResponseError());

    const report = await laptop.engine.sync();

    expect(report.state).toMatchObject({ status: 'failing', pending: 1, failure: { reason: 'unexpected' } });
  });

  it('given a locked vault, when syncing, then nothing is sent and the state says locked', async () => {
    const shared = await vault();
    const { remote } = shared;
    const { store, close } = await createMemoryRecordStore();
    closers.push(close);
    const engine = new SyncEngine({
      remote: () => remote,
      items: () => Promise.resolve(new RecordStoreSyncItems(store, { vault: new MemoryVaultStore() })),
      keys: () => Promise.resolve(null),
      device: () => Promise.resolve(null),
    });

    const report = await engine.sync();

    expect(report.state.status).toBe('locked');
    expect(remote.calls).toEqual([]);
    await expect(engine.save(note('n', 'x'))).rejects.toBeInstanceOf(VaultLockedError);
  });

  it('given a change saved while its upload is in flight, when the upload ends, then the newer change still waits', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('n', 'first'));
    const putItem = shared.remote.putItem.bind(shared.remote);
    vi.spyOn(shared.remote, 'putItem').mockImplementationOnce(async (upload) => {
      shared.clock.advance(1000);
      await laptop.engine.save(note('n', 'second', itemId));
      return putItem(upload);
    });

    await laptop.engine.push();

    const item = await laptop.items.get(itemId);
    expect(item?.pending).toBe(true);
    expect(read(item?.body)).toBe('second');
    expect(item?.revision).toBe('1');
    expect(await laptop.engine.push()).toMatchObject({ pushed: 1, pending: 0 });
  });

  it('given a sync running, when more are asked for, then they share one more sync after it', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    shared.remote.calls.length = 0;

    const reports = await Promise.all([laptop.engine.sync(), laptop.engine.sync(), laptop.engine.sync()]);

    expect(reports.map((report) => report.state.status)).toEqual(['synced', 'synced', 'synced']);
    expect(shared.remote.calls.filter((call) => call.method === 'listChanges')).toHaveLength(2);
  });

  it('given a started engine, when the server announces ItemsChanged or the connection returns, then it syncs', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const live = new FakeLiveConnection();
    const states: string[] = [];
    phone.engine.subscribe((state) => states.push(state.status));
    phone.engine.start({ live });
    await laptop.engine.save(note('Live', 'now'));
    await laptop.engine.sync();

    live.emit('ItemsChanged', { items: [{ id: 'x', revision: 1 }] });
    await vi.waitFor(async () => {
      expect(await phone.items.all()).toHaveLength(1);
    });
    await laptop.engine.save(note('Later', 'then'));
    await laptop.engine.sync();
    live.setState('reconnecting');
    live.setState('connected');
    await vi.waitFor(async () => {
      expect(await phone.items.all()).toHaveLength(2);
    });

    expect(states).toContain('syncing');
    expect(phone.engine.state.status).toBe('synced');
    await phone.engine.stop();
  });

  it('given uploads refused for want of a subscription, when the server announces SubscriptionChanged, then the waiting changes go up (UC-72 step 5)', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const live = new FakeLiveConnection();
    await laptop.engine.save(note('Waiting', 'for a plan'));
    shared.remote.failNext('putItem', new SubscriptionRequiredError(true));
    expect((await laptop.engine.sync()).state).toMatchObject({ status: 'failing', pending: 1 });
    laptop.engine.start({ live });
    await vi.waitFor(() => {
      expect(laptop.engine.state.status).toBe('synced');
    });
    shared.remote.failNext('putItem', new SubscriptionRequiredError(true));
    await laptop.engine.save(note('Second', 'also waiting'));
    await vi.waitFor(() => {
      expect(laptop.engine.state).toMatchObject({ status: 'failing', pending: 1 });
    });

    live.emit('SubscriptionChanged', { subscription: { status: 'Active', active: true } });

    await vi.waitFor(() => {
      expect(laptop.engine.state).toMatchObject({ status: 'synced', pending: 0 });
    });
    await laptop.engine.stop();
  });

  it('given a payment overdue, when an upload is refused, then sync pauses with the change kept here, not failing (FR-BL-15)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('Overdue', 'kept here'));
    shared.remote.failNext('putItem', new PaymentOverdueError());

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'paused', pending: 1, failure: { reason: 'payment-overdue' } });
    expect((await laptop.items.get(itemId))?.failure).toBe('payment-overdue');
  });

  it('given sync paused for a payment overdue, when time passes, then it tries no upload again on its own (BR-70)', async () => {
    // Arrange
    vi.useFakeTimers();
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('Overdue', 'kept here'));
    shared.remote.failNext('putItem', new PaymentOverdueError());
    laptop.engine.start({});
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => {
      expect(laptop.engine.state.status).toBe('paused');
    });
    const uploads = () => shared.remote.calls.filter((call) => call.method === 'putItem').length;
    const before = uploads();

    // Act
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    // Assert
    expect(uploads()).toBe(before);
    expect(laptop.engine.state).toMatchObject({ status: 'paused', pending: 1 });
    await laptop.engine.stop();
  });

  it('given sync paused for a payment overdue, when the server announces the subscription paid, then the waiting change goes up (FR-BL-15)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const live = new FakeLiveConnection();
    await laptop.engine.save(note('Overdue', 'kept here'));
    shared.remote.failNext('putItem', new PaymentOverdueError());
    expect((await laptop.engine.sync()).state).toMatchObject({ status: 'paused', pending: 1 });
    shared.remote.failNext('putItem', new PaymentOverdueError());
    laptop.engine.start({ live });
    await vi.waitFor(() => {
      expect(laptop.engine.state).toMatchObject({ status: 'paused', pending: 1 });
    });

    // Act
    live.emit('SubscriptionChanged', { subscription: { status: 'Active', active: true } });

    // Assert
    await vi.waitFor(() => {
      expect(laptop.engine.state).toMatchObject({ status: 'synced', pending: 0, failure: null });
    });
    await laptop.engine.stop();
  });

  it('given a started engine, when its remote folder changes under it, then it syncs and stops listening once stopped', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const handlers = new Set<() => void>();
    phone.engine.start({
      onRemoteChanged: (handler) => {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    });
    await laptop.engine.save(note('Watched', 'changed'));
    await laptop.engine.sync();

    for (const handler of handlers) {
      handler();
    }

    await vi.waitFor(async () => {
      expect(await phone.items.all()).toHaveLength(1);
    });
    await phone.engine.stop();
    expect(handlers.size).toBe(0);
  });

  it('given a started engine, when a change is saved, then it is uploaded without being asked', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    laptop.engine.start({});

    const { itemId } = await laptop.engine.save(note('Auto', 'pushed'));

    await vi.waitFor(async () => {
      expect((await laptop.items.get(itemId))?.pending).toBe(false);
    });
    await laptop.engine.stop();
  });

  it('given a started engine offline, when the retry time passes, then it syncs again', async () => {
    vi.useFakeTimers();
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('Queued', 'x'));
    shared.remote.failNext('listChanges', new RemoteUnavailableError());
    laptop.engine.start({});
    await vi.advanceTimersByTimeAsync(10);
    await vi.waitFor(() => {
      expect(laptop.engine.state.status).toBe('offline');
    });

    await vi.advanceTimersByTimeAsync(60_000);

    await vi.waitFor(() => {
      expect(laptop.engine.state).toMatchObject({ status: 'synced', pending: 0 });
    });
    await laptop.engine.stop();
  });

  it('given changes waiting, when counted and cleared, then sign-out sees them and clearing forgets everything', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save(note('n', 'x'));

    expect(await laptop.engine.pendingUploads.count()).toBe(1);
    await laptop.engine.clear();

    expect(await laptop.engine.pendingUploads.count()).toBe(0);
    expect(await laptop.items.all()).toEqual([]);
    expect(laptop.engine.state.pending).toBe(0);
  });

  it('given an agent device, when it saves without a project key, then it is refused before anything is stored', async () => {
    const shared = await vault();
    const agent = await device(shared, 'Agent', {
      kind: 'Agent',
      projects: [PROJECT],
      ring: { keys: new Map([[PROJECT, await randomKey()]]), personalKeyId: null },
    });

    await expect(agent.engine.save(note('n', 'x'))).rejects.toBeInstanceOf(ContentKeyUnavailableError);
    expect(await agent.items.all()).toEqual([]);
  });

  it('given an item encrypted with a key this device lacks, when downloaded, then it is set aside, not applied', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const agent = await device(shared, 'Agent', {
      kind: 'Agent',
      projects: [PROJECT],
      ring: { keys: new Map([[PROJECT, shared.ring.keys.get(PROJECT) ?? new Uint8Array()]]), personalKeyId: null },
    });
    await laptop.engine.save(note('personal', 'x'));
    await laptop.engine.save({ ...note('project', 'y'), contentKeyId: PROJECT });
    await laptop.engine.sync();

    const report = await agent.engine.sync();

    expect(report).toMatchObject({ pulled: 1, rejected: 1 });
    expect((await agent.items.all()).map((item) => item.name)).toEqual(['project']);
  });
});

describe('SyncEngine making conflict copies (UC-16)', () => {
  /** Every file of `each`'s vault folder, by path, as text. */
  async function files(each: Device): Promise<Record<string, string>> {
    const entries = await each.vault.list();
    const pairs = await Promise.all(
      entries.map(async (entry): Promise<[string, string]> => [entry.path, read(await each.vault.read(entry.path))]),
    );
    return Object.fromEntries(pairs);
  }

  /** A note on three devices, then changed in the same line on the laptop and the phone, the laptop's uploaded. */
  async function sameLineChanged() {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const tablet = await device(shared, 'Tablet');
    const { itemId } = await laptop.engine.save(note('Work/List.md', 'milk\nbread\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await tablet.engine.sync();
    await laptop.engine.save(note('Work/List.md', 'milk\nrye bread\n', itemId));
    await phone.engine.save(note('Work/List.md', 'milk\nwhite bread\n', itemId));
    await laptop.engine.sync();
    return { shared, laptop, phone, tablet, itemId };
  }

  const MERGED = {
    'Work/List.md': 'milk\nwhite bread\n',
    'Work/List (conflict copy from Laptop, 2026-12-05).md': 'milk\nrye bread\n',
  };

  it('given the same line changed on two devices, when the second uploads on a stale base, then it keeps its own version in the note, writes the other beside it as a conflict copy without conflict markers, and every device ends with the same note and the one copy (FR-SY-05)', async () => {
    // Arrange
    const { laptop, phone, tablet, itemId } = await sameLineChanged();

    // Act: the phone uploads before it pulls, so the server refuses its stale base (409) and the phone merges.
    const pushed = await phone.engine.push();
    await laptop.engine.sync();
    await tablet.engine.sync();

    // Assert
    expect(pushed).toMatchObject({ conflictCopies: 1, merged: 0, pushed: 2 });
    for (const each of [laptop, phone, tablet]) {
      expect(await files(each)).toEqual(MERGED);
      expect(await each.items.countPending()).toBe(0);
    }
    expect(read((await phone.items.get(itemId))?.body)).not.toMatch(/<<<<<<<|=======|>>>>>>>/u);
  });

  it("given the same line changed on two devices, when the second pulls the first one's change before it uploads, then it merges the same way and every device converges", async () => {
    // Arrange
    const { laptop, phone, tablet } = await sameLineChanged();

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();
    await tablet.engine.sync();

    // Assert
    expect(report).toMatchObject({ conflictCopies: 1, pushed: 2, state: { status: 'synced', pending: 0 } });
    for (const each of [laptop, phone, tablet]) {
      expect(await files(each)).toEqual(MERGED);
    }
  });

  it('given the note renamed on the other device and the same line changed, when merged, then the note takes the new name and the copy goes beside it there', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(note('Archive/List.md', 'laptop\n', itemId));
    await phone.engine.save(note('List.md', 'phone\n', itemId));
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect(await files(each)).toEqual({
        'Archive/List.md': 'phone\n',
        'Archive/List (conflict copy from Laptop, 2026-12-05).md': 'laptop\n',
      });
    }
  });

  it('given changes to different lines on both devices, when merged, then both are in the note and no copy is written (AF-03, FR-SY-04)', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\nb\nc\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(note('List.md', 'A\nb\nc\n', itemId));
    await phone.engine.save(note('List.md', 'a\nb\nC\n', itemId));
    await laptop.engine.sync();

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report).toMatchObject({ merged: 1, conflictCopies: 0 });
    for (const each of [laptop, phone]) {
      expect(await files(each)).toEqual({ 'List.md': 'A\nb\nC\n' });
    }
  });

  it('given a conflict copy of that name already made today, when another conflict comes, then the new copy is numbered and the first one kept', async () => {
    // Arrange
    const { laptop, phone } = await sameLineChanged();
    await phone.engine.sync();
    await laptop.engine.sync();
    const itemId = (await laptop.items.all()).find((item) => item.name === 'Work/List.md')?.itemId;
    await laptop.engine.save(note('Work/List.md', 'milk\nbrown bread\n', itemId));
    await phone.engine.save(note('Work/List.md', 'milk\nno bread\n', itemId));
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect(await files(each)).toEqual({
        'Work/List.md': 'milk\nno bread\n',
        'Work/List (conflict copy from Laptop, 2026-12-05).md': 'milk\nrye bread\n',
        'Work/List (conflict copy from Laptop, 2026-12-05) 2.md': 'milk\nbrown bread\n',
      });
    }
  });

  it('given a conflict copy put in the Trash on one device while edited on the other, when they sync, then the edit wins and the copy is back on both (FR-SY-27)', async () => {
    // Arrange
    const { laptop, phone } = await sameLineChanged();
    await phone.engine.sync();
    await laptop.engine.sync();
    const copyPath = 'Work/List (conflict copy from Laptop, 2026-12-05).md';
    const copyId = (await laptop.items.all()).find((item) => item.name === copyPath)?.itemId;
    await laptop.engine.setTrashed(copyId ?? '', new Date('2026-12-05T11:00:00.000Z'));
    await phone.engine.save(note(copyPath, 'milk\nrye bread\nbutter\n', copyId));
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect((await files(each))[copyPath]).toBe('milk\nrye bread\nbutter\n');
      expect((await each.items.get(copyId ?? ''))?.trashedAt).toBeNull();
    }
  });

  it('given another version to keep, when saved as a conflict copy, then it is a new item beside the file, free among the items and the names given, in the same project, waiting to upload', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.save({
      ...note('Work/List (conflict copy from Phone, 2026-12-05).md', 'old'),
      contentKeyId: PROJECT,
    });

    // Act
    const copy = await laptop.engine.saveConflictCopy({
      of: 'Work/List.md',
      kind: 'note',
      body: TEXT.encode('theirs'),
      by: 'Phone',
      contentKeyId: PROJECT,
      taken: ['List (conflict copy from Phone, 2026-12-05) 2.md'],
    });

    // Assert
    expect(copy).toMatchObject({
      name: 'Work/List (conflict copy from Phone, 2026-12-05) 3.md',
      kind: 'note',
      contentKeyId: PROJECT,
      pending: true,
      revision: null,
    });
    expect(read(await laptop.vault.read(copy.name))).toBe('theirs');
    expect(laptop.engine.state.pending).toBe(2);
  });

  it('given a locked vault, when a conflict copy is saved, then nothing is', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const locked = new SyncEngine({
      remote: () => shared.remote,
      items: () => Promise.resolve(laptop.items),
      keys: () => Promise.resolve(null),
      device: () => Promise.resolve(null),
    });

    // Act and Assert
    await expect(
      locked.saveConflictCopy({ of: 'List.md', kind: 'note', body: TEXT.encode('x'), by: 'Phone' }),
    ).rejects.toBeInstanceOf(VaultLockedError);
    expect(await laptop.items.all()).toEqual([]);
  });
});

describe('SyncEngine with a note open for writing (UC-19)', () => {
  it('given a note saved here while a pull downloads its other version, when the pull applies it, then it merges with the save instead of overwriting it', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\nb\nc\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.save(note('List.md', 'A\nb\nc\n', itemId));
    await laptop.engine.sync();
    const getItem = shared.remote.getItem.bind(shared.remote);
    vi.spyOn(shared.remote, 'getItem').mockImplementationOnce(async (id) => {
      await phone.engine.save(note('List.md', 'a\nb\nC\n', itemId));
      return getItem(id);
    });

    // Act
    const report = await phone.engine.pull();

    // Assert
    expect(report.merged).toBe(1);
    const merged = await phone.items.get(itemId);
    expect(read(merged?.body)).toBe('A\nb\nC\n');
    expect(merged?.pending).toBe(true);
  });

  it('given the bytes a change was made from, when the item still holds them, then the change is saved', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('n.md', 'first'));

    // Act
    await laptop.engine.save({ ...note('n.md', 'second', itemId), expectedBody: TEXT.encode('first') });

    // Assert
    expect(read((await laptop.items.get(itemId))?.body)).toBe('second');
  });

  it('given the bytes a change was made from, when the item changed since, then ItemChangedError and nothing is saved', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('n.md', 'first'));
    await laptop.engine.save(note('n.md', 'changed meanwhile', itemId));

    // Act
    const saving = laptop.engine.save({ ...note('n.md', 'second', itemId), expectedBody: TEXT.encode('first') });

    // Assert
    await expect(saving).rejects.toBeInstanceOf(ItemChangedError);
    expect(read((await laptop.items.get(itemId))?.body)).toBe('changed meanwhile');
  });

  it('given another device changed a note, when it is pulled or merged, then listeners hear the item, its name and the device that signed it', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\nb\nc\n'));
    await laptop.engine.sync();
    const heard: unknown[] = [];
    const unsubscribe = phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();
    await laptop.engine.save(note('List.md', 'A\nb\nc\n', itemId));
    await laptop.engine.sync();
    await phone.engine.save(note('List.md', 'a\nb\nC\n', itemId));
    await phone.engine.sync();
    unsubscribe();
    await laptop.engine.save(note('List.md', 'x\n', itemId));
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(heard).toEqual([
      { itemId, kind: 'note', name: 'List.md', by: 'Laptop', trashed: false, cameBack: false },
      { itemId, kind: 'note', name: 'List.md', by: 'Laptop', trashed: false, cameBack: false },
    ]);
  });

  it('given a stale upload whose item is gone from the remote, when it is sent again, then the change saved meanwhile is the one sent', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('n.md', 'first'));
    await laptop.engine.sync();
    await laptop.engine.save(note('n.md', 'second', itemId));
    const getItem = shared.remote.getItem.bind(shared.remote);
    vi.spyOn(shared.remote, 'putItem').mockRejectedValueOnce(new RemoteConflictError(null));
    vi.spyOn(shared.remote, 'getItem').mockImplementationOnce(async (id) => {
      await laptop.engine.save(note('n.md', 'third', itemId));
      await getItem(id);
      return null;
    });

    // Act
    await laptop.engine.push();

    // Assert
    expect(read((await laptop.items.get(itemId))?.body)).toBe('third');
  });
});

describe('SyncEngine organizing the vault (UC-20)', () => {
  const folder = (name: string, itemId?: string) => ({ itemId, kind: 'folder', name, body: new Uint8Array() });

  it('given a synced note, when renamed on one device and both sync, then the other holds the same item at the new path', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('Projects/Idea.md', '# Idea\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    const before = (await shared.remote.getItem(itemId))?.revision;

    // Act
    const renamed = await laptop.engine.rename(itemId, 'Archive/Plan.md');
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(renamed).toMatchObject({ itemId, name: 'Archive/Plan.md', pending: true });
    expect(Number((await shared.remote.getItem(itemId))?.revision)).toBeGreaterThan(Number(before));
    expect((await phone.items.get(itemId))?.name).toBe('Archive/Plan.md');
    expect(read(await phone.vault.read('Archive/Plan.md'))).toBe('# Idea\n');
    expect(await phone.vault.stat('Projects/Idea.md')).toBeNull();
    expect(await phone.items.states()).toHaveLength(1);
  });

  it('given no such item, when renamed, then answers null and nothing is saved', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');

    // Act
    const renamed = await laptop.engine.rename('d4444444-0000-4000-8000-000000000000', 'x.md');

    // Assert
    expect(renamed).toBeNull();
    expect(await laptop.engine.pendingUploads.count()).toBe(0);
  });

  it('given a locked vault, when renaming, then it is refused', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('n.md', 'x'));
    const locked = new SyncEngine({
      remote: () => shared.remote,
      items: () => Promise.resolve(laptop.items),
      keys: () => Promise.resolve(null),
      device: () => Promise.resolve(null),
    });

    // Act
    const act = locked.rename(itemId, 'm.md');

    // Assert
    await expect(act).rejects.toThrow(VaultLockedError);
  });

  it('given a note renamed two ways on two devices, when both sync until settled, then both keep the same name', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('Idea.md', 'x\n'));
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    await laptop.engine.rename(itemId, 'Work/Idea.md');
    await phone.engine.rename(itemId, 'Archive/Idea.md');
    for (let round = 0; round < 2; round += 1) {
      await laptop.engine.sync();
      await phone.engine.sync();
    }

    // Assert
    for (const on of [laptop, phone]) {
      expect((await on.items.get(itemId))?.name).toBe('Archive/Idea.md');
      expect((await on.vault.list()).map((entry) => entry.path)).toEqual(['Archive/Idea.md']);
      expect(await on.engine.pendingUploads.count()).toBe(0);
    }
  });

  it('given a folder renamed two ways on two devices, when they sync in turns, then its notes and folder end whole under one name', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const one = await laptop.engine.save(note('F/one.md', '1'));
    const two = await laptop.engine.save(note('F/two.md', '2'));
    const made = await laptop.engine.save(folder('F'));
    await laptop.engine.sync();
    await phone.engine.sync();

    // Act
    for (const id of [one.itemId, two.itemId]) {
      await laptop.engine.rename(id, `Work/${id === one.itemId ? 'one' : 'two'}.md`);
      await phone.engine.rename(id, `Archive/${id === one.itemId ? 'one' : 'two'}.md`);
    }
    await laptop.engine.rename(made.itemId, 'Work');
    await phone.engine.rename(made.itemId, 'Archive');
    for (let round = 0; round < 2; round += 1) {
      await phone.engine.sync();
      await laptop.engine.sync();
    }

    // Assert
    for (const on of [laptop, phone]) {
      expect((await on.vault.list()).map((entry) => entry.path)).toEqual(['Archive/one.md', 'Archive/two.md']);
      expect(await on.items.folders()).toEqual([{ itemId: made.itemId, path: 'Archive' }]);
    }
  });

  it('given an empty folder made on one device, when the other syncs, then the folder is in its vault folder and nothing of its name in the remote', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const made = await laptop.engine.save(folder('Projects/Secret plans'));

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(await phone.items.folders()).toEqual([{ itemId: made.itemId, path: 'Projects/Secret plans' }]);
    await expect(phone.vault.write('Projects/Secret plans', TEXT.encode('x'))).rejects.toThrow();
    const stored = new TextDecoder('latin1').decode((await shared.remote.getItem(made.itemId))?.content);
    expect(stored).not.toContain('Secret');
  });
});

describe('SyncEngine putting items in the Trash (UC-50)', () => {
  const T = new Date('2026-12-05T11:00:00.000Z');
  const file = (name: string, body: number[], itemId?: string) => ({
    itemId,
    kind: 'attachment',
    name,
    body: new Uint8Array(body),
  });

  it('given a synced note, when put in the Trash and both sync, then the revision is marked trashed with its time, signed, and the other device moves its copy to its Trash area', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('Projects/Idea.md', '# Idea\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    const heard: unknown[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const trashed = await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(trashed).toMatchObject({ itemId, trashedAt: T, pending: true });
    const stored = await shared.remote.getItem(itemId);
    if (stored === null) {
      throw new Error('The remote holds no such item.');
    }
    const key = laptop.listed.signingPublicKey;
    expect(stored.trashedAt).toEqual(T);
    expect(await verifyRevision(key, stored, stored.signature)).toBe(true);
    expect(await verifyRevision(key, { ...stored, trashedAt: null }, stored.signature)).toBe(false);
    expect(await phone.items.get(itemId)).toMatchObject({ trashedAt: T, pending: false, name: 'Projects/Idea.md' });
    expect(await phone.vault.list()).toEqual([]);
    expect(read(await phone.trash.read(itemId))).toBe('# Idea\n');
    expect(heard).toEqual([
      { itemId, kind: 'note', name: 'Projects/Idea.md', by: 'Laptop', trashed: true, cameBack: false },
    ]);
  });

  it('given a record, when put in the Trash, then it uploads marked trashed and stays among its kind with its Trash time, for views to hide', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save({
      kind: 'record',
      name: 'Task',
      body: writeFieldRecord({ fields: {} }),
    });
    await laptop.engine.sync();

    // Act
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect((await phone.items.ofKind('record')).map((item) => item.trashedAt)).toEqual([T]);
  });

  it('given no such item, or a locked vault, when put in the Trash, then nothing is saved', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const { itemId } = await laptop.engine.save(note('n.md', 'x'));
    const locked = new SyncEngine({
      remote: () => shared.remote,
      items: () => Promise.resolve(laptop.items),
      keys: () => Promise.resolve(null),
      device: () => Promise.resolve(null),
    });

    // Act
    const missing = await laptop.engine.setTrashed('d4444444-0000-4000-8000-000000000000', T);

    // Assert
    expect(missing).toBeNull();
    await expect(locked.setTrashed(itemId, T)).rejects.toBeInstanceOf(VaultLockedError);
    expect((await laptop.items.get(itemId))?.trashedAt).toBeNull();
  });

  /** Whether `each` holds the item out of the Trash, its file in the vault folder holding `text`, none in its Trash area. */
  async function outOfTheTrash(each: Device, itemId: string, path: string, text: string) {
    expect(await each.items.get(itemId)).toMatchObject({ trashedAt: null, name: path });
    expect(read(await each.vault.read(path))).toBe(text);
    expect(await each.trash.list()).toEqual([]);
  }

  it('given a note put in the Trash on one device while edited on the other, when the trash uploads first, then the edit wins: it is out of every Trash with the edit, and the deleting device hears it came back', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\nb\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await phone.engine.save(note('List.md', 'a\nb\nc\n', itemId));
    await laptop.engine.sync();
    expect(await laptop.vault.list()).toEqual([]);
    const heardOnLaptop: RemoteChange[] = [];
    const heardOnPhone: RemoteChange[] = [];
    laptop.engine.onRemoteChange((change) => heardOnLaptop.push(change));
    phone.engine.onRemoteChange((change) => heardOnPhone.push(change));

    // Act
    const report = await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    expect(report).toMatchObject({ merged: 1, pushed: 1, conflictCopies: 0 });
    for (const each of [laptop, phone]) {
      await outOfTheTrash(each, itemId, 'List.md', 'a\nb\nc\n');
    }
    expect(heardOnPhone).toEqual([
      { itemId, kind: 'note', name: 'List.md', by: 'Laptop', trashed: false, cameBack: false },
    ]);
    expect(heardOnLaptop).toEqual([
      { itemId, kind: 'note', name: 'List.md', by: 'Phone', trashed: false, cameBack: true },
    ]);
    expect((await phone.items.get(itemId))?.overruledDeletion).toBeUndefined();
  });

  it('given a note edited on one device while put in the Trash on the other, when the edit uploads first, then the edit wins the same way, and the deleting device hears it came back', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\nb\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.engine.save(note('List.md', 'a\nb\nc\n', itemId));
    await laptop.engine.setTrashed(itemId, T);
    await phone.engine.sync();
    expect(await laptop.vault.list()).toEqual([]);
    const heard: RemoteChange[] = [];
    laptop.engine.onRemoteChange((change) => heard.push(change));

    // Act
    const report = await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(report).toMatchObject({ merged: 1, pushed: 0, conflictCopies: 0 });
    for (const each of [laptop, phone]) {
      await outOfTheTrash(each, itemId, 'List.md', 'a\nb\nc\n');
      expect((await each.items.get(itemId))?.pending).toBe(false);
    }
    expect(heard).toEqual([{ itemId, kind: 'note', name: 'List.md', by: 'Phone', trashed: false, cameBack: true }]);
  });

  it('given a note renamed on one device while put in the Trash on the other, when the trash uploads first, then the rename wins, and the deleting device hears it came back', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await phone.engine.rename(itemId, 'Groceries.md');
    await laptop.engine.sync();
    const heard: RemoteChange[] = [];
    laptop.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    await outOfTheTrash(laptop, itemId, 'Groceries.md', 'a\n');
    expect(heard).toEqual([
      { itemId, kind: 'note', name: 'Groceries.md', by: 'Phone', trashed: false, cameBack: true },
    ]);
  });

  /** A note in the Trash of both devices, restored on the laptop (UC-51) as `restoredAs` when its name was taken. */
  async function restoredOnLaptop(restoredAs?: string) {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\nb\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await phone.engine.sync();
    expect((await phone.items.get(itemId))?.trashedAt).toEqual(T);
    if (restoredAs !== undefined) {
      await laptop.engine.rename(itemId, restoredAs);
    }
    await laptop.engine.setTrashed(itemId, null);
    await laptop.engine.sync();
    return { laptop, phone, itemId };
  }

  it('given a note restored on one device with a numbered name (UC-51 AF-01), when the device holding it in its Trash syncs, then it lands at that name, and nobody is said to have edited it after it was deleted', async () => {
    // Arrange
    const { phone, itemId } = await restoredOnLaptop('List 1.md');
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();

    // Assert
    await outOfTheTrash(phone, itemId, 'List 1.md', 'a\nb\n');
    expect(heard).toEqual([{ itemId, kind: 'note', name: 'List 1.md', by: 'Laptop', trashed: false, cameBack: false }]);
  });

  it('given a note restored on one device (UC-51), when the device holding it in its Trash syncs, then it is back, and nobody is said to have edited it after it was deleted', async () => {
    // Arrange
    const { phone, itemId } = await restoredOnLaptop();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();

    // Assert
    await outOfTheTrash(phone, itemId, 'List.md', 'a\nb\n');
    expect(heard).toEqual([{ itemId, kind: 'note', name: 'List.md', by: 'Laptop', trashed: false, cameBack: false }]);
  });

  it('given a note restored with a numbered name and edited on one device before it uploads, when the device holding it in its Trash syncs, then nobody is said to have edited it after it was deleted', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.rename(itemId, 'List 1.md');
    await laptop.engine.setTrashed(itemId, null);
    await laptop.engine.save(note('List 1.md', 'a\nb\n', itemId));
    await laptop.engine.sync();
    const heard: RemoteChange[] = [];
    phone.engine.onRemoteChange((change) => heard.push(change));

    // Act
    await phone.engine.sync();

    // Assert
    await outOfTheTrash(phone, itemId, 'List 1.md', 'a\nb\n');
    expect(heard).toEqual([{ itemId, kind: 'note', name: 'List 1.md', by: 'Laptop', trashed: false, cameBack: false }]);
  });

  it('given a note put in the Trash on one device while saved with the same bytes on the other, when they sync, then nothing was edited and it stays in the Trash', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await phone.engine.save(note('List.md', 'a\n', itemId));
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect((await each.items.get(itemId))?.trashedAt).toEqual(T);
      expect(await each.vault.list()).toEqual([]);
    }
  });

  it('given an attachment put in the Trash on one device while changed on the other, when they sync, then the change wins: one item, out of the Trash, no conflict copy', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(file('scan.png', [1]));
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.engine.save(file('scan.png', [2], itemId));
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);

    // Act
    const report = await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(report.conflictCopies).toBe(0);
    for (const each of [laptop, phone]) {
      expect(await each.items.all()).toMatchObject([{ itemId, trashedAt: null, body: new Uint8Array([2]) }]);
      expect(await each.vault.read('scan.png')).toEqual(new Uint8Array([2]));
      expect(await each.trash.list()).toEqual([]);
    }
  });

  it('given an attachment put in the Trash on one device while moved on the other, when they sync, then the move wins: it is out of the Trash under its new name', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(file('scan.png', [1]));
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.engine.rename(itemId, 'Archive/scan.png');
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);

    // Act
    const report = await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    expect(report.conflictCopies).toBe(0);
    for (const each of [laptop, phone]) {
      expect(await each.items.all()).toMatchObject([{ itemId, name: 'Archive/scan.png', trashedAt: null }]);
      expect((await each.vault.list()).map((entry) => entry.path)).toEqual(['Archive/scan.png']);
    }
  });

  it('given a note put in the Trash on both devices, when they sync, then it stays in the Trash, at the later time', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const later = new Date(T.getTime() + 60_000);
    const { itemId } = await laptop.engine.save(note('List.md', 'a\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, T);
    await phone.engine.setTrashed(itemId, later);
    await laptop.engine.sync();

    // Act
    await phone.engine.sync();
    await laptop.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect((await each.items.get(itemId))?.trashedAt).toEqual(later);
      expect(await each.vault.list()).toEqual([]);
    }
  });

  it('given a note in the Trash, when brought out of it on one device while renamed in the Trash on the other, then the side that changed whether it is in the Trash wins', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    const { itemId } = await laptop.engine.save(note('List.md', 'a\n'));
    await laptop.engine.setTrashed(itemId, T);
    await laptop.engine.sync();
    await phone.engine.sync();
    await phone.engine.rename(itemId, 'Shopping.md');
    await phone.engine.sync();
    await laptop.engine.setTrashed(itemId, null);

    // Act
    await laptop.engine.sync();
    await phone.engine.sync();

    // Assert
    for (const each of [laptop, phone]) {
      expect(await each.items.get(itemId)).toMatchObject({ trashedAt: null, name: 'Shopping.md' });
      expect(read(await each.vault.read('Shopping.md'))).toBe('a\n');
    }
  });
});

describe('SyncEngine naming a device (UC-45)', () => {
  it("given another device of the vault, when its name is asked by its id in any case, then it is the device list's", async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');

    // Act
    const name = await laptop.engine.deviceName(phone.listed.id.toUpperCase());

    // Assert
    expect(name).toBe('Phone');
  });

  it('given an id no device of the vault has, when its name is asked, then it is "another device"', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');

    // Act
    const name = await laptop.engine.deviceName(crypto.randomUUID());

    // Assert
    expect(name).toBe('another device');
  });

  it('given the remote cannot be reached, when a name is asked, then it is "another device"', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    vi.spyOn(shared.remote, 'listDevices').mockRejectedValue(new Error('offline'));

    // Act
    const name = await laptop.engine.deviceName(laptop.listed.id);

    // Assert
    expect(name).toBe('another device');
  });

  it("given devices of the vault, when one is asked for with its kind (UC-64), then it is the list's name and kind; a removed one's kind without its name, marked removed (UC-69)", async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    const phone = await device(shared, 'Phone');
    await shared.remote.removeDevice(phone.listed.id);

    // Act
    const known = await laptop.engine.deviceOf(laptop.listed.id.toUpperCase());
    const removed = await laptop.engine.deviceOf(phone.listed.id);
    const unknown = await laptop.engine.deviceOf(crypto.randomUUID());

    // Assert
    expect(known).toEqual({ name: 'Laptop', kind: 'Full' });
    expect(removed).toEqual({ name: 'another device', kind: 'Full', removed: true });
    expect(unknown).toEqual({ name: 'another device', kind: null });
  });

  it('given the remote cannot be reached, when a device is asked for with its kind, then it is "another device" of no kind', async () => {
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    vi.spyOn(shared.remote, 'listDevices').mockRejectedValue(new Error('offline'));

    expect(await laptop.engine.deviceOf(laptop.listed.id)).toEqual({ name: 'another device', kind: null });
  });

  it('given the device list read once, when a device joined since is asked for, then the list is read again', async () => {
    // Arrange
    const shared = await vault();
    const laptop = await device(shared, 'Laptop');
    await laptop.engine.deviceName(laptop.listed.id);
    const phone = await device(shared, 'Phone');

    // Act
    const name = await laptop.engine.deviceName(phone.listed.id);

    // Assert
    expect(name).toBe('Phone');
  });
});
