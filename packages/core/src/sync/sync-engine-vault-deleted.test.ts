import { afterEach, describe, expect, it } from 'vitest';

import { loadSodium } from '../crypto/sodium';
import type { AccountDevice } from '../devices/devices';
import { SubscriptionRequiredError, VaultDeletedError } from '../remotes/errors';
import type { Remote } from '../remotes/remote';
import { FakeClock } from '../testing/fake-clock';
import { keyReplacementWorld, PROJECT_A, type World } from '../testing/key-replacement-world';
import { createMemoryRecordStore } from '../testing/memory-record-store';
import { MemoryRemote } from '../testing/memory-remote';
import { MemoryVaultStore } from '../testing/memory-vault-store';
import { sampleVault } from '../testing/sample-vault';
import { randomKey } from '../vault/vault-crypto';
import { SyncEngine, type ContentKeyRing, type VaultDeletion, type VaultDeletionMark } from './sync-engine';
import { RecordStoreSyncItems } from './sync-items';

// UC-76 step 3: the server deleted the vault after its subscription ended. A device keeps its data and stops syncing,
// and once a device uploads the vault again, the others sync with it from the start.

const PERSONAL = 'c3333333-0000-4000-8000-000000000000';
const TEXT = new TextEncoder();
const DELETED_AT = new Date('2027-01-14T03:00:00.000Z');

const closers: (() => void)[] = [];
let agentWorld: World | null = null;

afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
  agentWorld?.close();
  agentWorld = null;
});

/** The server as the devices reach it: its vault, until it is deleted, and the one uploaded again after. */
interface Server {
  remote: MemoryRemote;
  deleted: boolean;
  devices: AccountDevice[];
}

/** The remote while the server holds no vault: the feed is gone, and uploads are refused for want of a subscription. */
function deletedView(remote: MemoryRemote): Remote {
  return new Proxy(remote, {
    get(target, property, receiver) {
      if (property === 'listChanges' || property === 'getItem' || property === 'listContentKeys') {
        return () => Promise.reject(new VaultDeletedError(DELETED_AT));
      }
      if (property === 'putItem') {
        return () => Promise.reject(new SubscriptionRequiredError(true));
      }
      return Reflect.get(target, property, receiver) as unknown;
    },
  });
}

/** A mark kept in memory, as the device's records keep it across restarts. */
class MemoryMark implements VaultDeletionMark {
  kept: VaultDeletion | null = null;

  load(): Promise<VaultDeletion | null> {
    return Promise.resolve(this.kept);
  }

  save(deletion: VaultDeletion | null): Promise<void> {
    this.kept = deletion;
    return Promise.resolve();
  }
}

interface Device {
  engine: SyncEngine;
  items: RecordStoreSyncItems;
  mark: MemoryMark;
  restart: () => SyncEngine;
}

async function device(server: Server, ring: ContentKeyRing, clock: FakeClock, name: string): Promise<Device> {
  const sodium = await loadSodium();
  const keys = sodium.crypto_sign_keypair();
  const listed: AccountDevice = {
    id: crypto.randomUUID(),
    name,
    platform: 'Linux',
    client: 'App',
    kind: 'Full',
    projects: null,
    signedInAt: clock.now(),
    lastActiveAt: clock.now(),
    current: false,
    encryptionPublicKey: new Uint8Array(32),
    signingPublicKey: keys.publicKey,
  };
  server.devices.push(listed);
  server.remote.addDevice(listed);
  const { store, close } = await createMemoryRecordStore();
  closers.push(close);
  const items = new RecordStoreSyncItems(store, {
    vault: new MemoryVaultStore(clock),
    trash: new MemoryVaultStore(clock),
    clock,
  });
  const mark = new MemoryMark();
  const make = () =>
    new SyncEngine({
      remote: () => (server.deleted ? deletedView(server.remote) : server.remote),
      items: () => Promise.resolve(items),
      keys: () => Promise.resolve(ring),
      device: () => Promise.resolve({ id: listed.id, signingPrivateKey: keys.privateKey }),
      deletion: mark,
      clock,
      retryMs: 60_000,
      pushDelayMs: 0,
    });
  return { engine: make(), items, mark, restart: make };
}

/** The server deletes the vault: its items go, and it answers 410 until a device uploads the vault again. */
function deleteVault(server: Server): void {
  server.deleted = true;
  server.remote = new MemoryRemote();
  for (const listed of server.devices) {
    server.remote.addDevice(listed);
  }
}

async function world() {
  const clock = new FakeClock(new Date('2026-12-15T10:00:00.000Z'));
  const ring: ContentKeyRing = { keys: new Map([[PERSONAL, await randomKey()]]), personalKeyId: PERSONAL };
  const server: Server = { remote: new MemoryRemote(), deleted: false, devices: [] };
  const laptop = await device(server, ring, clock, 'Laptop');
  const phone = await device(server, ring, clock, 'Phone');
  return { server, laptop, phone, clock };
}

const note = (name: string, text: string) => ({ kind: 'note', name, body: TEXT.encode(text) });

describe('SyncEngine, a vault the server deleted (UC-76)', () => {
  it('given the server deleted the vault, when a device syncs, then it is deleted with when, its changes stay waiting and the mark is kept', async () => {
    // Arrange
    const { server, laptop } = await world();
    await laptop.engine.save(note('Groceries', 'milk\n'));
    await laptop.engine.sync();
    deleteVault(server);
    const written = await laptop.engine.save(note('Written meanwhile', 'eggs\n'));

    // Act
    const report = await laptop.engine.sync();

    // Assert
    expect(report.state).toMatchObject({ status: 'deleted', deletedAt: DELETED_AT, pending: 1, failure: null });
    expect(laptop.mark.kept).toEqual({ deletedAt: DELETED_AT });
    expect((await laptop.items.get(written.itemId))?.pending).toBe(true);
    expect(server.remote.calls.filter((call) => call.method === 'putItem')).toEqual([]);
  });

  it('given a deletion kept before a restart, when the device syncs while the server still holds no vault, then it stays deleted and sends nothing', async () => {
    // Arrange
    const { server, laptop } = await world();
    await laptop.engine.save(note('Groceries', 'milk\n'));
    deleteVault(server);
    await laptop.engine.sync();
    const restarted = laptop.restart();

    // Act
    const report = await restarted.sync();

    // Assert
    expect(report.state.status).toBe('deleted');
    expect(report.pushed).toBe(0);
    expect(laptop.mark.kept).not.toBeNull();
  });

  it('given the vault uploaded again by another device, when this one syncs, then it takes their revisions, sends what they lacked and its changes, and keeps no mark', async () => {
    // Arrange
    const { server, laptop, phone } = await world();
    const shared = await laptop.engine.save(note('Groceries', 'milk\n'));
    await laptop.engine.sync();
    await phone.engine.sync();
    // Only the phone holds this one: the laptop never synced after it went up.
    const phoneOnly = await phone.engine.save(note('Phone only', 'call mum\n'));
    await phone.engine.sync();
    deleteVault(server);
    await laptop.engine.sync();
    await phone.engine.sync();
    const written = await phone.engine.save(note('Written meanwhile', 'eggs\n'));
    // The laptop uploads the vault again: the server holds its items, under new revisions.
    server.deleted = false;
    const uploaded = await laptop.engine.sync();

    // Act
    const report = await phone.engine.sync();

    // Assert
    expect(uploaded).toMatchObject({ uploadedAgain: true, pushed: 1, state: { status: 'synced' } });
    expect(report).toMatchObject({ uploadedAgain: true, state: { status: 'synced', pending: 0 } });
    expect(phone.mark.kept).toBeNull();
    expect((await phone.items.get(shared.itemId))?.revision).toBe((await laptop.items.get(shared.itemId))?.revision);
    for (const itemId of [phoneOnly.itemId, written.itemId]) {
      expect(await server.remote.getItem(itemId)).not.toBeNull();
    }
    const again = await laptop.engine.sync();
    expect(again.uploadedAgain).toBeUndefined();
    expect(again.pulled).toBe(2);
    expect(read(await laptop.items.get(written.itemId))).toBe('eggs\n');
  });
});

describe('SyncEngine, an agent device of a vault the server deleted (UC-76)', () => {
  it('given the server deleted the vault, when the agent syncs, then it says so and keeps its projects, and syncs again once given them', async () => {
    // Arrange
    agentWorld = await keyReplacementWorld('server');
    const memory = agentWorld.memory;
    if (memory === null) {
      throw new Error('Expected the in-memory server.');
    }
    const laptop = await agentWorld.device('Laptop');
    const agent = await agentWorld.device('Agent', { agentOf: [PROJECT_A] });
    const task = await laptop.engine.save({
      kind: 'note',
      name: 'task',
      body: TEXT.encode('task'),
      contentKeyId: PROJECT_A,
    });
    await laptop.engine.sync();
    await agent.engine.sync();
    memory.deleteVault(DELETED_AT);

    // Act
    const deleted = await agent.engine.sync();
    const vault = sampleVault();
    await memory.createVault({
      ...vault,
      contentKeys: [...vault.contentKeys, { keyId: PROJECT_A, kind: 'Project', wrappedKey: new Uint8Array(73) }],
    });
    const waiting = await agent.engine.sync();
    await memory.addAgentProjects(agent.id, [{ contentKeyId: PROJECT_A, sealedKey: new Uint8Array(80) }]);
    const back = await agent.engine.sync();

    // Assert
    expect(deleted.state).toMatchObject({ status: 'deleted', deletedAt: DELETED_AT });
    expect(deleted.takenAway).toBeUndefined();
    expect(waiting.state).toMatchObject({ status: 'deleted', uploadedAgain: true });
    expect(waiting.takenAway).toBeUndefined();
    expect(await agent.items.get(task.itemId)).not.toBeNull();
    expect(back).toMatchObject({ uploadedAgain: true, state: { status: 'synced' } });
    expect(back.state.uploadedAgain).toBeUndefined();
    expect(await memory.getItem(task.itemId)).not.toBeNull();
  });
});

function read(item: { body: Uint8Array } | null): string {
  return new TextDecoder().decode(item?.body);
}
